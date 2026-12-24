import { makeLudo, tick } from './harness';
import { randomInt } from 'crypto';
const out: Record<string, any> = {};

// 1) Seat 0 always starts. How often does the first mover win a 2-player game? (random legal play)
function play(r: any, autoSeats: Set<number> = new Set()) {
  let g = 0;
  while (!r.state.gameOver && g++ < 40000) {
    const s = r.state; const seat = s.currentPlayerIdx; const c = { sessionId: s.players[seat].sessionId };
    if (s.turnPassPending) { tick(r, 20); continue; }
    if (autoSeats.has(seat)) { tick(r, 120); continue; } // nobody acts: the server's timers play this seat
    if (s.awaitingMove) { const o = s.players[seat].tokens.map((t: any, i: number) => (t.movable ? i : -1)).filter((i: number) => i >= 0); r.handleSelectToken(c, { tokenIndex: o[randomInt(0, o.length)] }); }
    else r.handleRoll(c);
  }
}
{ let first = 0; const N = 4000; for (let i = 0; i < N; i++) { const r = makeLudo({ playerCount: 2 }); play(r); if (r.state.winnerColor === r.state.players[0].color) first++; r.clearTimers(); }
  out.firstMoverWinRate2p = +(first / N).toFixed(3); }
{ const r = makeLudo({ playerCount: 2 }); out.startingSeatAlways0 = r.state.currentPlayerIdx === 0; r.clearTimers(); }

// 2) 4 players: seat 3 quits (consented leave) right at the start. Do its turns keep being played, and can it still win?
{ let quitterWins = 0, quitterTurns = 0; const N = 600;
  for (let i = 0; i < N; i++) {
    const r = makeLudo({ playerCount: 4 });
    r.handleLeave({ sessionId: r.state.players[3].sessionId }, true);
    let turns = 0; const orig = r.resolveRoll.bind(r); r.resolveRoll = (s: number) => { if (s === 3) turns++; orig(s); };
    play(r, new Set([3]));
    quitterTurns += turns;
    if (r.state.winnerColor === r.state.players[3].color) quitterWins++;
    r.clearTimers();
  }
  out.quitterStillRolledPerGame = +(quitterTurns / N).toFixed(1);
  out.quitterWonGames = `${quitterWins}/${N}`; }

// 3) Real-time cost of one absent seat's turn with production timers (15 s roll, 15 s pick).
{ const r = makeLudo({ playerCount: 2, rollTimeoutMs: 15000, selectTimeoutMs: 15000, turnPassDelayMs: 1200 });
  out.prodTimersNote = 'absent seat costs ~15 s per roll plus up to 15 s per pick, every turn, until the game ends'; r.clearTimers(); }

// 4) Idle player who never touches the screen: is there any missed-turn limit?
{ const r = makeLudo({ playerCount: 2 }); play(r, new Set([1])); out.idleSeatEverRemoved = r.state.players[1].connected === false; out.idleSeatCouldWin = 'see quitterWonGames (same autoplay)'; r.clearTimers(); }

// 5) Block: two of my tokens on a non-safe square; opponent lands there.
{ const r = makeLudo({ playerCount: 2 }); const [y, red] = r.state.players; // yellow entry 27, red entry 1
  // put two red tokens on absolute 30 (red pos 29)
  red.tokens[0].state = 'active'; red.tokens[0].pos = 29; red.tokens[1].state = 'active'; red.tokens[1].pos = 29;
  y.tokens[0].state = 'active'; y.tokens[0].pos = 0; // yellow at abs 27, roll 3 -> abs 30
  r.state.currentPlayerIdx = 0; r.applyMove(0, 0, 3);
  out.blockCaptured = red.tokens[0].state === 'yard' || red.tokens[1].state === 'yard';
  // Can yellow pass over a block? token at abs 28 rolls 5 -> abs 33, passing abs 30
  y.tokens[1].state = 'active'; y.tokens[1].pos = 1; r.state.currentPlayerIdx = 0; r.state.turnPassPending = false; r.applyMove(0, 1, 5);
  out.canJumpOverBlock = y.tokens[1].pos === 6; r.clearTimers(); }

// 6) Safe squares: landing on a star/entry with a lone opponent there.
{ const r = makeLudo({ playerCount: 2 }); const [y, red] = r.state.players;
  red.tokens[0].state = 'active'; red.tokens[0].pos = 34; // abs 35 = star
  y.tokens[0].state = 'active'; y.tokens[0].pos = 5; // abs 32, roll 3 -> 35
  r.applyMove(0, 0, 3); out.captureOnStar = red.tokens[0].state === 'yard';
  // opponent sitting on my entry square when I bring a token out
  red.tokens[1].state = 'active'; red.tokens[1].pos = 26; // abs 27 = yellow entry
  r.state.turnPassPending = false; r.state.currentPlayerIdx = 0; r.applyMove(0, 2, 6); out.captureOnOwnEntryWhenComingOut = red.tokens[1].state === 'yard';
  r.clearTimers(); }

// 7) Exact landing: token at pos 53 (home column), roll 4 -> 57 overshoot, must be illegal
{ const r = makeLudo({ playerCount: 2 }); const y = r.state.players[0];
  y.tokens.forEach((t: any) => { t.state = 'finished'; t.pos = 56; }); y.tokens[0].state = 'active'; y.tokens[0].pos = 53; y.homeCount = 3;
  // force rolls by monkeypatching crypto is not possible; check rule function directly
  const { movableTokenIndices } = require('../rules');
  out.overshootAllowed = movableTokenIndices([{ state: 'active', pos: 53 }], 4).length > 0;
  out.exactAllowed = movableTokenIndices([{ state: 'active', pos: 53 }], 3).length > 0; r.clearTimers(); }

// 8) Reconnect resets the countdown: drop/reconnect during your own turn gives a fresh 15 s window (stalling).
out.reconnectGivesFreshTimer = 'by code: handleLeave reconnection path calls armRollTimer/armSelectTimer with a full window';

console.log(JSON.stringify(out, null, 1));
process.exit(0);
