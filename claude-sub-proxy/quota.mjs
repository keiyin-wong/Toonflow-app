import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const percent = value => Math.max(0, Math.min(100, value));
const resetTime = ms => Number.isFinite(ms) && ms > 0 && ms <= 8.64e15 ? new Date(ms).toISOString() : null;

export function parseCodexQuota(data) {
  const rows = [];
  function add(name, limit) {
    for (const key of ['primary_window', 'secondary_window']) {
      const w = limit?.[key];
      if (!Number.isFinite(w?.used_percent)) continue;
      const seconds = w.limit_window_seconds;
      const window = !Number.isFinite(seconds) || seconds <= 0 ? '' : seconds % 86400 === 0 ? `${seconds / 86400}d`
        : seconds % 3600 === 0 ? `${seconds / 3600}h` : `${Math.round(seconds / 60)}min`;
      const at = Number.isFinite(w.reset_at) ? w.reset_at * 1000
        : Number.isFinite(w.reset_after_seconds) ? Date.now() + w.reset_after_seconds * 1000 : null;
      rows.push({ name, window, remaining: percent(100 - w.used_percent), reset: resetTime(at) });
    }
  }
  add('Codex', data?.rate_limit);
  add('Code review', data?.code_review_rate_limit);
  if (Array.isArray(data?.additional_rate_limits)) {
    for (const extra of data.additional_rate_limits) {
      const label = extra?.limit_name ?? extra?.metered_feature;
      add(typeof label === 'string' ? label : 'Other', extra?.rate_limit);
    }
  }
  return rows;
}

let passive;
export function rememberCodexQuota(headers, account) {
  if (!account) return;
  function window(which) {
    const get = key => Number(headers.get(`x-codex-${which}-${key}`)?.trim() || NaN);
    return { used_percent: get('used-percent'), limit_window_seconds: get('window-minutes') * 60,
      reset_at: get('reset-at'), reset_after_seconds: get('reset-after-seconds') };
  }
  const rows = parseCodexQuota({ rate_limit: { primary_window: window('primary'), secondary_window: window('secondary') } });
  if (rows.length) passive = { account, rows, at: Date.now() };
}

export function parseAgyQuota(stdout) {
  let parsed;
  try { parsed = JSON.parse(stdout); } catch {
    const line = stdout.split(/\r?\n/).reverse().find(item => item.trim().startsWith('{'));
    try { parsed = JSON.parse(line); } catch { return []; }
  }
  const groups = parsed?.command?.data?.groups;
  if (parsed?.status !== 'SUCCESS' || !Array.isArray(groups)) return [];
  const rows = [];
  for (const group of groups) {
    if (typeof group?.name !== 'string' || !Array.isArray(group.buckets)) continue;
    for (const b of group.buckets) {
      if (b?.disabled || !Number.isFinite(b?.remaining_fraction)) continue;
      const name = typeof b.name === 'string' && b.name !== group.name ? `${group.name} · ${b.name}` : group.name;
      rows.push({ name, window: typeof b.window === 'string' ? b.window : '', remaining: percent(b.remaining_fraction * 100),
        reset: typeof b.reset_time === 'string' ? resetTime(Date.parse(b.reset_time)) : null });
    }
  }
  return rows;
}

async function readCodex(codexFetch, account) {
  if (account && passive?.account === account && Date.now() - passive.at < 60_000
    && passive.rows.every(row => !row.reset || Date.parse(row.reset) > Date.now())) return passive.rows;
  const response = await codexFetch('https://chatgpt.com/backend-api/wham/usage', {
    headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000), redirect: 'error',
  });
  return parseCodexQuota(await response.json());
}

async function readAgy(agyPath) {
  const bin = agyPath();
  if (!bin) return [];
  const { stdout } = await run(bin, ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s'],
    { timeout: 25_000, windowsHide: true });
  return parseAgyQuota(stdout);
}

// Never forward upstream errors, account identifiers, or CLI diagnostics to the browser.
export async function readQuota({ codexFetch, agyPath, account }) {
  const [codex, agy] = await Promise.all([readCodex(codexFetch, account).catch(() => []), readAgy(agyPath).catch(() => [])]);
  return { codex, agy };
}
