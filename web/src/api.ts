// Talking to the autopilot's local server. If the dashboard was opened with ?token=..., the
// token is sent with every request.

const token = new URLSearchParams(location.search).get('token') ?? '';

export function withToken(url: string): string {
  return token ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}` : url;
}

const headers: Record<string, string> = { 'content-type': 'application/json', ...(token ? { 'x-dashboard-token': token } : {}) };

export interface ActionResult {
  ok: boolean;
  message: string;
  door?: { code: string; version: number };
}

/** Runs a manual action (assign a room, send a cleaner, reply...). Never throws. */
export async function postAction(body: Record<string, unknown>): Promise<ActionResult> {
  try {
    const res = await fetch(withToken('/api/action'), { method: 'POST', headers, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => null)) as Partial<ActionResult> | null;
    if (data && typeof data.message === 'string') return { ok: res.ok && data.ok !== false, message: data.message, door: data.door };
    return { ok: false, message: `The autopilot answered with HTTP ${res.status}` };
  } catch {
    return { ok: false, message: 'Could not reach the autopilot. Is npm start still running?' };
  }
}

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(withToken(url), { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(withToken(url), { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

export function streamUrl(): string {
  return withToken('/api/stream');
}
