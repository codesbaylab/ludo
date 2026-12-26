// Audit 2 regressions, against a fake database:
//  - one seat per account (finding 7)        - no joins into a started table (found in audit 3)
//  - client-sent userId is ignored (finding 6) - verified players are named from their profile
//  - a pre-game seat whose reconnect failed can be taken back by the same account
import http from 'http';
import express from 'express';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { Client } from 'colyseus.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const inserts: { table: string; row: any }[] = [];
const wallets: Record<string, { balance: number; held: number }> = {};
const fake: any = {
  auth: { getUser: async (t: string) => (t.startsWith('tok-') ? { data: { user: { id: t.slice(4) } }, error: null } : { data: {}, error: { message: 'bad' } }) },
  from: (table: string) => {
    let id = '';
    const b: any = {
      select: () => b, in: () => b, update: () => b, gte: () => b, not: () => b, limit: () => b, then: (res: any) => res({ data: [], error: null }),
      eq: (_c: string, v: string) => { id = v; return b; },
      single: async () => table === 'profiles' ? { data: { is_pro: true, is_banned: false, display_name: 'Profile-' + id } } : table === 'app_settings' ? { data: { platform_fee_pct: 10, flags: {} } } : { data: { id: 'm1' } },
      insert: (row: any) => { inserts.push({ table, row }); const i: any = { select: () => i, single: async () => ({ data: { id: 'm1' }, error: null }), then: (res: any) => res({ error: null }) }; return i; },
    };
    return b;
  },
  rpc: async (name: string, p: any) => {
    const w = (wallets[p.p_user_id] ??= { balance: 100, held: 0 });
    if (name === 'hold_funds') { if (w.balance - w.held < p.p_amount) return { error: { message: 'insufficient available balance' } }; w.held += p.p_amount; }
    if (name === 'release_funds') w.held = Math.max(0, w.held - p.p_amount);
    return { data: null, error: null };
  },
};
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Module = require('module');
const orig = Module._load;
Module._load = function (req: string, ...rest: any[]) { return req === '@supabase/supabase-js' ? { createClient: () => fake } : orig.call(this, req, ...rest); };
process.env.SUPABASE_URL = 'http://fake'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';

const assert = (c: unknown, m: string) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok  ' + m); };
async function expectReject(p: Promise<unknown>, code: number | number[], m: string) {
  const codes = Array.isArray(code) ? code : [code];
  try { await p; } catch (e: any) { assert(codes.includes(e?.code), `${m} (code ${e?.code})`); return; }
  throw new Error('FAIL: ' + m + ' (join was accepted)');
}

async function main() {
  const { LudoRoom } = await import('../rooms/LudoRoom');
  const { RummyRoom } = await import('../rooms/RummyRoom');
  const httpServer = http.createServer(express());
  const gs = new Server({ transport: new WebSocketTransport({ server: httpServer }) });
  gs.define('ludo', LudoRoom); gs.define('rummy', RummyRoom);
  await new Promise<void>((r) => httpServer.listen(27695, r));
  const c = new Client('ws://localhost:27695');

  // 1. one seat per account
  const a = await c.create('ludo', { private: true, playerCount: 4, stake: 5, accessToken: 'tok-alice', name: '<b>fake</b>' });
  await expectReject(c.joinById(a.roomId, { accessToken: 'tok-alice' }), 4409, 'same account cannot take a second seat');
  await sleep(100);
  assert((a.state as any).players[0].name === 'Profile-alice', 'seat name comes from the profile, not the client');
  assert(wallets.alice.held === 5, 'the refused second join reserved nothing extra');

  // 2. no joins once the table has started; a leaver can't be replaced
  const b = await c.joinById(a.roomId, { accessToken: 'tok-bob' });
  const d = await c.joinById(a.roomId, { accessToken: 'tok-dan' });
  const e = await c.joinById(a.roomId, { accessToken: 'tok-eve' });
  await sleep(150);
  assert((a.state as any).started === true, '4-player cash table started');
  await e.leave(true);
  await sleep(100);
  await expectReject(c.joinById(a.roomId, { accessToken: 'tok-frank' }), [4410, 4212], 'a newcomer cannot take a departed player\'s seat mid-game');
  assert(!wallets.frank || wallets.frank.held === 0, 'refused newcomer has nothing held');
  await Promise.all([a.leave(true), b.leave(true), d.leave(true)]);

  // 3. a client-sent userId is ignored on free tables (no token = anonymous, nothing recorded)
  inserts.length = 0;
  const f1 = await c.create('ludo', { private: true, playerCount: 2, userId: 'victim-1', name: 'x' });
  const f2 = await c.joinById(f1.roomId, { userId: 'victim-2', name: 'y' });
  await sleep(100);
  await f2.leave(true); // forfeit: game over
  await sleep(300);
  assert(!inserts.some((i) => JSON.stringify(i.row).includes('victim')), 'no match history written for a claimed (unverified) user id');
  await f1.leave(true);

  // 4. pre-game: the same account can take its seat back after its reconnect failed
  const r1 = await c.create('rummy', { private: true, mode: 'points', playerCount: 2, pointValue: 1, accessToken: 'tok-gina', preStartGraceSeconds: 30 });
  await sleep(100);
  (r1.connection as any).transport.ws.close(); // drop without leaving: seat held for a reconnect
  await sleep(300);
  const r2 = await c.joinById(r1.roomId, { accessToken: 'tok-gina' });
  await sleep(200);
  const seats = (r2.state as any).players.filter((p: any) => p.connected).length;
  assert(seats === 1, 'the old held seat was handed over, not duplicated');
  assert(wallets.gina.held === 80, 'exactly one hold for the account (80 x $1)');
  await r2.leave(true);
  await sleep(200);
  assert(wallets.gina.held === 0, 'hold released when the seat is left before the game');

  // 5. two joins with the same account at the same instant: only one gets a seat
  const h = await c.create('ludo', { private: true, playerCount: 4, stake: 1, accessToken: 'tok-host' });
  const results = await Promise.allSettled([c.joinById(h.roomId, { accessToken: 'tok-ivan' }), c.joinById(h.roomId, { accessToken: 'tok-ivan' })]);
  await sleep(200);
  assert(results.filter((r) => r.status === 'fulfilled').length === 1, 'simultaneous joins with one account: exactly one seat');
  assert(wallets.ivan.held === 1, 'and exactly one hold');

  // 6. a started (locked) table still lets a dropped player reconnect
  const p1 = await c.create('ludo', { private: true, playerCount: 2, stake: 1, accessToken: 'tok-jo', reconnectGraceSeconds: 20 });
  const p2 = await c.joinById(p1.roomId, { accessToken: 'tok-kim' });
  await sleep(200);
  assert((p1.state as any).started, '2-player table started');
  const token = p2.reconnectionToken;
  (p2.connection as any).transport.ws.close();
  await sleep(300);
  const back = await c.reconnect(token);
  await sleep(200);
  assert((back.state as any).players.every((x: any) => x.connected), 'dropped player reconnected into the locked table');

  console.log('PASS join guards');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
