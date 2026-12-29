/**
 * Trigger Antigravity's local language server to reload available models live.
 * Fails gracefully when LS env vars are absent or unreachable.
 */
export async function triggerLiveModelRefresh() {
  const lsAddr = (process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = (process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!lsAddr) {
    return {
      attempted: false,
      refreshed: false,
      reason: 'ANTIGRAVITY_LS_ADDRESS not set; restart or reopen model picker to refresh.',
    };
  }
  const baseUrl = /^https?:\/\//i.test(lsAddr) ? lsAddr : `http://${lsAddr}`;
  const url = `${baseUrl.replace(/\/+$/, '')}/exa.language_server_pb.LanguageServerService/GetAvailableModels`;
  const headers = { 'Content-Type': 'application/json' };
  if (csrfToken) headers['x-codeium-csrf-token'] = csrfToken;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ forceRefresh: true }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return { attempted: true, refreshed: false, reason: `HTTP ${res.status}` };
    }
    return { attempted: true, refreshed: true };
  } catch (err) {
    return {
      attempted: true,
      refreshed: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
