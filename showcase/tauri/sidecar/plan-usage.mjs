// Same read-only usage request as openai/codex backend-client. Never forward
// provider responses, account IDs, credentials or errors to the webview.
export async function readPlan(resolve, request = fetch, now = Date.now) {
  const { accountId, accessToken } = await resolve();
  if (!accountId || !accessToken) return {};
  const response = await request('https://chatgpt.com/backend-api/wham/usage', {
    redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + accessToken, 'ChatGPT-Account-Id': accountId, Accept: 'application/json' }
  });
  if (!response.ok) return {};
  const { rate_limit: limits } = await response.json();
  const result = {};
  for (const window of [limits?.primary_window, limits?.secondary_window]) {
    const key = window?.limit_window_seconds === 18000 ? 'five' :
      window?.limit_window_seconds === 604800 ? 'week' : null;
    if (!key) continue;
    const { used_percent: used, reset_at: reset } = window;
    if (!Number.isFinite(used) || used < 0 || used > 100) continue;
    if (reset != null && (!Number.isSafeInteger(reset) || reset * 1000 <= now() || reset > 8640000000000)) continue;
    result[key] = { used, reset: reset ?? null };
  }
  return result;
}

export function planMonitor(resolve, changed) {
  let data = {}, generation = 0, pending = false, next = 0;
  return {
    clear() { generation++; data = {}; pending = false; next = 0; },
    snapshot() { return data; },
    async refresh() {
      if (pending || Date.now() < next) return;
      const id = generation;
      pending = true;
      const fresh = await readPlan(resolve).catch(() => ({}));
      if (id !== generation) return;
      pending = false;
      data = fresh;
      next = Date.now() + (fresh.five || fresh.week ? 60000 : 180000);
      changed();
    }
  };
}
