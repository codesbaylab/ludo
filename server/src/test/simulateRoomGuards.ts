// Production guards: client-sent timer overrides are ignored, pool sizes are limited, and names lose markup.
process.env.NODE_ENV = 'production';
delete process.env.ALLOW_TEST_ROOM_OPTIONS;
import http from 'http';
import express from 'express';
import { Server, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { Client } from 'colyseus.js';
import { LudoRoom } from '../rooms/LudoRoom';
import { RummyRoom } from '../rooms/RummyRoom';

const assert = (c: unknown, m: string) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok  ' + m); };

async function main() {
  const httpServer = http.createServer(express());
  const gameServer = new Server({ transport: new WebSocketTransport({ server: httpServer }) });
  gameServer.define('ludo', LudoRoom);
  gameServer.define('rummy', RummyRoom);
  const port = 27674;
  await new Promise<void>((r) => httpServer.listen(port, r));
  const client = new Client(`ws://localhost:${port}`);

  const l = await client.create('ludo', { name: '<img src=x onerror=alert(1)>', playerCount: 2, rollTimeoutMs: 1, selectTimeoutMs: 1, reconnectGraceSeconds: 0, turnPassDelayMs: 0 });
  await new Promise((r) => setTimeout(r, 150));
  const lr: any = matchMaker.getRoomById(l.roomId);
  assert(lr.rollTimeoutMs === 15000 && lr.selectTimeoutMs === 15000, 'ludo: client turn timers ignored');
  assert(lr.reconnectGraceSeconds === 180 && lr.turnPassDelayMs === 1200, 'ludo: client reconnect grace ignored');
  const name = (l.state as any).players[0].name;
  assert(!/[<>"']/.test(name), `ludo: name stripped of markup ("${name}")`);
  await l.leave();

  const r = await client.create('rummy', { name: 'a"b', mode: 'pool', free: true, playerCount: 2, poolLimit: 1, drawTimeoutMs: 1, discardTimeoutMs: 1, reconnectGraceSeconds: 0 });
  await new Promise((res) => setTimeout(res, 150));
  const rr: any = matchMaker.getRoomById(r.roomId);
  assert(rr.drawTimeoutMs === 20000 && rr.discardTimeoutMs === 20000 && rr.reconnectGraceSeconds === 120, 'rummy: client timers ignored');
  assert((r.state as any).poolLimit === 101, 'rummy: odd pool limit falls back to 101');
  assert((r.state as any).players[0].name === 'ab', 'rummy: name stripped of quotes');
  console.log('PASS room guards');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
