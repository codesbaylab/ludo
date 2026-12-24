// Shared guards for client-supplied room options.

// Timing overrides (turn timers, reconnect grace, bot delays) exist only so the simulation tests don't have to wait
// out real timers. On the live server (Dockerfile sets NODE_ENV=production) they are ignored: otherwise whoever
// creates a cash table could set a 0 s reconnect grace or a 300 ms move timer, and strangers matchmade into that
// table would inherit it.
export function allowTestOverrides(): boolean {
  return process.env.NODE_ENV !== 'production' || process.env.ALLOW_TEST_ROOM_OPTIONS === '1';
}

export function testOverride<T>(value: T | undefined, fallback: T): T {
  return allowTestOverrides() && value !== undefined ? value : fallback;
}

// Player names come straight from the client and are shown to every opponent. Strip markup characters and
// control characters so a name can never carry HTML/script, whatever a page does with it.
export function sanitizeName(raw: unknown, fallback: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[<>&"'`\\]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  return cleaned || fallback;
}

// ---- Simple per-IP rate limit (audit 2, finding 9) -------------------------------------------------------------
// Every join costs a token check, a profile read and a hold call on the database, so a script must not be able to
// hammer it. In-memory is enough for one server process. Behind Render's proxy the caller's IP is the LAST entry of
// X-Forwarded-For (earlier entries can be typed by the client).
const buckets = new Map<string, { count: number; resetAt: number }>();

export function clientIp(req: { headers?: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } } | undefined): string {
  const xff = req?.headers?.['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[xff.length - 1] : xff;
  const last = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean).pop() : undefined;
  return last || req?.socket?.remoteAddress || 'unknown';
}

/** true while `key` has made fewer than `limit` calls in the current `windowMs` window. */
export function rateLimitOk(key: string, limit: number, windowMs = 60_000): boolean {
  if (!allowTestOverrides() || process.env.RATE_LIMIT_IN_TESTS === '1') {
    const now = Date.now();
    const b = buckets.get(key);
    if (!b || b.resetAt <= now) { buckets.set(key, { count: 1, resetAt: now + windowMs }); return true; }
    b.count++;
    if (buckets.size > 50_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    return b.count <= limit;
  }
  return true; // simulation tests open many rooms from one IP
}
