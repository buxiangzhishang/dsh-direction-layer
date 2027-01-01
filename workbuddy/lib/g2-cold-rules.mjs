/**
 * G2 cold-tier retention rules (shadow design, NOT wired into any gate).
 *
 * Scope: nodes that lib/forget-timing.js reports as `gap == null` (never
 * referenced before plan) yet are needed after compaction. This module does
 * NOT redefine readCount / lastReferencedSeq / gap: those still come verbatim
 * from lib/forget-timing.js via labelCompactionG2(). `age` is planSeq - nodeSeq
 * (the same observable used in the existing G2 report), and the extra
 * predicates (command length, code/memory file mention) are node-local,
 * strictly pre-plan observables.
 *
 * Two groups, because their miss mechanisms differ:
 *   path    - file path key (Read/Edit/Grep/Write...). Misses are young,
 *             low-readCount files recently created/edited but not yet cited.
 *   command - composite key (normalized shell command + file paths named in it).
 *             After the key-semantics fix, most previously "cold" commands are
 *             hot via their bound paths; remaining misses are short commands
 *             with no pre-plan path citation.
 */
import { normalizeText, RESOURCE_KEY_DELIM } from '../../lib/forget-timing.js';
import { SHELL_TOOLS } from './g2-rereference.mjs';

export const FILE_EXT_RE = /\.(?:py|js|mjs|ts|tsx|json|yaml|yml|md|csv|txt|html|css|sh|bat|ps1|log|ini|toml|lock)\b/i;
export const CODE_OR_MEMORY_RE = /(?:\.workbuddy\/memory|\.(?:py|js|mjs|ts|tsx|json|yaml|yml|md))/i;

export const COLD_RULES = {
  // Path tier: high precision / moderate recall
  P1: {
    keyKind: 'path',
    description: 'cold path, age<=50 & readCount<=2 (recently created, not yet cited)',
    predicate: (n) => n.age <= 50 && n.readCount <= 2,
  },
  // Path tier: higher recall
  P2: {
    keyKind: 'path',
    description: 'cold path, age<=200 & readCount<=2',
    predicate: (n) => n.age <= 200 && n.readCount <= 2,
  },
  // Command tier: high precision on short commands mentioning code/memory files
  C1: {
    keyKind: 'command',
    description: 'cold command, keyChars<=150 & age<=200 & mentions code/memory file',
    predicate: (n) => n.keyChars <= 150 && n.age <= 200 && n.mentionsCodeOrMemory === true,
  },
  // Command tier: higher recall on young low-read commands
  C2: {
    keyKind: 'command',
    description: 'cold command, age<=100 & readCount<=2',
    predicate: (n) => n.age <= 100 && n.readCount <= 2,
  },
};

/** Node-local pre-plan features (no post-plan information). */
export function coldFeatures(node, origTool) {
  const keyKind = SHELL_TOOLS.has(origTool) ? 'command' : 'path';
  return {
    ...node,
    origTool,
    keyKind,
    keyChars: String(node.key ?? '').split(RESOURCE_KEY_DELIM)[0].length,
    mentionsCodeOrMemory: CODE_OR_MEMORY_RE.test(normalizeText(node.key ?? '')),
    hasFileExtension: FILE_EXT_RE.test(normalizeText(node.key ?? '')),
  };
}

/** Evaluate one named cold rule. Requires gap == null (cold tier only). */
export function matchesColdRule(node, ruleName) {
  const rule = COLD_RULES[ruleName];
  if (!rule) throw new Error(`unknown cold rule: ${ruleName}`);
  if (node.gap != null) return false;
  return node.keyKind === rule.keyKind && Boolean(rule.predicate(node));
}

/**
 * Policy = hot gate (gap <= hotGap) OR cold rule(s).
 * Returns counts overall and split by cold/hot and keyKind.
 */
export function backtestPolicy(rows, { hotGap = 8, coldRules = [] } = {}) {
  const evalSet = (subset) => {
    const kept = subset.filter((n) => (hotGap != null && n.gap != null && n.gap <= hotGap)
      || coldRules.some((r) => matchesColdRule(n, r)));
    const tp = kept.filter((n) => n.needed).length;
    const pos = subset.filter((n) => n.needed).length;
    const prec = kept.length ? tp / kept.length : 0;
    const base = subset.length ? pos / subset.length : 0;
    return {
      nodes: subset.length,
      kept: kept.length,
      keptShare: subset.length ? Math.round(kept.length / subset.length * 1000) / 1000 : null,
      recalled: tp,
      needed: pos,
      recall: pos ? Math.round(tp / pos * 1000) / 1000 : null,
      precision: subset.length ? Math.round(prec * 1000) / 1000 : null,
      lift: base && kept.length ? Math.round((prec / base) * 100) / 100 : null,
    };
  };
  return {
    hotGap,
    coldRules: [...coldRules],
    overall: evalSet(rows),
    coldTier: evalSet(rows.filter((n) => n.gap == null)),
    hotTier: evalSet(rows.filter((n) => n.gap != null)),
    path: evalSet(rows.filter((n) => n.keyKind === 'path')),
    command: evalSet(rows.filter((n) => n.keyKind === 'command')),
  };
}
