import http from 'http';
import express from 'express';
import cors from 'cors';
import { Server, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { LudoRoom } from './rooms/LudoRoom';
import { RummyRoom } from './rooms/RummyRoom';
import { getSupabase, releaseAllHolds } from './supabase';
import { getOrCreateDepositAddress } from './crypto/depositAddress';
import { cryptoDepositsEnabled, seedAvailable } from './crypto/bsc';
import { clientIp, rateLimitOk } from './roomOptions';
import { getWatcherStatus } from './crypto/depositWatcher';
import { startDepositWatcher } from './crypto/depositWatcher';

// Node 22 exits on an unhandled promise rejection; one stray rejection must not end every table on the server.
process.on('unhandledRejection', (reason) => console.error('[server] unhandled rejection (ignored):', reason));

const app = express();
// Only the crypto routes below need CORS — the game itself is pure WebSocket (Colyseus), not HTTP.
// Access control is the bearer token, not the calling origin, but a public launch should still
// only answer browsers from our own site: set ALLOWED_ORIGINS (comma-separated, e.g.
// "https://tablekings.in,https://www.tablekings.in") in production. Unset = open (local dev / pre-launch).
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean);
app.use(
  cors(
    allowedOrigins.length
      ? { origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)) }
      : undefined
  )
);
if (process.env.NODE_ENV === 'production' && !allowedOrigins.length) {
  console.warn('[cors] WARNING: ALLOWED_ORIGINS is not set, so any website can call the HTTP API. Set it to the site origin(s).');
}
app.disable('x-powered-by');
app.use('/api', (req, res, next) => {
  if (!rateLimitOk('api:' + clientIp(req), 60)) { res.status(429).json({ error: 'too many requests' }); return; }
  next();
});
app.get('/health', (_req, res) => res.json({ ok: true }));

// Verifies the caller's Supabase session from an Authorization: Bearer
// <access_token> header — the same token supabase-js already attaches to
// every request the client makes, just forwarded here manually since this
// is a plain Express route, not a Supabase Edge Function.
async function requireUser(req: express.Request, res: express.Response): Promise<string | null> {
  const supabase = getSupabase();
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!supabase || !token) {
    res.status(401).json({ error: 'not authenticated' });
    return null;
  }
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    res.status(401).json({ error: 'not authenticated' });
    return null;
  }
  return data.user.id;
}

// Mirrors public._admin_session_ok(): an admin with a verified 2-step factor (or every admin once the
// admin_mfa_required flag is on) only counts in a session that passed the 2-step check (aal2).
async function adminSessionOk(req: express.Request, userId: string): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return false;
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '') ?? '';
  let aal = 'aal1';
  try { aal = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')).aal ?? 'aal1'; } catch { /* token already verified by getUser */ }
  if (aal === 'aal2') return true;
  const { data: factors } = await supabase.auth.admin.mfa.listFactors({ userId });
  const hasVerified = (factors?.factors ?? []).some((f: any) => f.status === 'verified');
  const { data: settings } = await supabase.from('app_settings').select('flags').eq('id', true).single();
  const required = (settings?.flags as Record<string, unknown> | null)?.admin_mfa_required === true;
  return !hasVerified && !required;
}

const bootedAt = Date.now();

// Live server facts for the admin System page. Admin-only: verified with the caller's Supabase token.
app.get('/api/admin/status', async (req, res) => {
  const userId = await requireUser(req, res);
  if (!userId) return;
  const supabase = getSupabase();
  if (!supabase) { res.status(503).json({ error: 'database not configured' }); return; }
  const { data: me } = await supabase.from('profiles').select('is_admin').eq('id', userId).single();
  if (!me?.is_admin) { res.status(403).json({ error: 'admins only' }); return; }
  if (!(await adminSessionOk(req, userId))) { res.status(403).json({ error: '2-step login required' }); return; }
  try {
    const listings = await matchMaker.query({});
    let players = 0;
    let inPlay = 0;
    const rooms = listings.map((r: any) => {
      const m = r.metadata ?? {};
      const clients = Number(r.clients ?? 0);
      players += clients;
      if (r.name === 'ludo') inPlay += Number(m.stake ?? 0) * clients;
      if (r.name === 'rummy' && !m.free) inPlay += Number(m.mode === 'pool' ? m.entryFee ?? 0 : (m.pointValue ?? 0) * 80) * clients;
      return { id: r.roomId, game: r.name, clients, maxClients: r.maxClients, private: !!r.private, locked: !!r.locked, stake: m.stake ?? null, mode: m.mode ?? null, free: !!m.free, playerCount: m.playerCount ?? null };
    });
    const mem = process.memoryUsage();
    res.json({
      ok: true,
      uptime_s: Math.round((Date.now() - bootedAt) / 1000),
      started_at: new Date(bootedAt).toISOString(),
      version: (process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || '').slice(0, 7) || 'unknown',
      node: process.version,
      memory_mb: Math.round(mem.rss / 1048576),
      players, tables: rooms.length, in_play_inr: inPlay, rooms,
      watcher: { ...getWatcherStatus(), configured: cryptoDepositsEnabled() },
    });
  } catch (err) {
    res.status(500).json({ error: String((err as Error)?.message ?? err) });
  }
});

app.post('/api/crypto/deposit-address', async (req, res) => {
  if (!cryptoDepositsEnabled()) {
    res.status(503).json({ error: 'crypto deposits are not enabled on this server' });
    return;
  }
  const userId = await requireUser(req, res);
  if (!userId) return;
  try {
    const address = await getOrCreateDepositAddress(userId);
    res.json({ address, chain: 'bsc', asset: 'USDT (BSC)' });
  } catch (err) {
    console.error('[crypto] failed to get/create deposit address:', err);
    res.status(500).json({ error: 'failed to get deposit address' });
  }
});

const httpServer = http.createServer(app);
const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer }),
});

// Keeps matchmaking from mixing players who asked for different table sizes
// or stakes into the same room (joinOrCreate would otherwise fill whatever
// open 'ludo' room it finds first, regardless of these options).
gameServer.define('ludo', LudoRoom).filterBy(['playerCount', 'stake']);
// Same reasoning as 'ludo' above — a real-money Rummy table must only ever
// matchmake players who asked for the exact same mode and stake shape.
// pointValue/poolLimit/entryFee are 0 (a consistent, mode-irrelevant
// default — see RummyRoom.onCreate) for whichever mode doesn't use them, so
// two same-mode tables still match on the fields that actually matter.
gameServer.define('rummy', RummyRoom).filterBy(['mode', 'playerCount', 'pointValue', 'poolLimit', 'entryFee', 'free']);

const port = Number(process.env.PORT) || 2567;
gameServer.listen(port).then(async () => {
  // No room survives a restart, so every reserved stake is stale (see supabase.ts).
  await releaseAllHolds();
  console.log(`Ludo server listening on ws://localhost:${port}`);
});

if (process.env.NODE_ENV === 'production' && seedAvailable()) {
  // The live server only needs BSC_MASTER_XPUB. A seed here means anyone who reads this server's env can spend every deposit.
  console.warn('[crypto] WARNING: a master SEED is set on this server. Set BSC_MASTER_XPUB instead and remove the seed (see server/README.md).');
}

// No-ops with a warning if BSC_MASTER_XPUB/Supabase aren't configured —
// same pattern as getSupabase() — so local dev without crypto env vars set
// still runs the game normally.
startDepositWatcher();
