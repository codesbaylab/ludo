// Full review Dec 26, item 7: two accounts from one device can't sit at the same cash table.
// Against a fake database: devices come from player_events (what the app logged at login) and from the join itself.
import http from 'http';
import express from 'express';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { Client } from 'colyseus.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wallets: Record<string, { balance: number; held: number }> = {};
// Logged devices: bob and bobAlt used the same phone; carol and dave share nothing.
const events: { user_id: string; device_id: string }[] = [
  { user_id: 'bob', device_id: 'phone-bob-0001' },
  { user_id: 'bobalt', device_id: 'phone-bob-0001' },
  { user_id: 'carol', device_id: 'phone-carol-01' },
  { user_id: 'dave', device_id: 'phone-dave-001' },
];
const fake: any = {
  auth: { getUser: async (t: string) => (t.startsWith('tok-') ? { data: { user: { id: t.slice(4) } }, error: null } : { data: {}, error: { message: 'bad' } }) },
  from: (table: string) => {
    let id = '';
    const b: any = {
      select: () => b, in: () => b, update: () => b, gte: () => b, not: () => b, limit: () => b,
      eq: (_c: string, v: string) => { id = v; return b; },
      single: async () => table === 'profiles' ? { data: { is_pro: true, is_banned: false, display_name: 'P-' + id } } : table === 'app_settings' ? { data: { platform_fee_pct: 10, flags: {} } } : { data: { id: 'm1' } },
      insert: () => { const i: any = { select: () => i, single: async () => ({ data: { id: 'm1' }, error: null }), then: (res: any) => res({ error: null }) }; return i; },
      then: (res: any) => res(table === 'player_events' ? { data: events.filter((e) => e.user_id === id).map((e) => ({ device_id: e.device_id })), error: null } : { data: [], error: null }),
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
async function expectReject(p: Promise<unknown>, code: number, m: string) {
  try { await p; } catch (e: any) { assert(e?.code === code, `${m} (code ${e?.code})`); return; }
  throw new Error('FAIL: ' + m + ' (join was accepted)');
}

async function main() {
  const { LudoRoom } = await import('../rooms/LudoRoom');
  const { RummyRoom } = await import('../rooms/RummyRoom');
  const httpServer = http.createServer(express());
  const gs = new Server({ transport: new WebSocketTransport({ server: httpServer }) });
  gs.define('ludo', LudoRoom); gs.define('rummy', RummyRoom);
  await new Promise<void>((r) => httpServer.listen(27697, r));
  const c = new Client('ws://localhost:27697');

  // Ludo cash table
  const bob = await c.create('ludo', { private: true, playerCount: 4, stake: 5, accessToken: 'tok-bob', deviceId: 'phone-bob-0001' });
  await expectReject(c.joinById(bob.roomId, { accessToken: 'tok-bobalt' }), 4411, 'second account that logged in on the same phone is refused');
  await expectReject(c.joinById(bob.roomId, { accessToken: 'tok-eve', deviceId: 'phone-bob-0001' }), 4411, 'new account joining from the same phone (sent device id) is refused');
  await sleep(50);
  assert(!wallets.bobalt?.held && !wallets.eve?.held, 'refused joins reserved no money');
  const carol = await c.joinById(bob.roomId, { accessToken: 'tok-carol', deviceId: 'phone-carol-01' });
  assert(!!carol, 'a player on a different phone joins normally');
  assert(wallets.carol.held === 5, 'and has their stake reserved');

  // Same device, two different accounts racing at the same moment: exactly one gets in.
  const race = await c.create('ludo', { private: true, playerCount: 4, stake: 5, accessToken: 'tok-dave', deviceId: 'phone-dave-001' });
  const results = await Promise.allSettled([
    c.joinById(race.roomId, { accessToken: 'tok-x1', deviceId: 'shared-tab-777' }),
    c.joinById(race.roomId, { accessToken: 'tok-x2', deviceId: 'shared-tab-777' }),
  ]);
  const okCount = results.filter((r) => r.status === 'fulfilled').length;
  const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
  assert(okCount === 1 && refused?.reason?.code === 4411, 'two accounts racing from one device: one seated, one refused');

  // A seat that empties before the game starts frees its device.
  await carol.leave(true);
  await sleep(150);
  const carol2 = await c.joinById(bob.roomId, { accessToken: 'tok-carolnew', deviceId: 'phone-carol-01' });
  assert(!!carol2, 'after a player leaves before the start, another account on that phone may join');

  // Free tables are not checked.
  const free = await c.create('ludo', { private: true, playerCount: 4, stake: 0, accessToken: 'tok-bob', deviceId: 'phone-bob-0001' });
  const freeAlt = await c.joinById(free.roomId, { accessToken: 'tok-bobalt', deviceId: 'phone-bob-0001' });
  assert(!!freeAlt, 'free Ludo table: same phone is allowed');

  // Rummy cash table
  const r1 = await c.create('rummy', { private: true, mode: 'points', playerCount: 4, pointValue: 0.05, free: false, accessToken: 'tok-bob', deviceId: 'phone-bob-0001' });
  await expectReject(c.joinById(r1.roomId, { accessToken: 'tok-bobalt' }), 4411, 'Rummy cash: second account from the same phone is refused');
  const rf = await c.create('rummy', { private: true, mode: 'points', playerCount: 4, pointValue: 1, free: true, accessToken: 'tok-bob', deviceId: 'phone-bob-0001' });
  const rfAlt = await c.joinById(rf.roomId, { accessToken: 'tok-bobalt', deviceId: 'phone-bob-0001' });
  assert(!!rfAlt, 'free Rummy table: same phone is allowed');

  console.log('\nAll device-guard checks passed.');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
