// Regression tests for the six rule problems found by the Dec 24 2026 rules check. Each check reproduces the
// original problem through the real room/engine code and fails on the old behaviour.
// Run: NODE_ENV=test npx tsx src/test/simulateRulesFixes.ts
import '../rulecheck/fakeDb';
import { settlements } from '../rulecheck/fakeDb';
import { makeLudo, makeRummy, tick } from '../rulecheck/harness';
import * as E from '../rummy/engine';
import { randomInt } from 'crypto';

let failed = 0;
const ok = (name: string, cond: boolean, detail?: unknown) => { console.log(`${cond ? 'PASS' : 'FAIL'}: ${name}`); if (!cond) { failed++; if (detail !== undefined) console.log('   ', JSON.stringify(detail)); } };
let id = 0; const c = (rank: string, suit: string | null) => ({ id: 't' + id++, rank, suit });
const J = () => c('JOKER', null);

function playLudo(r: any, idle: Set<number>) {
  let g = 0;
  while (!r.state.gameOver && g++ < 40000) {
    const s = r.state; const seat = s.currentPlayerIdx; const cl = { sessionId: s.players[seat].sessionId };
    if (s.turnPassPending) { tick(r, 20); continue; }
    if (idle.has(seat)) { tick(r, 120); continue; }
    if (s.awaitingMove) { const o = s.players[seat].tokens.map((t: any, i: number) => (t.movable ? i : -1)).filter((i: number) => i >= 0); r.handleSelectToken(cl, { tokenIndex: o[randomInt(0, o.length)] }); }
    else r.handleRoll(cl);
  }
}
function money(r: any) { r.isFree = false; r.state.free = false; r.feeRate = 0.1; r.state.players.forEach((p: any, i: number) => { r.sessionUserIds[p.sessionId] = 'u' + i; r.holds[p.sessionId] = { userId: 'u' + i, amount: r.holdAmount() }; }); }
function rummyBot(r: any, seat: number) {
  const cl = { sessionId: r.state.players[seat].sessionId }; const w = r.state.wildRank;
  r.handleDraw(cl, { source: 'closed' }); const h = r.hands[seat];
  for (let i = 0; i < 14; i++) { const t = h.slice(0, i).concat(h.slice(i + 1)); if (E.isValidDeclare(t, w)) { r.handleDeclare(cl, { cardId: h[i].id }); return; } }
  let bi = 0, bd = Infinity; for (let i = 0; i < 14; i++) { const d = E.computeBestGrouping(h.slice(0, i).concat(h.slice(i + 1)), w).deadwood; if (d < bd) { bd = d; bi = i; } }
  r.handleDiscard(cl, { cardId: h[bi].id });
}

(async () => {
  // 1) Ludo: a player who leaves a 4-player table is out and can never win.
  { let quitterWins = 0, quitterRolls = 0, ended = 0;
    for (let g = 0; g < 200; g++) {
      const r = makeLudo({ playerCount: 4 }); await r.handleLeave({ sessionId: r.state.players[3].sessionId }, true);
      const orig = r.resolveRoll.bind(r); r.resolveRoll = (s: number) => { if (s === 3) quitterRolls++; orig(s); };
      playLudo(r, new Set([3])); if (r.state.gameOver) ended++; if (r.state.winnerColor === r.state.players[3].color) quitterWins++; r.clearTimers(); }
    ok('Ludo: quitter never wins (200 games)', quitterWins === 0, { quitterWins });
    ok('Ludo: quitter takes no more turns', quitterRolls === 0, { quitterRolls });
    ok('Ludo: every game still finishes', ended === 200, { ended }); }
  { const r = makeLudo({ playerCount: 2 }); await r.handleLeave({ sessionId: r.state.players[1].sessionId }, true);
    ok('Ludo 2p: leaving still gives the other player the win', r.state.gameOver && r.state.winnerColor === r.state.players[0].color); r.clearTimers(); }

  // 2) Rummy: shows with a 5-card (or 8-card) run are valid.
  { const show = [c('5', '♠'), c('6', '♠'), c('7', '♠'), c('8', '♠'), c('9', '♠'), c('2', '♥'), c('3', '♥'), J(), c('5', '♥'), c('K', '♠'), c('K', '♥'), c('K', '♦'), c('K', '♣')];
    ok('Rummy: 5-run + 4-run + 4-set is a valid show', E.isValidDeclare(show as any, '10'));
    ok('Rummy: that hand scores 0 as a loser', E.computeBestGrouping(show as any, '10').deadwood === 0);
    const show2 = [c('A', '♦'), c('2', '♦'), c('3', '♦'), c('4', '♦'), c('5', '♦'), c('6', '♦'), c('7', '♦'), c('8', '♦'), c('9', '♣'), J(), c('J', '♣'), c('Q', '♣'), c('K', '♣')];
    ok('Rummy: 8-run + 5-run is a valid show', E.isValidDeclare(show2 as any, '10'));
    const bad = [c('5', '♠'), c('6', '♠'), c('7', '♠'), c('8', '♠'), c('10', '♠'), c('2', '♥'), c('3', '♥'), J(), c('5', '♥'), c('K', '♠'), c('K', '♥'), c('K', '♦'), c('K', '♣')];
    ok('Rummy: a broken run is still invalid', !E.isValidDeclare(bad as any, '9')); }

  // 3) Rummy: Drop. First drop 20, middle drop 40 (Pool 201: 25/50); 2 players -> the other wins at once.
  { const before = settlements.length; const r = makeRummy({ mode: 'points', playerCount: 2, pointValue: 1 }); money(r); r.startIfReady();
    r.handleDrop({ sessionId: r.state.players[0].sessionId }); await r.settling;
    const rows = settlements[before]?.p_rows ?? [];
    ok('Rummy: first drop ends a 2-player hand, dropper pays 20', r.state.matchOver && rows[0]?.delta === -20 && rows[1]?.delta === 18, rows.map((x: any) => x.delta)); r.clearTimers(); }
  { const before = settlements.length; const r = makeRummy({ mode: 'points', playerCount: 2, pointValue: 1 }); money(r); r.startIfReady();
    rummyBot(r, 0); if (!r.state.matchOver) { rummyBot(r, 1); }
    if (!r.state.matchOver) { r.handleDrop({ sessionId: r.state.players[0].sessionId }); await r.settling;
      ok('Rummy: middle drop costs 40', settlements[before]?.p_rows?.[0]?.delta === -40, settlements[before]?.p_rows); } r.clearTimers(); }
  { const r = makeRummy({ mode: 'points', playerCount: 4, pointValue: 1 }); r.startIfReady();
    r.handleDrop({ sessionId: r.state.players[0].sessionId });
    ok('Rummy 4p: after a drop the hand goes on and skips the dropped seat', !r.state.matchOver && r.state.currentPlayerIdx === 1 && r.state.players[0].dropped);
    rummyBot(r, 1); rummyBot(r, 2); rummyBot(r, 3);
    ok('Rummy 4p: turn goes 3 -> 1, never back to the dropped seat', r.state.matchOver || r.state.currentPlayerIdx === 1, r.state.currentPlayerIdx);
    r.handleDraw({ sessionId: r.state.players[0].sessionId }, { source: 'closed' });
    ok('Rummy 4p: dropped seat cannot draw', r.hands[0].length === 13); r.clearTimers(); }
  { const r = makeRummy({ mode: 'points', playerCount: 2 }); r.startIfReady(); rummyBot(r, 0);
    const n = r.hands[1].length; r.handleDrop({ sessionId: r.state.players[0].sessionId });
    ok('Rummy: only the player whose turn it is can drop', !r.state.players[0].dropped && n === r.hands[1].length); r.clearTimers(); }
  ok('Rummy: drop points table', E.dropPoints('points', 0, false) === 20 && E.dropPoints('points', 0, true) === 40 && E.dropPoints('pool', 101, false) === 20 && E.dropPoints('pool', 201, true) === 50);
  { const r = makeRummy({ mode: 'pool', playerCount: 2, poolLimit: 201 }); r.startIfReady(); const s = r.state.currentPlayerIdx;
    r.handleDrop({ sessionId: r.state.players[s].sessionId });
    ok('Rummy Pool 201: first drop adds 25 and a new hand follows', r.state.players[s].cumulative === 25 && !r.state.matchOver, r.state.players.map((p: any) => p.cumulative)); r.clearTimers(); }

  // 4) Rummy loser scoring by the standard rule.
  { const noPure = [c('2', '♠'), c('K', '♦'), c('9', '♣'), c('J', '♥'), c('7', '♠'), c('3', '♦'), c('5', '♥'), c('4', '♣'), c('Q', '♠'), c('8', '♦'), c('6', '♣'), c('A', '♥'), c('10', '♦')];
    const g = E.computeBestGrouping(noPure as any, 'A');
    ok('Rummy: no pure sequence counts every card, max 80', g.deadwood === 80); // 2+10+9+10+7+3+5+4+10+8+6+0+10 = 84 -> 80
    const low = [c('2', '♠'), c('3', '♦'), c('5', '♣'), c('2', '♥'), c('7', '♠'), c('3', '♣'), c('4', '♥'), c('6', '♦'), c('A', '♣'), c('2', '♦'), c('5', '♠'), c('9', '♥'), c('4', '♦')];
    ok('Rummy: low hand with no pure sequence counts its real total (not a flat 80)', E.computeBestGrouping(low as any, 'K').deadwood === 53, E.computeBestGrouping(low as any, 'K').deadwood);
    const onePure = [c('10', '♣'), c('J', '♣'), c('Q', '♣'), c('6', '♦'), c('6', '♠'), c('6', '♣'), c('A', '♦'), c('A', '♥'), c('A', '♣'), c('3', '♣'), c('3', '♠'), c('8', '♥'), c('9', '♠')];
    const g2 = E.computeBestGrouping(onePure as any, 'K');
    ok('Rummy: pure sequence but no 2nd sequence -> sets do not count', g2.qualified === false && g2.deadwood === 74, g2.deadwood); } // every card: 74

  // 5) Missed turns: 3 in a row puts the player out.
  { const r = makeLudo({ playerCount: 4 }); playLudo(r, new Set([2]));
    ok('Ludo: idle seat is out after 3 missed turns', r.state.players[2].left === true);
    ok('Ludo: idle seat does not win', r.state.winnerColor !== r.state.players[2].color); r.clearTimers(); }
  { const r = makeLudo({ playerCount: 2 }); playLudo(r, new Set([1]));
    ok('Ludo 2p: idle opponent out, the active player wins', r.state.gameOver && r.state.winnerColor === r.state.players[0].color); r.clearTimers(); }
  { const r = makeLudo({ playerCount: 2, bots: true }); let k = 0; while (!r.state.gameOver && k++ < 3000) tick(r, 120);
    ok('Ludo vs computer: an idle human is not kicked (practice table)', !r.state.players[0].left); r.clearTimers(); }
  { const r = makeRummy({ mode: 'points', playerCount: 2 }); r.startIfReady(); for (let k = 0; k < 400 && !r.state.matchOver; k++) tick(r, 120);
    ok('Rummy: an idle table now ends (3 missed turns = dropped)', r.state.matchOver); r.clearTimers(); }
  { const r = makeRummy({ mode: 'points', playerCount: 2 }); r.startIfReady(); let k = 0;
    while (!r.state.matchOver && k++ < 300) { const s = r.state.currentPlayerIdx; if (s === 0) rummyBot(r, 0); else tick(r, 120); }
    ok('Rummy: idle opponent is dropped, the active player wins', r.state.matchOver && (r.state.players[1].dropped || r.state.lastHandWinnerIdx === 0)); r.clearTimers(); }

  // 6) Pool: both active players leave while eliminated players watch -> the match ends cleanly, an active player wins.
  { const before = settlements.length; const r = makeRummy({ mode: 'pool', playerCount: 4, entryFee: 10 }); money(r); r.startIfReady();
    [2, 3].forEach((i) => { r.state.players[i].eliminated = true; r.state.players[i].cumulative = 101; });
    let err = ''; try { await r.handleLeave({ sessionId: r.state.players[0].sessionId }, true); await r.handleLeave({ sessionId: r.state.players[2].sessionId }, true); } catch (e: any) { err = e.message; }
    await r.settling; const rows = settlements[before]?.p_rows ?? [];
    ok('Pool: match ends when the 2nd-last active player leaves', r.state.matchOver && !err, err);
    ok('Pool: the remaining active player wins the pot', rows[1]?.delta === 26, rows.map((x: any) => x.delta)); r.clearTimers(); }

  // Invalid declare no longer ends a 4-player hand for everyone.
  { const r = makeRummy({ mode: 'points', playerCount: 4 }); r.startIfReady(); const cl = { sessionId: r.state.players[0].sessionId };
    r.handleDraw(cl, { source: 'closed' }); r.handleDeclare(cl, { cardId: r.hands[0][0].id });
    ok('Rummy 4p: wrong show = declarer out with 80, others play on', !r.state.matchOver && r.state.players[0].dropped && r.state.currentPlayerIdx === 1); r.clearTimers(); }

  console.log(failed ? `\n${failed} FAILED` : '\nALL PASS'); process.exit(failed ? 1 : 0);
})();
