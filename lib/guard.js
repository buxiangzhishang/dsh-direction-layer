/**
 * Conservative synchronous pattern matching for the action gate.
 * The gate is intentionally narrower than a real sandbox: it asks the user
 * before obviously destructive shell actions while the direction layer is
 * active. It is not a replacement for DSH permissions/sandbox policy.
 */

// Current DSH terminal tools are terminal_open/terminal_send/...; only
// terminal_send writes command text into the shell. The persistent shell tools
// register as `pwsh`/`bash`, already covered.
export const GUARDED_TOOL_NAMES = new Set(['pwsh', 'bash', 'powershell', 'cmd', 'terminal', 'terminal_send']);

const RULES = [
  {
    label: '删除文件或目录',
    cmd: /^(?:rm|rmdir|unlink|del|erase)$/u,
    re: /\b(?:rm|rmdir|unlink|del|erase)\s+/iu,
  },
  {
    label: 'PowerShell Remove-Item',
    cmd: /^(?:remove-item|ri|rd)$/u,
    re: /\bRemove-Item\b|\b(?:ri|rd)\s+/iu,
  },
  {
    // Order-independent: `Get-ChildItem *.tmp | Move-Item -Destination ...`
    // must be caught as well as `Move-Item -Recurse ...`.
    label: '批量/强制移动或改名',
    cmd: /^(?:move-item|rename-item|mv|ren)$/u,
    all: [
      /(?:\bMove-Item\b|\bRename-Item\b|\bmv\s+|\bren\s+)/iu,
      /(?:\*|Get-ChildItem\b|ForEach-Object\b|-Recurse\b|\s-f\b|\s-Force\b|--force\b)/iu,
    ],
  },
  {
    label: 'SQL 破坏性语句',
    // Direct SQL statements plus common database CLIs. Text inside unrelated
    // arguments (rg/echo/git commit) is not treated as SQL.
    cmd: /^(?:drop|truncate|delete|psql|mysql|mariadb|sqlite3|sqlcmd|sqlplus|clickhouse-client)$/u,
    re: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE|DELETE\s+FROM)\b/iu,
  },
  {
    label: '系统关机/磁盘/注册表操作',
    cmd: /^(?:shutdown|stop-computer|restart-computer|format-volume|diskpart|mkfs(?:\.\w+)?|reg|dd)$/u,
    // `dd if=/dev/zero of=/dev/sda`, `dd of=/dev/sda`, `dd bs=1M if=...`
    // are all destructive, not only the literal `dd if=` prefix.
    re: /\b(?:shutdown|Stop-Computer|Restart-Computer|format-volume|diskpart|mkfs(?:\.\w+)?|reg(?:\.exe)?\s+delete)\b|\bdd\s+(?=[^;\n|&]*(?:\bif=|\bof=))/iu,
  },
  {
    label: '递归修改权限/属主',
    cmd: /^(?:chmod|chown|icacls)$/u,
    // Long options (`--recursive`) as well as short `-R` / combined `-Rf`.
    re: /(?:\bchmod\b[^\n]*(?:--recursive\b|-[A-Za-z]*R[A-Za-z]*\b)|\bchown\b[^\n]*(?:--recursive\b|-[A-Za-z]*R[A-Za-z]*\b)|\bicacls(?:\.exe)?\b[^\n]*\/reset\b)/iu,
  },
];

const DB_CLIENTS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'sqlplus', 'clickhouse-client']);

/**
 * Split a shell/PowerShell command line into simple command segments at
 * unquoted `;`, newline, `|`, `&`. This keeps quoted text (for example a commit
 * message containing "git push --force") from being mistaken for a command.
 */
function splitShellSegments(text) {
  const segments = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (quote === '"' && ch === '\\' && i + 1 < text.length) {
        current += text[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '|' || ch === '&') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  segments.push(current);
  return segments;
}

/** Tokenize one simple command segment, stripping quotes and pauses. */
function tokenizeSegment(segment) {
  const tokens = [];
  let current = '';
  let quote = null;
  let started = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote) {
      if (quote === '"' && ch === '\\' && i + 1 < segment.length && (segment[i + 1] === '"' || segment[i + 1] === '\\')) {
        current += segment[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started || current.length > 0) {
        tokens.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    current += ch;
    started = true;
  }
  if (started || current.length > 0) tokens.push(current);
  return tokens;
}

/**
 * Return the `git ...` token list when this segment actually invokes git
 * (allowing leading env assignments and common wrappers). Returns null for
 * non-git commands and for quoted git-looking text in arguments.
 */
function gitInvocation(segment) {
  const tokens = tokenizeSegment(segment);
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === '&' || token === '.') {
      i += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      i += 1;
      continue;
    }
    if (/^(?:sudo|command|env|nohup|exec|time)$/i.test(token)) {
      i += 1;
      while (i < tokens.length && tokens[i].startsWith('-')) {
        const option = tokens[i];
        i += 1;
        if (['-u', '-g', '-p', '-C', '-h', '-r', '-t', '-U', '-n'].includes(option) && i < tokens.length) i += 1;
      }
      continue;
    }
    break;
  }
  if (i >= tokens.length) return null;
  if (!/^(?:.*[\\/])?git(?:\.exe)?$/i.test(tokens[i])) return null;
  return tokens.slice(i);
}

/** Check whether a git command in the text is a destructive/focused action. */
function gitDanger(text) {
  for (const segment of splitShellSegments(text)) {
    const tokens = gitInvocation(segment);
    if (!tokens) continue;

    let i = 1;
    while (i < tokens.length) {
      const token = tokens[i];
      if (token === '--') {
        i += 1;
        break;
      }
      // Global git options that consume the following token.
      if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path'].includes(token)) {
        i += 2;
        continue;
      }
      if (token.startsWith('-')) {
        i += 1;
        continue;
      }
      break;
    }
    if (i >= tokens.length) continue;

    const subcommand = tokens[i];
    const args = tokens.slice(i + 1);
    const doubleDash = args.indexOf('--');
    const options = doubleDash === -1 ? args : args.slice(0, doubleDash);
    const hasLong = (name) => options.some((token) => token === name || token.startsWith(`${name}=`));
    const hasShort = (letter) => options.some((token) => /^-[A-Za-z]+$/.test(token) && token.includes(letter));

    // Dry-run previews (e.g. `git clean -n --force`) never mutate the worktree.
    if (hasLong('--dry-run') || hasShort('n')) continue;

    if (subcommand === 'reset' && options.includes('--hard')) return 'git reset --hard';
    if (subcommand === 'clean' && (hasLong('--force') || hasShort('f'))) return 'git clean force';
    if (subcommand === 'push') {
      const forcedOption = options.some((token) => token === '--force'
        || token === '--force-with-lease'
        || token.startsWith('--force-with-lease=')
        || token === '--force-if-includes'
        || (/^-[A-Za-z]+$/.test(token) && token.includes('f')));
      const plusRefspec = args.some((token) => token.startsWith('+') && token.length > 1);
      if (forcedOption || plusRefspec) return 'git push force';
    }
    if (subcommand === 'branch' && (options.some((token) => /^-[A-Za-z]*D[A-Za-z]*$/.test(token)) || hasLong('--force') || hasShort('f'))) {
      return 'git branch force delete';
    }
    if (subcommand === 'checkout' && (doubleDash !== -1 || hasLong('--force') || hasShort('f'))) {
      return 'git checkout discard/force';
    }
  }
  return null;
}

export function extractCommandText(args) {
  if (args === null || typeof args !== 'object') return '';
  const keys = ['command', 'cmd', 'script', 'code', 'input', 'data', 'text'];
  const parts = [];
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) parts.push(value);
  }
  if (parts.length === 0) {
    try {
      return JSON.stringify(args) ?? '';
    } catch {
      return '';
    }
  }
  // Do not truncate here: a long prefix (generated script, heredoc, or file
  // content) must not hide a destructive command later in the same argument.
  return parts.join('\n');
}

/** Normalize a command word: path prefix, extension, and case. */
function commandWord(token) {
  let text = String(token || '').trim();
  text = text.split(/[\\/]/).pop() || text;
  text = text.replace(/\.(?:exe|cmd|bat|com)$/i, '');
  return text.toLowerCase();
}

const WRAPPERS = new Set(['sudo', 'command', 'env', 'nohup', 'exec', 'time', 'builtin', 'xargs', 'timeout', 'nice']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish']);
const WRAPPER_VALUE_OPTIONS = {
  sudo: new Set(['-u', '-g', '-p', '-C', '-h', '-r', '-t', '-U']),
  env: new Set(['-u', '-C', '-S']),
  xargs: new Set(['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a']),
  nice: new Set(['-n']),
  timeout: new Set(['-s']),
};

/**
 * Return the actual command of one simple segment: leading assignments and
 * wrappers (`sudo`, `env`, `xargs`, ...) are skipped, so a quoted destructive
 * phrase passed as an argument to `git`/`echo`/`rg` is not a command.
 */
function commandInvocation(segment) {
  const tokens = tokenizeSegment(segment);
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      i += 1;
      continue;
    }
    const word = commandWord(token);
    if (WRAPPERS.has(word)) {
      i += 1;
      let sawDuration = false;
      while (i < tokens.length) {
        const arg = tokens[i];
        if (arg === '--') {
          i += 1;
          break;
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
          i += 1;
          continue;
        }
        if (arg.startsWith('-')) {
          const takesValue = WRAPPER_VALUE_OPTIONS[word]?.has(arg) ?? false;
          i += takesValue ? 2 : 1;
          continue;
        }
        if (word === 'timeout' && !sawDuration) {
          sawDuration = true;
          i += 1;
          continue;
        }
        break;
      }
      continue;
    }
    return { cmd: word, args: tokens.slice(i + 1), segment };
  }
  return null;
}

/** Extract scripts passed to nested shell invocations for recursive checking. */
function nestedScripts(info) {
  const { cmd, args } = info;
  const scripts = [];
  if (SHELLS.has(cmd)) {
    const at = args.findIndex((arg) => /^-[A-Za-z]*c[A-Za-z]*$/.test(arg));
    if (at !== -1 && at + 1 < args.length) scripts.push(args[at + 1]);
  } else if (cmd === 'pwsh' || cmd === 'powershell') {
    const at = args.findIndex((arg) => /^-(?:command|c)$/i.test(arg));
    if (at !== -1 && at + 1 < args.length) scripts.push(args.slice(at + 1).join(' '));
  } else if (cmd === 'cmd') {
    const at = args.findIndex((arg) => /^\/[ck]$/i.test(arg));
    if (at !== -1 && at + 1 < args.length) scripts.push(args.slice(at + 1).join(' '));
  } else if (cmd === 'eval' || cmd === 'invoke-expression' || cmd === 'iex') {
    if (args.length) scripts.push(args.join(' '));
  }
  return scripts;
}

/** Expand shell/PowerShell script blocks and substitutions for recursive checks. */
function extractShellBlocks(text) {
  const blocks = [];
  const add = (value) => { if (typeof value === 'string' && value.trim()) blocks.push(value); };
  for (const m of text.matchAll(/\$\(([\s\S]*?)\)|`([^`]*?)`/gu)) add(m[1] ?? m[2]);
  for (const m of text.matchAll(/\b(?:if|for|while|until)\b[^;\n]*[;\n]\s*(?:then|do)\b([\s\S]*?)\b(?:fi|done)\b/giu)) add(m[1]);
  for (const m of text.matchAll(/(?:^|[;\s|&(])\{([^{}]*)\}/gu)) add(m[1]);
  for (const m of text.matchAll(/\|\s*(?:%|ForEach-Object|Where-Object)\s*\{([^{}]*)\}/giu)) add(m[1]);
  return blocks;
}

function isHelpOnlySegment(info) {
  const args = info?.args || [];
  return args.length > 0 && args.every((arg) => /^(?:-h|--help|help|\/\?)$/i.test(arg));
}

export function matchDangerous(text, depth = 0) {
  if (depth > 6 || typeof text !== 'string' || !text) return null;
  const git = gitDanger(text);
  if (git) return { label: 'git 强制/破坏性操作', pattern: git };
  const infos = splitShellSegments(text).map(commandInvocation).filter(Boolean);
  const scripts = [...extractShellBlocks(text), ...infos.flatMap(nestedScripts)];
  for (const script of scripts) {
    const nested = matchDangerous(script, depth + 1);
    if (nested) return nested;
  }
  for (const rule of RULES) {
    for (const info of infos) {
      if (isHelpOnlySegment(info)) continue;
      if (!rule.cmd.test(info.cmd)) continue;
      if (rule.re) {
        const haystack = DB_CLIENTS.has(info.cmd) ? text : info.segment;
        if (rule.re.test(haystack)) return { label: rule.label, pattern: rule.re.source };
      } else if (rule.all && rule.all.every((re) => re.test(text))) {
        return { label: rule.label, pattern: rule.all.map((re) => re.source).join(' AND ') };
      }
    }
  }
  return null;
}
