/**
 * UI state payload, audit timeline and window-key HTTP route for Direction Layer.
 * Extracted from index.js so the Host entry stays focused on wiring and control flow.
 * All stateful dependencies are injected by index.js; this module has no module-level state.
 */
export function createStateRoutes({
  ctx,
  states,
  store,
  presetOf,
  providerPublicInfo,
  traceBySession,
  clipText,
  isDoneReady,
  autoRefreshCountOf,
  rememberWindowKey,
  forgetWindowKey,
  resetAutoRefreshKeys,
  refreshAfterWindowKey,
}) {
  function auditTimelineEvent(record) {
    const atMs = Date.parse(record.at || '') || 0;
    const before = record.before && record.before.initialized ? record.before : null;
    const after = record.after && record.after.initialized ? record.after : null;
    const oldLead = before?.leading_item || '（无）';
    const newLead = after?.leading_item || '（无）';
    let tone = 'info';
    let text = '';
    switch (record.type) {
      case 'started':
        if (record.auto) {
          text = record.card?.leading_item
            ? `方向层已启动（方向模式）：初始方向卡（v${record.card.version ?? '?'}）：${record.card.leading_item}`
            : '方向层已启动（方向模式）';
        } else {
          text = record.card?.leading_item
            ? `手动启动方向层：初始方向卡（v${record.card.version ?? '?'}）：${record.card.leading_item}`
            : '手动启动方向层';
        }
        break;
      case 'direction/initial':
        tone = 'good';
        text = `初始方向卡（v${after?.version ?? '?'}）：${newLead}`;
        break;
      case 'direction/update':
        tone = 'good';
        text = `${record.actor === 'model' ? '主模型更新方向' : '刷新方向卡'}：${oldLead} → ${newLead}`;
        break;
      case 'direction/auto-update':
        tone = 'good';
        text = `自动刷新方向卡：${oldLead} → ${newLead}`;
        break;
      case 'direction/override':
        text = `用户覆盖方向：${oldLead} → ${newLead}`;
        break;
      case 'direction/rejected':
        tone = 'error';
        text = `方向提议被拒绝：${record.summary || '未通过校验'}`;
        break;
      case 'completion/rejected':
        tone = 'error';
        text = `完成检查被拒绝：${record.summary || '未通过校验'}`;
        break;
      case 'direction/completed':
        tone = 'good';
        text = `完成检查通过：${record.summary || '已记录证据'}`;
        break;
      case 'direction/completion-bypassed':
        tone = 'warn';
        text = `未完成检查即结束：${record.summary || '检测到收尾声明但未调用 direction_complete'}`;
        break;
      case 'context/forget':
        tone = 'warn';
        text = `主动遗忘上下文：${record.detail?.kinds ? JSON.stringify(record.detail.kinds) : record.summary || 'tombstone'}`;
        break;
      case 'memory/promote':
        tone = 'good';
        text = `长期状态提升：${record.summary || 'promoted'}`;
        break;
      case 'memory/promotion-rejected':
        tone = 'warn';
        text = `Promote 被拒绝并进入待处理队列：${record.detail?.reason || record.summary || ''}`;
        break;
      case 'memory/conflict-opened':
        tone = 'warn';
        text = `事实冲突已打开（disputed）：${record.summary || ''}`;
        break;
      case 'memory/conflict-resolved':
        tone = 'good';
        text = `冲突已解决：${record.summary || ''}`;
        break;
      case 'memory/rehydration-escalated':
        tone = 'warn';
        text = `重检索达阈值，停止遗忘并升级：${record.summary || ''}`;
        break;
      case 'refresh/requested':
        text = '已请求主模型刷新方向（等待 direction_propose 提交新卡）';
        break;
      case 'provider/error':
        tone = 'error';
        text = `外部思考提供方失败：${record.summary || '未知错误'}（旧方向卡继续有效）`;
        break;
      case 'provider/misconfigured':
        tone = 'error';
        text = `外部思考提供方配置不完整：${record.summary || ''}`;
        break;
      case 'paused':
        tone = 'warn';
        text = '用户暂停方向层';
        break;
      case 'resumed':
        text = '用户恢复方向层';
        break;
      case 'off':
        text = '方向层已关闭（保留记录）';
        break;
      default:
        text = record.summary || record.type;
    }
    return {
      at: atMs,
      source: 'audit',
      kind: record.type,
      actor: record.actor || null,
      tone,
      text: clipText(text, 500),
    };
  }

  /** Read-only payload for the composer-dock UI. Never runs a model or mutates state. */
  function buildStatePayload(sessionId) {
    const agent = ctx.agents.get(sessionId) ?? null;
    const state = states.get(sessionId) ?? (() => {
      try { return store.load(sessionId); } catch { return null; }
    })();
    let rawPreset = null;
    try { rawPreset = agent ? presetOf(agent) : null; } catch { rawPreset = null; }
    const preset = typeof rawPreset === 'string' ? rawPreset : (rawPreset && typeof rawPreset.id === 'string' ? rawPreset.id : null);
    const provider = providerPublicInfo();
    let audit = [];
    try { audit = store.recent(sessionId, 40); } catch { audit = []; }
    const auditEvents = audit.map(auditTimelineEvent);
    const latestAuditAt = auditEvents.reduce((max, event) => Math.max(max, event.at || 0), 0);
    const trace = traceBySession.get(sessionId) ?? [];
    const latestTraceAt = trace.reduce((max, event) => Math.max(max, event.at || 0), 0);
    const traceEvents = trace
      .filter((event) => {
        if (event.kind !== 'auto-progress') return true;
        // An in-flight progress line is superseded by a later audit event or a
        // later trace line (error/next attempt), and expires after two minutes.
        return event.at >= latestAuditAt && event.at >= latestTraceAt && (Date.now() - event.at) < 120000;
      })
      .map((event) => ({
        at: event.at,
        source: 'trace',
        kind: event.kind,
        actor: 'auto',
        tone: event.tone || 'info',
        text: clipText(event.text, 500),
      }));
    const timeline = [...auditEvents, ...traceEvents]
      .sort((a, b) => (a.at || 0) - (b.at || 0))
      .slice(-20);
    const card = state?.card && state.card.initialized ? state.card : null;
    const autoUpdates = autoRefreshCountOf(state);
    // Effective provider status for this window: a saved in-memory key makes the
    // provider usable even if the last persisted run failed before the key existed;
    // a cleared window key hides stale "ok" and asks for a key again.
    let effectiveProviderStatus = state ? (state.providerStatus || 'not_configured') : null;
    let effectiveProviderError = state?.providerError ? clipText(state.providerError, 240) : null;
    if (state && provider.configured && (effectiveProviderStatus === 'not_configured' || effectiveProviderStatus === 'misconfigured')) {
      effectiveProviderStatus = 'configured';
      effectiveProviderError = null;
    }
    if (state && provider.keyPrompt) {
      effectiveProviderStatus = 'misconfigured';
      effectiveProviderError = null;
    }
    return {
      ok: true,
      sessionId,
      at: Date.now(),
      preset,
      provider,
      state: state ? {
        active: state.active === true,
        paused: state.paused === true,
        completed: state.completed === true,
        auto: state.auto === true,
        autoDisabled: state.autoDisabled === true,
        mode: state.mode || null,
        card: card ? {
          version: card.version ?? null,
          leading_item: typeof card.leading_item === 'string' ? card.leading_item : '',
          next_verification_action: typeof card.next_verification_action === 'string' ? card.next_verification_action : '',
          source: card.source || null,
          updatedAt: card.updatedAt ?? card.at ?? null,
        } : null,
        providerStatus: effectiveProviderStatus,
        providerError: effectiveProviderError,
        pendingUserRefresh: state.pendingUserRefresh === true,
        completionBypass: state.completionBypass && state.active === true && state.completed !== true ? {
          at: Number.isFinite(state.completionBypass.at) ? state.completionBypass.at : null,
          turn: Number.isFinite(state.completionBypass.turn) ? state.completionBypass.turn : null,
          reason: typeof state.completionBypass.reason === 'string' ? state.completionBypass.reason : 'claimed_without_check',
          nudged: state.completionBypass.nudged === true,
        } : null,
        degraded: state.degraded === true,
        modelUpdates: state.modelUpdates ?? 0,
        userUpdates: state.userUpdates ?? 0,
        updateCount: state.updateCount ?? 0,
        autoUpdates,
        updatedAt: Number.isFinite(state.updatedAt) ? state.updatedAt : null,
        memory: state.memory ? {
          factsActive: state.memory.verified_facts.filter((f) => f.status === 'active').length,
          factsStale: state.memory.verified_facts.filter((f) => f.status === 'stale').length,
          factsDisputed: state.memory.verified_facts.filter((f) => f.status === 'disputed').length,
          openConflicts: state.memory.conflicts.filter((c) => !c.resolution).length,
          pendingPromotions: state.memory.promoteQueue.filter((p) => p.status === 'pending').length,
          tombstones: state.memory.tombstones.length,
          escalations: state.memory.escalations.length,
          forgottenChars: state.memory.stats.forgottenChars || 0,
          rehydrations: state.memory.stats.rehydrations || 0,
          doneReady: isDoneReady(state),
        } : null,
        context: state.context || null,
      } : null,
      timeline,
    };
  }

  /** Read a small JSON request body; supports real Node streams and test mocks via req.body. */
  function readJsonBody(req, limit = 16384) {
    const fromRaw = (raw) => {
      if (raw === undefined || raw === null || raw === '') return {};
      if (typeof raw === 'object' && !Buffer.isBuffer(raw)) return raw;
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
      if (Buffer.byteLength(text) > limit) {
        const error = new Error('payload_too_large');
        error.code = 'payload_too_large';
        throw error;
      }
      if (!text.trim()) return {};
      try {
        return JSON.parse(text);
      } catch {
        const error = new Error('invalid_json');
        error.code = 'invalid_json';
        throw error;
      }
    };
    if (Object.prototype.hasOwnProperty.call(req, 'body')) return Promise.resolve(fromRaw(req.body));
    return new Promise((resolve, reject) => {
      let size = 0;
      let done = false;
      let tooLarge = false;
      const chunks = [];
      const fail = (code) => {
        if (done) return;
        done = true;
        const error = new Error(code);
        error.code = code;
        reject(error);
      };
      req.on('data', (chunk) => {
        if (done) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        size += buf.length;
        if (size > limit) {
          // Do not destroy the request here: doing so before the handler writes
          // its response makes the client see a connection reset instead of the
          // real 413 JSON error. Drop the buffered data, drain to `end` (bounded
          // by the server's request timeout), then reject with payload_too_large.
          tooLarge = true;
          chunks.length = 0;
          return;
        }
        if (!tooLarge) chunks.push(buf);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        if (tooLarge) {
          const error = new Error('payload_too_large');
          error.code = 'payload_too_large';
          reject(error);
          return;
        }
        try { resolve(fromRaw(Buffer.concat(chunks).toString('utf8'))); } catch (error) { reject(error); }
      });
      req.on('error', () => fail('invalid_body'));
    });
  }

  function normalizeWindowKey(value) {
    if (typeof value !== 'string') return '';
    const key = value.trim();
    if (!key || key.length > 512) return '';
    if (/[\u0000-\u001f\u007f]/u.test(key)) return '';
    return key;
  }

  /** Mount the state/window-key route on the Host web server (optional capability). */
  function registerStateRoute(target) {
    const webServer = target?.webServer ?? (typeof target?.get === 'function' ? target.get('webServer') : null);
    if (!webServer || typeof webServer.register !== 'function') return;
    const sendJson = (res, status, body) => {
      const text = JSON.stringify(body);
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-length': Buffer.byteLength(text),
      });
      res.end(text);
    };
    const validSessionId = (value) => {
      const sessionId = typeof value === 'string' ? value.trim() : '';
      return sessionId && sessionId.length <= 256 ? sessionId : '';
    };
    const handler = async (req, res, peer) => {
      // The window key is a Host-wide credential and session state is private;
      // only an authenticated owner Peer may read or change either. DSH's
      // `auth: 'required'` rejects unauthenticated local callers; this second
      // check also excludes any future non-owner authenticated Peer.
      if (peer?.principal?.kind !== 'owner') {
        sendJson(res, 403, { ok: false, error: 'forbidden' });
        return;
      }
      try {
        const method = String(req.method || 'GET').toUpperCase();
        const url = new URL(req.url || '/', 'http://localhost');
        const path = url.pathname.replace(/^\/direction-layer\/api/u, '') || '/';
        const querySessionId = validSessionId(url.searchParams.get('sessionId') || '');

        if (path === '/state') {
          if (method !== 'GET') {
            sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
            return;
          }
          if (!querySessionId) {
            sendJson(res, 400, { ok: false, error: 'missing_or_invalid_session_id' });
            return;
          }
          sendJson(res, 200, buildStatePayload(querySessionId));
          return;
        }

        if (path === '/window-key') {
          if (method === 'GET') {
            sendJson(res, 200, { ok: true, provider: providerPublicInfo() });
            return;
          }
          if (method === 'DELETE') {
            forgetWindowKey();
            resetAutoRefreshKeys();
            sendJson(res, 200, querySessionId ? buildStatePayload(querySessionId) : { ok: true, provider: providerPublicInfo() });
            return;
          }
          if (method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
            return;
          }
          let body;
          try {
            body = await readJsonBody(req);
          } catch (error) {
            const tooLarge = error?.code === 'payload_too_large';
            sendJson(res, tooLarge ? 413 : 400, { ok: false, error: tooLarge ? 'payload_too_large' : 'invalid_json' });
            return;
          }
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            sendJson(res, 400, { ok: false, error: 'invalid_json' });
            return;
          }
          const sessionId = querySessionId || validSessionId(body.sessionId);
          if (body.sessionId !== undefined && sessionId === '') {
            sendJson(res, 400, { ok: false, error: 'missing_or_invalid_session_id' });
            return;
          }
          const key = normalizeWindowKey(body.key);
          if (!key) {
            sendJson(res, 400, { ok: false, error: 'invalid_key' });
            return;
          }
          rememberWindowKey(key);
          resetAutoRefreshKeys();
          const payload = sessionId ? buildStatePayload(sessionId) : { ok: true, provider: providerPublicInfo() };
          sendJson(res, 200, payload);
          if (sessionId) refreshAfterWindowKey(sessionId);
          return;
        }

        sendJson(res, 404, { ok: false, error: 'not_found' });
      } catch {
        try { sendJson(res, 500, { ok: false, error: 'internal_error' }); } catch { /* already ended */ }
      }
    };
    const register = () => webServer.register({
      auth: 'required',
      kind: 'prefix',
      path: '/direction-layer/api',
      handler,
    });
    if (typeof target.effect === 'function') target.effect(register);
    else register();
  }

  return { auditTimelineEvent, buildStatePayload, readJsonBody, normalizeWindowKey, registerStateRoute };
}
