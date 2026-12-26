import { ServerError } from '@colyseus/core';
import { getSupabase } from './supabase';

// Full review Dec 26, item 7: one person could seat two of their own accounts at the same cash table and play them
// together against the others. Every cash join now brings the device ids this account has used (the per-install id
// the app logs at login / app open in player_events, plus the id the joining app sends), and a join is refused
// when any of them is already used by a DIFFERENT account at the same table. Same-account seats are handled by the
// existing one-seat-per-account rule. Free tables are not checked.
// This stops the easy case (two accounts in one phone or browser). Someone who clears the app's storage or uses a
// second phone is not caught here; the admin multi_account / shared_ip risk rules still flag them afterwards.

const DEVICE_RE = /^[A-Za-z0-9._-]{8,80}$/;
const LOOKBACK_DAYS = 90;

export function cleanDeviceId(v: unknown): string | null {
  return typeof v === 'string' && DEVICE_RE.test(v) ? v : null;
}

/** Device ids this account has logged recently (empty without a service-role key, e.g. local tests). */
export async function knownDevices(userId: string): Promise<Set<string>> {
  const out = new Set<string>();
  const supabase = getSupabase();
  if (!supabase) return out;
  const since = new Date(Date.now() - LOOKBACK_DAYS * 86400_000).toISOString();
  let data: unknown[] | null = null;
  try {
    const res = await supabase
      .from('player_events').select('device_id').eq('user_id', userId).gte('created_at', since)
      .not('device_id', 'is', null).limit(500);
    if (res.error) { console.error('[devices] lookup failed:', res.error); return out; }
    data = res.data;
  } catch (e) {
    // A failed lookup must not block a join; the device id the app sends is still checked.
    console.error('[devices] lookup failed:', e); return out;
  }
  for (const r of data ?? []) { const d = cleanDeviceId((r as { device_id: unknown }).device_id); if (d) out.add(d); }
  return out;
}

export class DeviceGuard {
  private seated = new Map<string, { userId: string; devices: Set<string> }>(); // by sessionId
  private joining = new Map<string, Set<string>>(); // by userId, while their join is running

  /** Throws ServerError(4411) when another account at this table shares a device with this one. */
  async check(userId: string, sentDeviceId: unknown, lookup: (u: string) => Promise<Set<string>> = knownDevices): Promise<void> {
    const devices = await lookup(userId);
    const sent = cleanDeviceId(sentDeviceId);
    if (sent) devices.add(sent);
    // Everything below is synchronous, so of two joins racing from one device the second always sees the first.
    const others: Set<string>[] = [];
    for (const s of this.seated.values()) if (s.userId !== userId) others.push(s.devices);
    for (const [u, d] of this.joining) if (u !== userId) others.push(d);
    for (const d of devices) {
      if (others.some((o) => o.has(d))) throw new ServerError(4411, 'same_device');
    }
    this.joining.set(userId, devices);
  }

  /** The join got a seat: keep its devices for later joins. */
  seat(sessionId: string, userId: string): void {
    const devices = this.joining.get(userId);
    if (devices) this.seated.set(sessionId, { userId, devices });
  }

  /** The join finished (seated or not). */
  done(userId: string): void { this.joining.delete(userId); }

  /** The seat is empty again before the game started. */
  free(sessionId: string): void { this.seated.delete(sessionId); }
}
