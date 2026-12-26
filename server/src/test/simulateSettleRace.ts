// Regression test for audit 2 finding 1 (fake database that mirrors the live SQL): a loser who forfeits, empties the
// room and tries to move the stake out at once must still lose it, and no money may be created.
import http from 'http';
import express from 'express';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { Client } from 'colyseus.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wallets: Record<string, { balance: number; held: number }> = { winner: { balance: 10, held: 0 }, loser: { balance: 10, held: 0 } };
const log: string[] = [];
const total = () => Object.values(wallets).reduce((s, w) => s + w.balance, 0);

// Mirrors the live SQL functions hold_funds / release_funds / settle_wallet (including the clamp at 0).
const fake: any = {
  auth: { getUser: async (t: string) => ({ data: { user: { id: t } }, error: null }) },
  from: (table: string) => {
    const b: any = {
      select: () => b, eq: () => b, in: () => b, gte: () => b, not: () => b, limit: () => b, then: (res: any) => res({ data: [], error: null }),
      single: async () => table === 'profiles' ? { data: { is_pro: true, is_banned: false } } : table === 'app_settings' ? { data: { platform_fee_pct: 10, flags: {} } } : { data: { id: 'match-1' } },
      insert: () => { const i: any = { select: () => i, single: async () => { await sleep(250); return { data: { id: 'match-1' }, error: null }; }, then: (res: any) => sleep(250).then(() => res({ error: null })) }; return i; },
    };
    return b;
  },
  rpc: async (name: string, p: any) => {
    const w = wallets[p.p_user_id];
    if (name === 'hold_funds') { if (w.balance - w.held < p.p_amount) return { error: { message: 'insufficient available balance' } }; w.held += p.p_amount; }
    if (name === 'release_funds') { w.held = Math.max(w.held - p.p_amount, 0); log.push(`release ${p.p_user_id} ${p.p_amount}`); }
    if (name === 'settle_match') {
      // Mirrors public.settle_match: every check before any change, then all rows at once.
      await sleep(80);
      const rows = p.p_rows as { user_id: string; delta: number; release: number }[];
      if (rows.reduce((s, r) => s + r.delta, 0) > 0.000001) return { error: { message: 'deltas add up to more than zero' } };
      for (const r of rows) {
        const x = wallets[r.user_id];
        if (r.delta < -r.release) return { error: { message: 'loss exceeds hold' } };
        if (x.held < r.release || x.balance + r.delta < 0) return { error: { message: 'hold missing or balance short' } };
      }
      for (const r of rows) { const x = wallets[r.user_id]; x.balance += r.delta; x.held -= r.release; log.push(`settle ${r.user_id} delta ${r.delta}`); }
    }
    return { data: null, error: null };
  },
};
// Route the server's createClient() to the fake database.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Module = require('module');
const origLoad = Module._load;
Module._load = function (req: string, ...rest: any[]) { if (req === '@supabase/supabase-js') return { createClient: () => fake }; return origLoad.call(this, req, ...rest); };
process.env.SUPABASE_URL = 'http://fake'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';

async function main() {
  const { LudoRoom } = await import('../rooms/LudoRoom');
  const httpServer = http.createServer(express());
  const gameServer = new Server({ transport: new WebSocketTransport({ server: httpServer }) });
  gameServer.define('ludo', LudoRoom);
  await new Promise<void>((r) => httpServer.listen(27690, r));
  const c = new Client('ws://localhost:27690');
  const before = total();
  const w = await c.create('ludo', { name: 'W', private: true, playerCount: 2, stake: 10, accessToken: 'winner' });
  const l = await c.joinById(w.roomId, { name: 'L', accessToken: 'loser' });
  await sleep(300);
  console.log('held after join:', JSON.stringify(wallets));
  await l.leave(true);            // loser forfeits: winner declared, settlement starts (awaits the match insert)
  await sleep(20);
  await w.leave(true);            // winner leaves too: room is empty and disposes, releasing every unsettled hold
  await sleep(60);
  const lw = wallets.loser;       // loser tries to move out whatever is available right away
  const out = Math.max(lw.balance - lw.held, 0); lw.balance -= out; log.push(`loser moves out ${out}`);
  await sleep(1500);
  console.log(log.join('\n'));
  const after = total() + out;
  console.log('wallets:', JSON.stringify(wallets), '| moved out:', out);
  if (Math.abs(after - (before - 2)) > 0.001) throw new Error(`money changed: before ${before}, after ${after} (expected ${before - 2}: only the $2 fee leaves)`);
  if (wallets.winner.balance !== 18 || out !== 0) throw new Error('winner should hold $18 and the loser should have nothing to move out');
  if (wallets.winner.held !== 0 || wallets.loser.held !== 0) throw new Error('holds not cleared');
  console.log('PASS settlement race closed (loser lost the stake, winner paid, only the fee left the table)');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
