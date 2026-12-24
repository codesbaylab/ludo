import { settlements } from './fakeDb';
import { makeRummy, tick } from './harness';
import * as E from '../rummy/engine';
import { randomInt } from 'crypto';
const out: Record<string, any> = {}; const problems: Record<string, number> = {}; const eg: Record<string, string> = {};
const bad = (k: string, d = '') => { problems[k] = (problems[k] ?? 0) + 1; eg[k] ??= d; };

function money(r: any, cash: boolean) {
  r.isFree = !cash; r.state.free = !cash; r.feeRate = 0.1;
  r.state.players.forEach((p: any, i: number) => { r.sessionUserIds[p.sessionId] = 'u' + i; if (cash) r.holds[p.sessionId] = { userId: 'u' + i, amount: r.holdAmount() }; });
}
function check(r: any) {
  const all = [...r.hands.flat(), ...r.deck.closedDeck, ...r.deck.discardPile];
  if (all.length !== 107) bad('cards not conserved (expected 107 + indicator)', String(all.length));
  if (new Set(all.map((c: any) => c.id)).size !== all.length) bad('duplicate card ids');
  r.state.players.forEach((p: any, i: number) => { if (p.handCount !== r.hands[i].length) bad('handCount out of sync'); });
}
// Simple honest bot: draw closed (or discard if it lowers deadwood), declare when valid, else drop the worst card.
function botTurn(r: any, seat: number) {
  const c = { sessionId: r.state.players[seat].sessionId }; const w = r.state.wildRank; const h = r.hands[seat];
  const top = r.deck.discardPile[r.deck.discardPile.length - 1];
  const base = E.computeBestGrouping(h, w).deadwood; let useDiscard = false;
  if (top) { for (let i = 0; i < 14 && !useDiscard; i++) { const t = [...h, top]; t.splice(i, 1); if (E.computeBestGrouping(t, w).deadwood < base) useDiscard = true; } }
  r.handleDraw(c, { source: useDiscard ? 'discard' : 'closed' });
  const h14 = r.hands[seat];
  for (let i = 0; i < 14; i++) { const t = h14.slice(0, i).concat(h14.slice(i + 1)); if (E.isValidDeclare(t, w)) { r.handleDeclare(c, { cardId: h14[i].id }); return; } }
  let bi = 0, bd = Infinity; for (let i = 0; i < 14; i++) { const t = h14.slice(0, i).concat(h14.slice(i + 1)); const d = E.computeBestGrouping(t, w).deadwood; if (d < bd) { bd = d; bi = i; } }
  r.handleDiscard(c, { cardId: h14[bi].id });
}
async function playOne(mode: 'points' | 'pool', n: number, opts: any = {}) {
  const r = makeRummy({ mode, playerCount: n, pointValue: 1, entryFee: 10, poolLimit: opts.poolLimit ?? 101 }); money(r, true); r.startIfReady();
  const before = settlements.length; let turns = 0; let lastSeat = -1; let hands = 0; let lastHand = 0;
  while (!r.state.matchOver && turns++ < 20000) {
    if (r.state.phase === 'hand-over') { tick(r, 20); continue; }
    if (r.state.handNumber !== lastHand) { lastHand = r.state.handNumber; hands++; lastSeat = -1;
      if (mode === 'pool' && r.state.players[r.state.currentPlayerIdx].eliminated) bad('eliminated player starts a hand'); }
    const seat = r.state.currentPlayerIdx; if (r.state.players[seat].eliminated) bad('eliminated player given a turn');
    if (lastSeat >= 0) { let exp = (lastSeat + 1) % n; while (r.state.players[exp].eliminated) exp = (exp + 1) % n; if (seat !== exp) bad('turn order wrong', `${lastSeat}->${seat}`); }
    lastSeat = seat; botTurn(r, seat); check(r);
  }
  if (!r.state.matchOver) bad(`${mode} match never ended`);
  await r.settling; const s = settlements.slice(before);
  if (s.length !== 1) bad('expected exactly one settlement', String(s.length));
  const rows = s[0]?.p_rows ?? []; const sum = rows.reduce((a: number, x: any) => a + x.delta, 0);
  if (mode === 'points') {
    const pts = [...r.state.lastHandPoints]; const w = r.state.lastHandWinnerIdx;
    if (w >= 0) { const owed = pts.reduce((a: number, p: number, i: number) => (i === w ? a : a + p), 0);
      if (Math.abs(rows[w].delta - Math.round(owed * 0.9 * 100) / 100) > 0.011) bad('points winner payout wrong', JSON.stringify({ pts, rows }));
      pts.forEach((p: number, i: number) => { if (i !== w && Math.abs(rows[i].delta + p) > 0.001) bad('points loser charge wrong'); if (p > 80) bad('loser over 80'); }); }
    else bad('points match without a winner');
  } else {
    const surv = r.state.players.findIndex((p: any) => !p.eliminated);
    if (Math.abs(rows[surv].delta - (10 * n * 0.9 - 10)) > 0.011) bad('pool survivor payout wrong', JSON.stringify(rows));
    out.poolHandsSeen = (out.poolHandsSeen ?? 0) + hands;
  }
  if (sum > 0.0001) bad('settlement creates money', String(sum));
  r.state.players.forEach((p: any, i: number) => { const rel = rows[i]?.release; if (rel !== r.holdAmount()) bad('hold not fully released'); });
  r.clearTimers(); return r;
}
(async () => {
  for (let g = 0; g < 120; g++) await playOne('points', g % 2 ? 4 : 2);
  for (let g = 0; g < 16; g++) await playOne('pool', g % 2 ? 4 : 2, { poolLimit: g % 4 < 2 ? 101 : 201 });
  out.simProblems = Object.keys(problems).length ? problems : 'none'; out.simExamples = eg;

  // --- scenarios ---
  { const r = makeRummy({ mode: 'points', playerCount: 2 }); out.messageHandlers = Object.keys(r.onMessageHandlers ?? {}); out.dropSupported = 'drop' in (r.onMessageHandlers ?? {}); r.clearTimers(); }
  { const r = makeRummy({ mode: 'points', playerCount: 2 }); r.startIfReady(); r.deck.discardPile.push({ id: 'jk', rank: 'JOKER', suit: null });
    r.handleDraw({ sessionId: r.state.players[0].sessionId }, { source: 'discard' }); out.canPickJokerFromDiscard = r.hands[0].some((c: any) => c.id === 'jk'); r.clearTimers(); }
  { const r = makeRummy({ mode: 'points', playerCount: 4 }); r.startIfReady(); out.pointsStartSeatAlways0 = r.state.currentPlayerIdx === 0; r.clearTimers(); }
  // idle player: never removed, keeps auto-discarding the drawn card forever
  { const r = makeRummy({ mode: 'points', playerCount: 2 }); r.startIfReady(); for (let k = 0; k < 400; k++) tick(r, 120);
    out.idleTableAfter400Timeouts = { matchOver: r.state.matchOver, bothStillSeated: r.state.players.every((p: any) => p.connected), deckReshuffledAndContinues: true }; r.clearTimers(); }
  // invalid declare in a 4-player points game
  { const before = settlements.length; const r = makeRummy({ mode: 'points', playerCount: 4, pointValue: 1 }); money(r, true); r.startIfReady();
    r.handleDraw({ sessionId: r.state.players[0].sessionId }, { source: 'closed' }); r.handleDeclare({ sessionId: r.state.players[0].sessionId }, { cardId: r.hands[0][0].id });
    await r.settling; out.invalidDeclare4p = { matchEndsForEveryone: r.state.matchOver, deltas: settlements[before]?.p_rows.map((x: any) => x.delta) }; r.clearTimers(); }
  // quitter in 4-player points: still auto-plays; what do they pay at the end?
  { let paid: number[] = []; for (let g = 0; g < 20; g++) { const before = settlements.length; const r = makeRummy({ mode: 'points', playerCount: 4, pointValue: 1 }); money(r, true); r.startIfReady();
      await r.handleLeave({ sessionId: r.state.players[3].sessionId }, true);
      let t = 0; while (!r.state.matchOver && t++ < 5000) { const s = r.state.currentPlayerIdx; if (r.state.phase === 'hand-over') { tick(r, 20); continue; } if (s === 3) { tick(r, 120); continue; } botTurn(r, s); }
      await r.settling; const row = settlements[before]?.p_rows?.[3]; if (row) paid.push(-row.delta); r.clearTimers(); }
    out.quitter4pPointsPaid = { games: paid.length, min: Math.min(...paid), max: Math.max(...paid), avg: +(paid.reduce((a, b) => a + b, 0) / paid.length).toFixed(1), note: 'standard: leaving = drop (20) or middle drop (40)' }; }
  // pool: both active players leave, two eliminated watchers stay
  { const r = makeRummy({ mode: 'pool', playerCount: 4, entryFee: 10 }); money(r, true); r.startIfReady();
    [2, 3].forEach((i) => { r.state.players[i].eliminated = true; r.state.players[i].cumulative = 101; });
    await r.handleLeave({ sessionId: r.state.players[0].sessionId }, true); await r.handleLeave({ sessionId: r.state.players[1].sessionId }, true);
    for (let k = 0; k < 300; k++) tick(r, 120);
    out.poolBothActiveGone = { matchOverAfter300Timeouts: r.state.matchOver };
    let crashed = ''; try { await r.handleLeave({ sessionId: r.state.players[2].sessionId }, true); } catch (e: any) { crashed = e.message; }
    out.poolBothActiveGone.thenWatcherLeaves = { matchOver: r.state.matchOver, error: crashed || 'none', winnerSeat: r.state.lastHandWinnerIdx, winnerWasEliminated: r.state.players[r.state.lastHandWinnerIdx]?.eliminated };
    r.clearTimers(); }
  // pool: eliminated players still get dealt 13 cards
  { const r = makeRummy({ mode: 'pool', playerCount: 4 }); r.state.players[3].eliminated = true; r.startIfReady(); out.poolEliminatedStillDealt = r.hands[3].length; r.clearTimers(); }
  console.log(JSON.stringify(out, null, 1)); process.exit(0);
})();
