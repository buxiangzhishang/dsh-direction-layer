/**
 * @local/dsh-direction-layer — Web client UI.
 *
 * A compact "方向层" status chip in the session header. Clicking it opens a
 * popover with the current leading item, automatic/manual status, provider
 * failures and a timeline of direction-card changes and external-thinking
 * activity. The per-window key prompt lives in the input dock (hero and above
 * the composer) and inside this popover, so the key can be entered before the
 * first message without covering the conversation area afterwards.
 *
 * The UI polls `/direction-layer/api/state` and only writes the in-memory
 * window key through `/direction-layer/api/window-key`; it never writes to
 * audit/usage stores. Raw hidden chain-of-thought is not rendered here; only
 * direction cards, audit summaries and call outcomes.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-direction-layer',
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require('react');
    var h = React.createElement;

    var TONE_COLORS = {
      active: 'var(--dsw-alias-brand-primary, #7c6cff)',
      good: 'var(--dsw-alias-state-success-primary, #3fb950)',
      warn: 'var(--dsw-alias-state-warn-primary, #d29922)',
      error: 'var(--dsw-alias-state-error-primary, #f85149)',
      idle: 'var(--dsw-alias-label-tertiary, #8b8f98)',
    };
    var TONE_GLYPHS = {
      active: '●',
      good: '✓',
      warn: '!',
      error: '✕',
      idle: '○',
    };

    function formatClock(at) {
      if (!Number.isFinite(at) || at <= 0) return '—';
      var d = new Date(at);
      function p(n) { return String(n).padStart(2, '0'); }
      return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }

    function statusFor(state, data) {
      var provider = (data && data.provider) || {};
      var keyPrompt = provider.keyPrompt === true;
      if (!state) {
        if (keyPrompt) {
          return {
            label: '待输入 key',
            tone: 'warn',
            lead: '本窗口尚未输入方向模式 key',
            detail: '点标题栏「方向层」展开面板，输入本次窗口的方向模式 key。key 只保存在 Host 内存，不写入配置、审计、用量或聊天；关闭 DSH 后清除。',
          };
        }
        return {
          label: '待命',
          tone: 'idle',
          lead: '发送首条消息后自动建立方向卡',
          detail: provider.configured
            ? '外部思考提供方已配置：发送首条消息后自动建立方向卡并持续可见'
            : (provider.keyMode === 'window'
              ? '外部思考提供方尚未就绪：发送首条消息后先由主模型提出初始方向卡；本窗口会按需自动询问 key。'
              : '外部思考提供方未配置：发送首条消息后由主模型提出初始方向卡；可在配置提供方后重启以启用自动外部思考'),
        };
      }
      var lead = state.card && state.card.leading_item
        ? state.card.leading_item
        : '等待方向卡';
      if (!state.active) {
        return {
          label: '已关闭',
          tone: 'idle',
          lead: lead,
          detail: state.autoDisabled
            ? '本会话的自动启动已关闭；可用 /direction start 重新启用。'
            : '方向层当前未介入；可用 /direction start 或 /direction on 重新启用。',
        };
      }
      if (state.completed) {
        return {
          label: '已完成',
          tone: 'good',
          lead: lead,
          detail: '完成检查已通过；摘要见时间线。完成态仍保持 active：破坏性命令审批门禁继续生效，直到 /direction off。',
        };
      }
      if (state.paused) {
        return {
          label: '已暂停',
          tone: 'warn',
          lead: lead,
          detail: '方向层暂停；当前方向卡仍有效，可用 /direction resume 恢复。',
        };
      }
      if (keyPrompt) {
        return {
          label: '已介入 · 待输入 key',
          tone: 'warn',
          lead: lead,
          detail: '外部思考提供方已配置，但等待本窗口的 key；当前方向卡仍由主模型按现有方向推进。点标题栏「方向层」展开并输入 key 后，会自动用外部思考刷新方向卡（若本会话已自动启动）。',
        };
      }
      if (state.providerStatus === 'error' || (state.providerStatus !== 'misconfigured' && provider.status === 'misconfigured')) {
        return {
          label: '已介入 · 外部异常',
          tone: 'error',
          lead: lead,
          detail: state.providerError
            ? '外部思考提供方异常：' + state.providerError + '；旧方向卡继续有效。'
            : '外部思考提供方异常；旧方向卡继续有效。可查看时间线或运行 /direction refresh 重试。',
        };
      }
      if (state.providerStatus === 'misconfigured' || provider.status === 'misconfigured') {
        return {
          label: '已介入 · 外部配置未完成',
          tone: 'warn',
          lead: lead,
          detail: (state.providerError || provider.reason || '外部思考提供方配置不完整')
            + '；当前由主模型按现有方向推进，旧方向卡继续有效。',
        };
      }
      if (state.auto) {
        if (provider.configured && state.providerStatus === 'ok') {
          return {
            label: '已介入 · 自动思考',
            tone: 'active',
            lead: lead,
            detail: '外部思考提供方可用；新的用户消息会触发自动分析并刷新方向卡。',
          };
        }
        if (provider.configured) {
          return {
            label: '已介入 · 自动',
            tone: 'active',
            lead: lead,
            detail: '自动模式已启用；外部思考提供方尚未报告成功调用，详见时间线。',
          };
        }
        return {
          label: '已介入 · 自动',
          tone: 'active',
          lead: lead,
          detail: '外部思考提供方未配置：由主模型在检查点提出方向更新，插件记录并显示。',
        };
      }
      return {
        label: '已介入 · 手动',
        tone: 'active',
        lead: lead,
        detail: '通过 /direction 手动建立或刷新方向卡；主模型在检查点也可提出可见的方向更新。',
      };
    }

    function DirectionPanel(props) {
      var sessionId = props && typeof props.sessionId === 'string' ? props.sessionId : '';
      var dataState = React.useState(null);
      var data = dataState[0];
      var setData = dataState[1];
      var failedState = React.useState(false);
      var failed = failedState[0];
      var setFailed = failedState[1];
      var expandedState = React.useState(false);
      var expanded = expandedState[0];
      var setExpanded = expandedState[1];
      var keyInputState = React.useState('');
      var keyInput = keyInputState[0];
      var setKeyInput = keyInputState[1];
      var keyBusyState = React.useState(false);
      var keyBusy = keyBusyState[0];
      var setKeyBusy = keyBusyState[1];
      var keyNoticeState = React.useState('');
      var keyNotice = keyNoticeState[0];
      var setKeyNotice = keyNoticeState[1];
      var keyErrorState = React.useState('');
      var keyError = keyErrorState[0];
      var setKeyError = keyErrorState[1];
      var keyInputRef = typeof React.useRef === 'function' ? React.useRef(null) : null;
      var needsKey = !!(data && data.provider && data.provider.keyPrompt === true);
      var triggerRef = typeof React.useRef === 'function' ? React.useRef(null) : null;
      var popoverRef = typeof React.useRef === 'function' ? React.useRef(null) : null;
      var anchorState = React.useState({ top: 64, right: 16 });
      var anchor = anchorState[0];
      var setAnchor = anchorState[1];

      function computeAnchor() {
        var rect = triggerRef && triggerRef.current && typeof triggerRef.current.getBoundingClientRect === 'function'
          ? triggerRef.current.getBoundingClientRect()
          : null;
        var viewportWidth = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1200;
        if (!rect) return { top: 64, right: 16 };
        return {
          top: Math.max(8, Math.round(rect.bottom + 8)),
          right: Math.max(12, Math.round(viewportWidth - rect.right)),
        };
      }

      function openPopover() {
        setAnchor(computeAnchor());
        setExpanded(true);
      }

      React.useEffect(function () {
        if (!needsKey) return undefined;
        setAnchor(computeAnchor());
        setExpanded(true);
        var timer = setTimeout(function () {
          try {
            if (keyInputRef && keyInputRef.current && typeof keyInputRef.current.focus === 'function') {
              keyInputRef.current.focus();
            }
          } catch (_) { /* focus is best effort */ }
        }, 80);
        return function () { clearTimeout(timer); };
      }, [needsKey, sessionId]);

      React.useEffect(function () {
        if (!expanded || typeof document === 'undefined') return undefined;
        function onPointerDown(event) {
          var target = event && event.target;
          var popover = popoverRef && popoverRef.current;
          var trigger = triggerRef && triggerRef.current;
          if (popover && typeof popover.contains === 'function' && popover.contains(target)) return;
          if (trigger && typeof trigger.contains === 'function' && trigger.contains(target)) return;
          setExpanded(false);
        }
        function onKeyDown(event) {
          if (event && (event.key === 'Escape' || event.key === 'Esc')) setExpanded(false);
        }
        document.addEventListener('mousedown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return function () {
          document.removeEventListener('mousedown', onPointerDown, true);
          document.removeEventListener('keydown', onKeyDown, true);
        };
      }, [expanded]);

      React.useEffect(function () {
        if (!sessionId) {
          setData(null);
          setFailed(false);
          return undefined;
        }
        var cancelled = false;
        var timer = null;
        var controller = null;
        var delay = expanded ? 1000 : 2500;

        async function load() {
          if (controller) {
            try { controller.abort(); } catch (_) { /* ignore */ }
          }
          controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          try {
            var url = new URL('direction-layer/api/state', document.baseURI);
            url.searchParams.set('sessionId', sessionId);
            var res = await fetch(url.href, {
              method: 'GET',
              cache: 'no-store',
              credentials: 'same-origin',
              headers: { accept: 'application/json' },
              signal: controller ? controller.signal : undefined,
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            var json = await res.json();
            if (!json || json.ok !== true) throw new Error('invalid payload');
            if (!cancelled) {
              setData(json);
              setFailed(false);
            }
          } catch (err) {
            if (!cancelled && (!err || err.name !== 'AbortError')) setFailed(true);
          } finally {
            if (!cancelled) timer = setTimeout(load, delay);
          }
        }
        load();
        return function () {
          cancelled = true;
          if (timer) clearTimeout(timer);
          if (controller) {
            try { controller.abort(); } catch (_) { /* ignore */ }
          }
        };
      }, [sessionId, expanded]);

      if (!sessionId || !data) return null;
      var state = data.state || null;
      var preset = data.preset || 'unknown';
      var visible = preset === 'direction' || (state && (state.active || state.auto));
      if (!visible) return null;

      async function saveWindowKey(event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        var key = String(keyInput || '').trim();
        if (!key) {
          setKeyError('请输入方向模式 key。');
          return;
        }
        setKeyBusy(true);
        setKeyError('');
        setKeyNotice('');
        try {
          var url = new URL('direction-layer/api/window-key', document.baseURI);
          url.searchParams.set('sessionId', sessionId);
          var res = await fetch(url.href, {
            method: 'POST',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ sessionId: sessionId, key: key }),
          });
          var json = null;
          try { json = await res.json(); } catch (_) { /* invalid JSON handled below */ }
          if (!res.ok || !json || json.ok !== true) {
            var code = json && json.error ? json.error : ('HTTP ' + res.status);
            throw new Error(code === 'invalid_key' ? 'key 为空、过长或包含控制字符' : code);
          }
          setKeyInput('');
          setData(json);
          setFailed(false);
          setKeyNotice('key 已保存到本次窗口内存；仅用于本窗口的外部方向思考，关闭 DSH 后清除。');
        } catch (err) {
          setKeyError('保存失败：' + (err && err.message ? err.message : '请求失败'));
        } finally {
          setKeyBusy(false);
        }
      }

      async function clearWindowKey() {
        setKeyBusy(true);
        setKeyError('');
        setKeyNotice('');
        try {
          var url = new URL('direction-layer/api/window-key', document.baseURI);
          url.searchParams.set('sessionId', sessionId);
          var res = await fetch(url.href, {
            method: 'DELETE',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
          });
          var json = null;
          try { json = await res.json(); } catch (_) { /* invalid JSON handled below */ }
          if (!res.ok || !json || json.ok !== true) throw new Error('HTTP ' + res.status);
          setKeyInput('');
          setData(json);
          setFailed(false);
          setKeyNotice('本窗口 key 已清除；外部思考提供方会等待新的 key。');
        } catch (err) {
          setKeyError('清除失败：' + (err && err.message ? err.message : '请求失败'));
        } finally {
          setKeyBusy(false);
        }
      }

      var status = statusFor(state, data);
      if (state && state.active && !state.completed && state.completionBypass) {
        status = Object.assign({}, status, {
          label: status.label + ' · 待完成检查',
          tone: status.tone === 'error' ? 'error' : 'warn',
          detail: status.detail + ' 另有未完成检查即结束记录：本轮以完成/收尾声明结束，但未调用 direction_complete；插件已提醒一次并记录绕过，完成检查仍未通过。',
        });
      }
      var toneColor = TONE_COLORS[status.tone] || TONE_COLORS.idle;
      var card = state && state.card ? state.card : null;
      var nextStep = card && card.next_verification_action ? card.next_verification_action : '';
      var events = Array.isArray(data.timeline) ? data.timeline.slice().reverse() : [];
      var updateCount = state ? (state.updateCount || 0) : 0;
      var modelUpdates = state ? (state.modelUpdates || 0) : 0;
      var userUpdates = state ? (state.userUpdates || 0) : 0;
      var autoUpdates = state ? (state.autoUpdates || 0) : 0;
      var version = card && card.version ? card.version : '—';

      var secondary = 'var(--dsw-alias-label-secondary, #b4b7bd)';
      var tertiary = 'var(--dsw-alias-label-tertiary, #8b8f98)';
      var border = 'var(--dsw-alias-border-l2, rgba(128,128,128,0.20))';
      var rootStyle = {
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        flex: '0 0 auto',
        fontFamily: 'var(--dsw-font-family-base, inherit)',
        fontSize: 'var(--dsw-font-xs-13, 13px)',
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-primary, inherit)',
      };
      var triggerStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        height: '28px',
        padding: '0 8px',
        boxSizing: 'border-box',
        appearance: 'none',
        background: expanded ? 'var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08)))' : 'transparent',
        border: '1px solid ' + (expanded ? toneColor : 'transparent'),
        borderRadius: '8px',
        color: 'var(--dsw-alias-label-primary, inherit)',
        cursor: 'pointer',
        fontFamily: 'inherit',
        fontSize: '12px',
        fontWeight: 500,
        whiteSpace: 'nowrap',
        flex: '0 0 auto',
      };
      var triggerStatusStyle = {
        color: toneColor,
        fontSize: '11px',
        fontWeight: 600,
        whiteSpace: 'nowrap',
      };
      var popoverStyle = {
        position: 'fixed',
        top: anchor.top + 'px',
        right: anchor.right + 'px',
        zIndex: 1000,
        width: 'min(560px, calc(100vw - 24px))',
        maxHeight: 'min(520px, calc(100vh - ' + (anchor.top + 16) + 'px))',
        overflowY: 'auto',
        boxSizing: 'border-box',
        padding: '8px',
        borderRadius: 'var(--dsw-radius-xl, 12px)',
        border: '1px solid ' + border,
        background: 'var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-3, #1f2023))',
        boxShadow: 'var(--dsw-elevation-soft, 0 12px 32px rgba(0,0,0,0.18))',
        color: 'var(--dsw-alias-label-primary, inherit)',
        fontFamily: 'var(--dsw-font-family-base, inherit)',
        fontSize: 'var(--dsw-font-xs-13, 13px)',
        lineHeight: 1.5,
      };
      var barStyle = {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '6px 10px',
        boxSizing: 'border-box',
        borderRadius: 'var(--dsw-radius-md, 10px)',
        border: '1px solid ' + border,
        background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08))',
        minWidth: 0,
      };
      var pillStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        flex: '0 0 auto',
        padding: '1px 7px',
        borderRadius: '999px',
        border: '1px solid ' + toneColor,
        color: toneColor,
        fontSize: '11px',
        fontWeight: 600,
        whiteSpace: 'nowrap',
      };
      var leadStyle = {
        flex: '1 1 auto',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontWeight: 500,
      };
      var buttonStyle = {
        flex: '0 0 auto',
        appearance: 'none',
        background: 'transparent',
        border: '1px solid ' + border,
        borderRadius: '6px',
        color: secondary,
        cursor: 'pointer',
        fontFamily: 'inherit',
        fontSize: '11.5px',
        lineHeight: 1.5,
        padding: '2px 8px',
        whiteSpace: 'nowrap',
      };
      var panelStyle = {
        marginTop: '6px',
        padding: '10px 12px',
        boxSizing: 'border-box',
        borderRadius: 'var(--dsw-radius-md, 10px)',
        border: '1px solid ' + border,
        background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.05))',
      };
      var barTitle = '方向层状态：' + status.label + '\n' + status.detail + (nextStep ? '\n下一步验证：' + nextStep : '');

      var provider = data.provider || {};
      var keyBoxShown = provider.keyMode === 'window'
        && (provider.keyPrompt === true || provider.keySource === 'window' || provider.status === 'misconfigured');
      var keyReady = provider.configured === true && provider.keySource === 'window';
      var keyMissing = provider.keyPrompt === true;
      var keyInputStyle = {
        flex: '1 1 220px',
        minWidth: 0,
        boxSizing: 'border-box',
        padding: '5px 8px',
        borderRadius: '6px',
        border: '1px solid ' + border,
        background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.05))',
        color: 'inherit',
        fontFamily: 'inherit',
        fontSize: '12px',
        outline: 'none',
      };
      var keyPrimaryStyle = {
        flex: '0 0 auto',
        appearance: 'none',
        background: 'transparent',
        border: '1px solid ' + TONE_COLORS.active,
        borderRadius: '6px',
        color: TONE_COLORS.active,
        cursor: keyBusy ? 'default' : 'pointer',
        fontFamily: 'inherit',
        fontSize: '11.5px',
        lineHeight: 1.5,
        padding: '3px 9px',
        whiteSpace: 'nowrap',
        opacity: keyBusy ? 0.6 : 1,
      };
      var keyBox = null;
      if (keyBoxShown) {
        var keyChildren = [];
        if (keyMissing) {
          keyChildren.push(h('div', {
            key: 'key-title',
            style: { fontWeight: 600, fontSize: '12.5px', marginBottom: '3px', color: TONE_COLORS.warn },
          }, '需要本次窗口的方向模式 key'));
          keyChildren.push(h('div', {
            key: 'key-desc',
            style: { fontSize: '12px', color: secondary, marginBottom: '7px', wordBreak: 'break-word' },
          }, '外部思考提供方已配置，但本窗口尚未输入 key。保存后立即尝试用外部思考刷新进行中的方向会话；若当前会话已完成，key 会保留给本窗口后续任务使用。key 只保存在 Host 内存，关闭 DSH 后清除。'));
        } else if (keyReady) {
          keyChildren.push(h('div', {
            key: 'key-title',
            style: { fontWeight: 600, fontSize: '12.5px', marginBottom: '3px', color: TONE_COLORS.good },
          }, '本窗口 key 已就绪（仅内存）'));
          keyChildren.push(h('div', {
            key: 'key-desc',
            style: { fontSize: '12px', color: secondary, marginBottom: '7px', wordBreak: 'break-word' },
          }, '外部思考提供方使用本次窗口内存中的 key；关闭 DSH 后清除。可替换本窗口 key，或清除后让后续任务重新询问。'));
        } else {
          keyChildren.push(h('div', {
            key: 'key-title',
            style: { fontWeight: 600, fontSize: '12.5px', marginBottom: '3px', color: TONE_COLORS.warn },
          }, '窗口 key 模式尚未生效'));
          keyChildren.push(h('div', {
            key: 'key-desc',
            style: { fontSize: '12px', color: secondary, marginBottom: '5px', wordBreak: 'break-word' },
          }, '外部方向提供方配置不完整：providerBaseUrl 与 providerModel 需同时配置。请检查 profile 中 dsh-direction-layer 的配置；本窗口 key 输入框会在配置完整后自动出现。'));
        }
        if (keyMissing || keyReady) {
          keyChildren.push(h('form', {
            key: 'key-form',
            onSubmit: saveWindowKey,
            style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginBottom: '5px' },
          }, [
            h('input', {
              key: 'key-input',
              ref: keyInputRef,
              type: 'password',
              name: 'direction-window-key',
              autoComplete: 'off',
              autoCapitalize: 'off',
              autoCorrect: 'off',
              spellCheck: false,
              placeholder: keyMissing ? '输入本次窗口的方向模式 key' : '输入新 key 以替换本窗口 key',
              value: keyInput,
              disabled: keyBusy,
              onChange: function (e) {
                var v = e && e.target && typeof e.target.value === 'string' ? e.target.value : '';
                setKeyInput(v);
                if (keyError) setKeyError('');
              },
              style: keyInputStyle,
              'aria-label': '本次窗口的方向模式 API key',
              'data-direction-layer': 'key-input',
            }),
            h('button', {
              key: 'key-save',
              type: 'submit',
              disabled: keyBusy,
              style: keyPrimaryStyle,
            }, keyBusy ? '处理中…' : (keyReady ? '替换本窗口 key' : '保存并启用')),
            keyReady ? h('button', {
              key: 'key-clear',
              type: 'button',
              disabled: keyBusy,
              onClick: clearWindowKey,
              style: buttonStyle,
            }, '清除本窗口 key') : null,
          ]));
        }
        if (keyNotice) {
          keyChildren.push(h('div', {
            key: 'key-notice',
            style: { fontSize: '12px', color: TONE_COLORS.good, marginBottom: '4px', wordBreak: 'break-word' },
          }, keyNotice));
        }
        if (keyError) {
          keyChildren.push(h('div', {
            key: 'key-error',
            style: { fontSize: '12px', color: TONE_COLORS.error, marginBottom: '4px', wordBreak: 'break-word' },
          }, keyError));
        }
        keyChildren.push(h('div', {
          key: 'key-privacy',
          style: { fontSize: '11px', color: tertiary, wordBreak: 'break-word' },
        }, 'key 只发送给本机 Host 并保存在内存，不会出现在聊天、审计、用量或错误提示中。'));
        keyBox = h('div', {
          key: 'window-key',
          style: {
            padding: '8px',
            marginBottom: '8px',
            borderRadius: '8px',
            border: '1px solid ' + (keyMissing ? TONE_COLORS.warn : border),
            background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08))',
          },
          'data-direction-layer': 'window-key',
        }, keyChildren);
      }

      var children = [
        h('div', {
          key: 'bar',
          style: barStyle,
          'data-direction-layer': 'bar',
        }, [
          h('span', {
            key: 'dot',
            'aria-hidden': 'true',
            style: { color: toneColor, fontSize: '10px', flex: '0 0 auto' },
          }, TONE_GLYPHS[status.tone] || '○'),
          h('span', {
            key: 'name',
            style: { flex: '0 0 auto', fontWeight: 600, whiteSpace: 'nowrap' },
          }, '方向层'),
          h('span', { key: 'pill', style: pillStyle, title: status.detail }, status.label),
          h('span', { key: 'lead', style: leadStyle, title: barTitle }, status.lead || '等待方向卡'),
          h('button', {
            key: 'toggle',
            type: 'button',
            'aria-expanded': expanded ? 'true' : 'false',
            title: '展开/收起方向与思考介入轨迹（只展示方向卡、审计和外部调用摘要，不展示隐藏原始思维链）',
            style: buttonStyle,
            onClick: function () { setExpanded(function (v) { return !v; }); },
          }, expanded ? '收起轨迹 ▴' : ('思考轨迹' + (events.length ? ' (' + events.length + ')' : '') + ' ▾')),
        ]),
      ];

      if (expanded) {
        var panelChildren = [];
        if (keyBox) panelChildren.push(keyBox);
        panelChildren.push(h('div', {
          key: 'meta',
          style: {
            display: 'flex', flexWrap: 'wrap', gap: '4px 14px',
            color: secondary, fontSize: '12px', marginBottom: '6px',
          },
        }, [
          h('span', { key: 'version' }, '版本 v' + version),
          h('span', { key: 'updates' }, '方向更新 ' + updateCount + ' 次（模型 ' + modelUpdates + ' / 用户 ' + userUpdates + '，自动刷新 ' + autoUpdates + '）'),
          h('span', { key: 'preset' }, '会话预设 ' + preset + (state && state.auto ? ' · 自动' : '')),
        ]));
        if (state && state.providerError) {
          panelChildren.push(h('div', {
            key: 'provider-error',
            style: { color: TONE_COLORS.error, fontSize: '12px', marginBottom: '6px', wordBreak: 'break-word' },
          }, '外部思考提供方错误：' + state.providerError + '（旧方向卡继续有效）'));
        }
        if (state && state.pendingUserRefresh) {
          panelChildren.push(h('div', {
            key: 'pending',
            style: { color: TONE_COLORS.warn, fontSize: '12px', marginBottom: '6px' },
          }, '已收到新的用户输入，等待主模型在下一个检查点通过 direction_propose 更新方向卡；下一次工具调用时也会重新提示。'));
        }
        if (nextStep) {
          panelChildren.push(h('div', {
            key: 'next',
            style: { fontSize: '12.5px', marginBottom: '5px', wordBreak: 'break-word' },
          }, [
            h('span', { key: 'label', style: { color: secondary } }, '下一步验证：'),
            h('span', { key: 'value' }, nextStep),
          ]));
        }
        panelChildren.push(h('div', {
          key: 'status-detail',
          style: { fontSize: '12px', color: secondary, marginBottom: '4px', wordBreak: 'break-word' },
        }, status.detail));
        panelChildren.push(h('div', {
          key: 'tl-head',
          style: { fontSize: '11.5px', color: tertiary, margin: '8px 0 2px' },
        }, '方向与思考介入轨迹（最新在上；只展示方向卡变更、审计与外部调用摘要，不展示隐藏原始思维链）'));
        if (!events.length) {
          panelChildren.push(h('div', {
            key: 'empty',
            style: { fontSize: '12px', color: tertiary, padding: '4px 0' },
          }, '还没有可见记录：方向卡建立、方向更新或外部思考调用后会出现在这里。'));
        } else {
          events.forEach(function (ev, index) {
            var evTone = ev && TONE_COLORS[ev.tone] ? ev.tone : 'idle';
            panelChildren.push(h('div', {
              key: 'ev-' + index,
              style: {
                display: 'flex', alignItems: 'flex-start', gap: '8px',
                padding: '4px 0', minWidth: 0,
                borderTop: index === 0 ? 'none' : '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.12))',
              },
            }, [
              h('span', {
                key: 't',
                style: { flex: '0 0 auto', color: tertiary, fontSize: '11px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', paddingTop: '1px' },
              }, formatClock(ev && ev.at)),
              h('span', {
                key: 'g',
                'aria-hidden': 'true',
                style: { flex: '0 0 12px', color: TONE_COLORS[evTone], fontSize: '10px', textAlign: 'center', paddingTop: '2px' },
              }, TONE_GLYPHS[evTone] || '○'),
              h('span', {
                key: 'x',
                style: { flex: '1 1 auto', minWidth: 0, fontSize: '12px', wordBreak: 'break-word' },
              }, ev && ev.text ? String(ev.text) : ''),
            ]));
          });
        }
        panelChildren.push(h('div', {
          key: 'foot',
          style: { marginTop: '8px', fontSize: '11px', color: tertiary },
        }, '方向卡由外部思考提供方或主模型提议，插件只记录并核对结构；完成检查不独立验真。原始 CoT 不在本面板展示。'));
        children.push(h('div', { key: 'panel', style: panelStyle, 'data-direction-layer': 'panel' }, panelChildren));
      }

      var trigger = h('button', {
        key: 'trigger',
        ref: triggerRef,
        type: 'button',
        'aria-expanded': expanded ? 'true' : 'false',
        'aria-haspopup': 'dialog',
        title: barTitle,
        onClick: function () {
          if (expanded) setExpanded(false);
          else openPopover();
        },
        style: triggerStyle,
        'data-direction-layer': 'header-trigger',
      }, [
        h('span', {
          key: 'dot',
          'aria-hidden': 'true',
          style: { color: toneColor, fontSize: '9px', lineHeight: 1, flex: '0 0 auto' },
        }, TONE_GLYPHS[status.tone] || '○'),
        h('span', { key: 'name', style: { fontWeight: 600, whiteSpace: 'nowrap' } }, '方向层'),
        h('span', { key: 'status', style: triggerStatusStyle }, status.label),
      ]);

      var rootChildren = [trigger];
      if (expanded) {
        if (failed) {
          children.unshift(h('div', {
            key: 'stale',
            style: { color: TONE_COLORS.warn, fontSize: '11.5px', marginBottom: '6px', wordBreak: 'break-word' },
          }, '状态刷新失败，显示的是上次成功读取的数据。'));
        }
        rootChildren.push(h('div', {
          key: 'popover',
          ref: popoverRef,
          role: 'dialog',
          'aria-label': '方向层状态与思考轨迹',
          style: popoverStyle,
          'data-direction-layer': 'popover',
        }, children));
      }

      return h('div', {
        style: rootStyle,
        'data-direction-layer': 'root',
        'data-direction-layer-state': status.label,
      }, rootChildren);
    }

    function agentPresetId(session) {
      var values = session && session.projectionValues;
      var preset = values && values.agentPreset;
      if (typeof preset === 'string') return preset;
      if (preset && typeof preset === 'object' && typeof preset.id === 'string') return preset.id;
      return '';
    }

    function heroKeyVisible(session) {
      return !!(session && session.blank === true && agentPresetId(session) === 'direction');
    }

    // Shown in a new task's hero area before the first message. The blank session
    // already exists and selecting a preset records `agent-preset/selected`;
    // the key prompt lives in conversation.input.dock, which (unlike a composer
    // footer) is rendered above the input card in both hero and normal sessions.
    function HeroKeyGate(props) {
      // Slot occupants receive the scoped standard hooks `useSession` and
      // `useProjection`, not the slot owner's `session` value. The session
      // snapshot carries `blank`; the selected preset is a session projection.
      var session = props && props.session;
      if (props && typeof props.useSession === 'function') {
        var liveSession = props.useSession(function (snapshot) { return snapshot; });
        if (liveSession) session = liveSession;
      }
      var preset = session && session.projectionValues ? session.projectionValues.agentPreset : undefined;
      if (props && typeof props.useProjection === 'function') {
        var projected = props.useProjection('agentPreset');
        if (typeof projected === 'string' && projected) preset = projected;
      }
      var presetId = typeof preset === 'string' ? preset : (preset && typeof preset.id === 'string' ? preset.id : '');
      var blank = !!(session && session.blank === true);
      var sessionId = props && typeof props.sessionId === 'string' && props.sessionId
        ? props.sessionId
        : (session && typeof session.id === 'string' ? session.id : '');
      if (!sessionId || !blank || presetId !== 'direction') return null;
      return h(WindowKeyBox, { key: 'hero-window-key', sessionId: sessionId });
    }

    function WindowKeyBox(props) {
      var sessionId = props && typeof props.sessionId === 'string' ? props.sessionId : '';
      var providerState = React.useState(null);
      var provider = providerState[0];
      var setProvider = providerState[1];
      var keyInputState = React.useState('');
      var keyInput = keyInputState[0];
      var setKeyInput = keyInputState[1];
      var keyBusyState = React.useState(false);
      var keyBusy = keyBusyState[0];
      var setKeyBusy = keyBusyState[1];
      var keyNoticeState = React.useState('');
      var keyNotice = keyNoticeState[0];
      var setKeyNotice = keyNoticeState[1];
      var keyErrorState = React.useState('');
      var keyError = keyErrorState[0];
      var setKeyError = keyErrorState[1];
      var keyInputRef = typeof React.useRef === 'function' ? React.useRef(null) : null;
      var keyMissing = !!(provider && provider.keyPrompt === true);
      var keyReady = !!(provider && provider.configured === true && provider.keySource === 'window');

      React.useEffect(function () {
        if (!keyMissing) return undefined;
        var timer = setTimeout(function () {
          try {
            if (keyInputRef && keyInputRef.current && typeof keyInputRef.current.focus === 'function') {
              keyInputRef.current.focus();
            }
          } catch (_) { /* focus is best effort */ }
        }, 80);
        return function () { clearTimeout(timer); };
      }, [keyMissing, sessionId]);

      React.useEffect(function () {
        if (!sessionId) {
          setProvider(null);
          return undefined;
        }
        var cancelled = false;
        var timer = null;
        var controller = null;

        async function load() {
          if (controller) {
            try { controller.abort(); } catch (_) { /* ignore */ }
          }
          controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          try {
            var url = new URL('direction-layer/api/window-key', document.baseURI);
            url.searchParams.set('sessionId', sessionId);
            var res = await fetch(url.href, {
              method: 'GET',
              cache: 'no-store',
              credentials: 'same-origin',
              headers: { accept: 'application/json' },
              signal: controller ? controller.signal : undefined,
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            var json = await res.json();
            if (!json || json.ok !== true || !json.provider) throw new Error('invalid payload');
            if (!cancelled) setProvider(json.provider);
          } catch (err) {
            // Keep the last known provider state; the next poll retries.
          } finally {
            if (!cancelled) timer = setTimeout(load, 2000);
          }
        }
        load();
        return function () {
          cancelled = true;
          if (timer) clearTimeout(timer);
          if (controller) {
            try { controller.abort(); } catch (_) { /* ignore */ }
          }
        };
      }, [sessionId]);

      if (!sessionId || !provider) return null;
      var shown = provider.keyMode === 'window'
        && (provider.keyPrompt === true || provider.keySource === 'window' || provider.status === 'misconfigured');
      if (!shown) return null;

      async function saveWindowKey(event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        var key = String(keyInput || '').trim();
        if (!key) {
          setKeyError('请输入方向模式 key。');
          return;
        }
        setKeyBusy(true);
        setKeyError('');
        setKeyNotice('');
        try {
          var url = new URL('direction-layer/api/window-key', document.baseURI);
          url.searchParams.set('sessionId', sessionId);
          var res = await fetch(url.href, {
            method: 'POST',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ sessionId: sessionId, key: key }),
          });
          var json = null;
          try { json = await res.json(); } catch (_) { /* invalid JSON handled below */ }
          if (!res.ok || !json || json.ok !== true || !json.provider) {
            var code = json && json.error ? json.error : ('HTTP ' + res.status);
            throw new Error(code === 'invalid_key' ? 'key 为空、过长或包含控制字符' : code);
          }
          setKeyInput('');
          setProvider(json.provider);
          setKeyNotice('key 已保存到本次窗口内存；首条消息即可使用外部思考建立方向卡，关闭 DSH 后清除。');
        } catch (err) {
          setKeyError('保存失败：' + (err && err.message ? err.message : '请求失败'));
        } finally {
          setKeyBusy(false);
        }
      }

      async function clearWindowKey() {
        setKeyBusy(true);
        setKeyError('');
        setKeyNotice('');
        try {
          var url = new URL('direction-layer/api/window-key', document.baseURI);
          url.searchParams.set('sessionId', sessionId);
          var res = await fetch(url.href, {
            method: 'DELETE',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
          });
          var json = null;
          try { json = await res.json(); } catch (_) { /* invalid JSON handled below */ }
          if (!res.ok || !json || json.ok !== true || !json.provider) throw new Error('HTTP ' + res.status);
          setKeyInput('');
          setProvider(json.provider);
          setKeyNotice('本窗口 key 已清除；方向模式将在保存新 key 后使用外部思考。');
        } catch (err) {
          setKeyError('清除失败：' + (err && err.message ? err.message : '请求失败'));
        } finally {
          setKeyBusy(false);
        }
      }

      var secondary = 'var(--dsw-alias-label-secondary, #b4b7bd)';
      var tertiary = 'var(--dsw-alias-label-tertiary, #8b8f98)';
      var border = 'var(--dsw-alias-border-l2, rgba(128,128,128,0.20))';
      var inputStyle = {
        flex: '1 1 220px',
        minWidth: 0,
        boxSizing: 'border-box',
        padding: '5px 8px',
        borderRadius: '6px',
        border: '1px solid ' + border,
        background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.05))',
        color: 'inherit',
        fontFamily: 'inherit',
        fontSize: '12px',
        outline: 'none',
      };
      var saveStyle = {
        flex: '0 0 auto',
        appearance: 'none',
        background: 'transparent',
        border: '1px solid ' + TONE_COLORS.active,
        borderRadius: '6px',
        color: TONE_COLORS.active,
        cursor: keyBusy ? 'default' : 'pointer',
        fontFamily: 'inherit',
        fontSize: '11.5px',
        lineHeight: 1.5,
        padding: '3px 9px',
        whiteSpace: 'nowrap',
        opacity: keyBusy ? 0.6 : 1,
      };
      var smallStyle = {
        flex: '0 0 auto',
        appearance: 'none',
        background: 'transparent',
        border: '1px solid ' + border,
        borderRadius: '6px',
        color: secondary,
        cursor: keyBusy ? 'default' : 'pointer',
        fontFamily: 'inherit',
        fontSize: '11.5px',
        lineHeight: 1.5,
        padding: '3px 9px',
        whiteSpace: 'nowrap',
      };
      var children = [];
      if (keyMissing) {
        children.push(h('div', {
          key: 'title',
          style: { fontWeight: 600, fontSize: '12.5px', marginBottom: '3px', color: TONE_COLORS.warn },
        }, '需要本次窗口的方向模式 key'));
        children.push(h('div', {
          key: 'desc',
          style: { fontSize: '12px', color: secondary, marginBottom: '7px', wordBreak: 'break-word' },
        }, '当前新会话已选择「方向模式」。在发送首条消息前先输入本次窗口的 key；保存后，首条消息会直接用外部思考建立方向卡。key 只保存在 Host 内存，关闭 DSH 后清除。'));
      } else if (keyReady) {
        children.push(h('div', {
          key: 'title',
          style: { fontWeight: 600, fontSize: '12.5px', marginBottom: '3px', color: TONE_COLORS.good },
        }, '本窗口 key 已就绪（仅内存）'));
        children.push(h('div', {
          key: 'desc',
          style: { fontSize: '12px', color: secondary, marginBottom: '7px', wordBreak: 'break-word' },
        }, '首条消息会使用本次窗口内存中的 key 建立方向卡；也可替换或清除本窗口 key。关闭 DSH 后清除。'));
      } else {
        children.push(h('div', {
          key: 'title',
          style: { fontWeight: 600, fontSize: '12.5px', marginBottom: '3px', color: TONE_COLORS.warn },
        }, '窗口 key 模式尚未生效'));
        children.push(h('div', {
          key: 'desc',
          style: { fontSize: '12px', color: secondary, marginBottom: '5px', wordBreak: 'break-word' },
        }, '外部方向提供方配置不完整：providerBaseUrl 与 providerModel 需同时配置。请检查 profile 中 dsh-direction-layer 的配置；配置完整后这里会自动出现 key 输入框。'));
      }
      if (keyMissing || keyReady) {
        children.push(h('form', {
          key: 'form',
          onSubmit: saveWindowKey,
          style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginBottom: '5px' },
        }, [
          h('input', {
            key: 'input',
            ref: keyInputRef,
            type: 'password',
            name: 'direction-window-key',
            autoComplete: 'off',
            autoCapitalize: 'off',
            autoCorrect: 'off',
            spellCheck: false,
            placeholder: keyMissing ? '输入本次窗口的方向模式 key' : '输入新 key 以替换本窗口 key',
            value: keyInput,
            disabled: keyBusy,
            onChange: function (e) {
              var v = e && e.target && typeof e.target.value === 'string' ? e.target.value : '';
              setKeyInput(v);
              if (keyError) setKeyError('');
            },
            style: inputStyle,
            'aria-label': '本次窗口的方向模式 API key',
            'data-direction-layer': 'hero-key-input',
          }),
          h('button', {
            key: 'save',
            type: 'submit',
            disabled: keyBusy,
            style: saveStyle,
            'data-direction-layer': 'hero-key-save',
          }, keyBusy ? '处理中…' : (keyReady ? '替换本窗口 key' : '保存并启用')),
          keyReady ? h('button', {
            key: 'clear',
            type: 'button',
            disabled: keyBusy,
            onClick: clearWindowKey,
            style: smallStyle,
            'data-direction-layer': 'hero-key-clear',
          }, '清除本窗口 key') : null,
        ]));
      }
      if (keyNotice) {
        children.push(h('div', {
          key: 'notice',
          style: { fontSize: '12px', color: TONE_COLORS.good, marginBottom: '4px', wordBreak: 'break-word' },
        }, keyNotice));
      }
      if (keyError) {
        children.push(h('div', {
          key: 'error',
          style: { fontSize: '12px', color: TONE_COLORS.error, marginBottom: '4px', wordBreak: 'break-word' },
        }, keyError));
      }
      children.push(h('div', {
        key: 'privacy',
        style: { fontSize: '11px', color: tertiary, wordBreak: 'break-word' },
      }, 'key 只发送给本机 Host 并保存在内存，不会出现在聊天、审计、用量或错误提示中。'));

      return h('div', {
        style: {
          width: 'calc(100% - 24px)',
          maxWidth: '860px',
          margin: '0 auto 8px',
          boxSizing: 'border-box',
          padding: '10px 12px',
          borderRadius: 'var(--dsw-radius-md, 10px)',
          border: '1px solid ' + (keyMissing ? TONE_COLORS.warn : border),
          background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08))',
          fontFamily: 'var(--dsw-font-family-base, inherit)',
          fontSize: 'var(--dsw-font-xs-13, 13px)',
          lineHeight: 1.5,
          color: 'var(--dsw-alias-label-primary, inherit)',
        },
        'data-direction-layer': 'hero-window-key',
      }, children);
    }

    var inject = ['slots'];

    function apply(ctx) {
      // The session-header chip + popover keep the conversation card and the
      // area under the composer clear; key entry stays in the input dock.
      ctx.slots.inject('conversation.session.header.utilities', function () {
        return ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'direction-layer',
          order: 30,
        }, DirectionPanel);
      });
      ctx.slots.inject('conversation.input.dock', function () {
        return ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'direction-layer-hero-key',
          order: 45,
        }, HeroKeyGate);
      });
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.__directionLayerTest = { agentPresetId: agentPresetId, heroKeyVisible: heroKeyVisible };
    return module.exports;
  },
});
