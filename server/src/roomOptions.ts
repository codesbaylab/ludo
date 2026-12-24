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
