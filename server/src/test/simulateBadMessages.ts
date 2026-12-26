// A player sending malformed messages (no payload, wrong types) in every phase must not crash the server.
// Before the fix, `room.send('selectToken')` while choosing a token threw inside the handler and killed the process.
import http from 'http';
import express from 'express';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { Client } from 'colyseus.js';
import { LudoRoom } from '../rooms/LudoRoom';
import { RummyRoom } from '../rooms/RummyRoom';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const junk = [undefined, null, 0, 'x', [], { tokenIndex: 'a' }, { cardId: 5 }, { source: {} }];

async function main() {
  const httpServer = http.createServer(express());
  const gs = new Server({ transport: new WebSocketTransport({ server: httpServer }) });
  gs.define('ludo', LudoRoom); gs.define('rummy', RummyRoom);
  await new Promise<void>((r) => httpServer.listen(27697, r));
  const c = new Client('ws://localhost:27697');

  const a = await c.create('ludo', { private: true, playerCount: 2, rollTimeoutMs: 100, selectTimeoutMs: 100, turnPassDelayMs: 10 });
  const b = await c.joinById(a.roomId, {});
  const r1 = await c.create('rummy', { private: true, free: true, mode: 'points', playerCount: 2, drawTimeoutMs: 100, discardTimeoutMs: 100 });
  const r2 = await c.joinById(r1.roomId, {});
  for (let i = 0; i < 80; i++) {
    for (const room of [a, b]) for (const m of junk) { room.send('selectToken', m as any); room.send('roll', m as any); room.send('chat', m as any); }
    for (const room of [r1, r2]) for (const m of junk) { room.send('draw', m as any); room.send('discard', m as any); room.send('declare', m as any); }
    await sleep(25);
  }
  await sleep(300);
  const probe = await c.create('ludo', { private: true, playerCount: 2 });
  if (!probe.roomId) throw new Error('server stopped answering');
  console.log('PASS malformed messages ignored, server still up');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
