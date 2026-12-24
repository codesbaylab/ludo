import { createClient, SupabaseClient } from '@supabase/supabase-js';

// The game server is the only thing allowed to write match results/wallet
// changes (RLS on `matches`/`match_players`/`wallets` only allows client
// reads — see the migration applied to the `ludo-backend` Supabase project).
// That means this must use the service role key, never the publishable/anon
// key, and that key must only ever live in server-side env vars.
let client: SupabaseClient | null = null;
let warned = false;

export function getSupabase(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    if (!warned) {
      console.warn(
        '[supabase] SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — match results will not be persisted.'
      );
      warned = true;
    }
    return null;
  }
  if (!client) {
    client = createClient(url, serviceKey, { auth: { persistSession: false } });
  }
  return client;
}

export type JoinCheck =
  | { ok: true; userId?: string; displayName?: string }
  | { ok: false; reason: 'banned' | 'pro_required' | 'auth_required' };

/**
 * Shared join gate for every room. `requirePro` is true for anything that moves real money (Ludo tables with a
 * stake, every Rummy cash table).
 *
 * Identity comes ONLY from a verified Supabase access token. A client-sent `userId` is ignored everywhere (it used
 * to label free-table seats, which let anyone write match history in another player's name). Without a token the
 * player is anonymous: they can play free tables, and nothing is recorded for them. For a verified player the seat
 * name comes from their profile, not from the client. With no service-role key configured (local dev/tests) nothing
 * can be checked, so the client's userId is used as a test label only.
 */
export async function authorizeJoin(
  options: { userId?: string; accessToken?: string },
  requirePro: boolean
): Promise<JoinCheck> {
  const supabase = getSupabase();
  if (!supabase) return { ok: true, userId: typeof options.userId === 'string' ? options.userId : undefined };

  if (typeof options.accessToken !== 'string' || !options.accessToken) {
    return requirePro ? { ok: false, reason: 'auth_required' } : { ok: true };
  }
  const { data, error } = await supabase.auth.getUser(options.accessToken);
  if (error || !data.user) return { ok: false, reason: 'auth_required' };
  const userId = data.user.id;

  const { data: profile } = await supabase.from('profiles').select('is_banned, is_pro, display_name').eq('id', userId).single();
  if (!profile || profile.is_banned) return { ok: false, reason: 'banned' };
  if (requirePro && !profile.is_pro) return { ok: false, reason: 'pro_required' };
  return { ok: true, userId, displayName: profile.display_name ?? undefined };
}

// ---- Stake holds ---------------------------------------------------------
// A real-money seat RESERVES its worst-case loss when the player joins
// (wallets.held), instead of being debited only at the very end. Available
// funds (balance - held) are all a player can transfer / withdraw / spend on Pro
// meanwhile, so nobody can walk away from a stake they're sitting on. The hold
// is released at settlement (settle_wallet applies the result and releases it
// in one statement), when a seat empties before the game starts, or when the
// room is disposed without settling (anything left over is refunded by simply
// releasing it — balance was never touched).

export interface Hold { userId: string; amount: number }

/** Reserve `amount`; false if the player doesn't have it available. */
export async function holdFunds(userId: string, amount: number): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return true; // nothing can be checked without a service key (local dev/tests)
  const { error } = await supabase.rpc('hold_funds', { p_user_id: userId, p_amount: amount });
  if (error) {
    if (/insufficient available balance/i.test(error.message)) return false;
    throw new Error(`hold_funds failed: ${error.message}`);
  }
  return true;
}

export async function releaseFunds(userId: string, amount: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  const { error } = await supabase.rpc('release_funds', { p_user_id: userId, p_amount: amount });
  if (error) console.error(`[holds] failed to release ${amount} for ${userId}:`, error);
}

export interface SeatSettlement { userId: string; delta: number; release: number }

/**
 * Settle every seat of one match in ONE database transaction (settle_match): all wallets are locked together,
 * each loss must be covered by that seat's hold, the deltas may not add up to more than zero (no money created),
 * and the same match can never be settled twice. Returns false (and changes nothing) if any check fails.
 */
export async function settleMatch(rows: SeatSettlement[], refType: string, refId: string): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return true;
  const { error } = await supabase.rpc('settle_match', {
    p_rows: rows.map((r) => ({ user_id: r.userId, delta: r.delta, release: r.release })),
    p_kind: 'match_result',
    p_ref_type: refType,
    p_ref_id: refId,
  });
  if (error) { console.error(`[settle] match ${refType}:${refId} NOT settled:`, error); return false; }
  return true;
}

/** Rooms only live in this process's memory, so after a restart every hold is stale. */
export async function releaseAllHolds(): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  const { error } = await supabase.rpc('release_all_holds');
  if (error) console.error('[holds] failed to release stale holds at boot:', error);
}

// ---- Admin-controlled platform settings ----------------------------------
// Fee % and the on/off switches live in app_settings (edited from the admin page). Read with a
// short cache so a busy server doesn't query on every join; a change takes effect within ~15 s.
export interface PlatformSettings { feeRate: number; maintenance: boolean; cashTables: boolean }
let settingsCache: { at: number; value: PlatformSettings } | null = null;

export async function getPlatformSettings(): Promise<PlatformSettings> {
  const fallback: PlatformSettings = { feeRate: 0.1, maintenance: false, cashTables: true };
  if (settingsCache && Date.now() - settingsCache.at < 15000) return settingsCache.value;
  const supabase = getSupabase();
  if (!supabase) return fallback;
  const { data, error } = await supabase.from('app_settings').select('platform_fee_pct, flags').eq('id', true).single();
  if (error || !data) return settingsCache?.value ?? fallback;
  const flags = (data.flags ?? {}) as Record<string, boolean>;
  const value: PlatformSettings = {
    feeRate: Math.max(0, Math.min(0.5, Number(data.platform_fee_pct ?? 10) / 100)),
    maintenance: flags.maintenance === true,
    cashTables: flags.cash_tables !== false,
  };
  settingsCache = { at: Date.now(), value };
  return value;
}

/** Per-face roll counts for the admin fairness check (flushed once per match). */
export async function recordDiceCounts(counts: Record<number, number>): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0) return;
  const { error } = await supabase.rpc('record_dice_counts', { p_counts: counts });
  if (error) console.error('[dice] failed to record roll counts:', error);
}

/** Ordered rolls per player for one match (admin audit + the dice 6-rate risk rule). */
export async function recordMatchRolls(roomId: string, rows: { user_id: string; seat: number; rolls: number[] }[]): Promise<void> {
  const supabase = getSupabase();
  if (!supabase || rows.length === 0) return;
  const { error } = await supabase.rpc('record_match_rolls', { p_room: roomId, p_rows: rows });
  if (error) console.error('[dice] failed to record match rolls:', error);
}
