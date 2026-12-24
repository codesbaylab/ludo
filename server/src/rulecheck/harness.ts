// Headless room harness: builds a real LudoRoom/RummyRoom with Colyseus's network bits stubbed,
// so the room's own private methods (the real rules) can be driven directly with a manual clock.
import { LudoRoom } from '../rooms/LudoRoom';
import { RummyRoom } from '../rooms/RummyRoom';

export class FakeClock {
  now = 0; private q: { at: number; fn: () => void; on: boolean }[] = [];
  setTimeout(fn: () => void, ms: number) { const d = { at: this.now + ms, fn, on: true }; this.q.push(d); return { clear: () => { d.on = false; }, active: true }; }
  setInterval(fn: () => void, ms: number) { const self = this; let h: any; const loop = () => { fn(); h = self.setTimeout(loop, ms); }; h = this.setTimeout(loop, ms); return { clear: () => h.clear() }; }
  clear() { this.q = []; }
  start() {}
  stop() {}
  tick() {}
  /** advance fake time, firing due timers in order */
  advance(ms: number) { const end = this.now + ms; for (;;) { this.q = this.q.filter((d) => d.on); const due = this.q.filter((d) => d.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; this.now = Math.max(this.now, due.at); due.on = false; due.fn(); } this.now = end; }
  pending() { return this.q.filter((d) => d.on).length; }
}
function stub(r: any) {
  r.listing = { metadata: {} };
  r.setPrivate = () => Promise.resolve();
  r.lock = () => Promise.resolve();
  r.clock = new FakeClock();
  r.clients = [];
  return r;
}
export function makeLudo(opts: any = {}): any {
  const r: any = stub(new LudoRoom());
  r.onCreate({ turnPassDelayMs: 10, rollTimeoutMs: 100, selectTimeoutMs: 100, botDelayMs: 5, ...opts });
  r.state.players.forEach((p: any, i: number) => { if (!p.sessionId) p.sessionId = 's' + i; p.connected = true; p.name = p.name || 'P' + i; });
  r.startIfReady();
  return r;
}
export function makeRummy(opts: any = {}): any {
  const r: any = stub(new RummyRoom());
  r.onCreate({ free: true, drawTimeoutMs: 100, discardTimeoutMs: 100, handEndDelayMs: 10, ...opts });
  r.state.players.forEach((p: any, i: number) => { p.sessionId = 's' + i; p.connected = true; p.name = 'P' + i; });
  return r;
}
export const tick = (r: any, ms: number) => r.clock.advance(ms);
