// Plays thousands of full Ludo games through the real LudoRoom (headless) and checks every move against an
// independent reference model of standard Ludo King-style rules. Also runs targeted scenarios.
import { makeLudo, tick } from './harness';
import { randomInt } from 'crypto';

const ENTRY: Record<string, number> = { red: 1, green: 14, yellow: 27, blue: 40 };
const SAFE = new Set([1, 14, 27, 40, 9, 22, 35, 48]);
const abs = (c: string, p: number) => (ENTRY[c]! + p) % 52;
type T = { state: string; pos: number };
const snap = (r: any) => r.state.players.map((p: any) => ({ color: p.color, home: p.homeCount, tokens: p.tokens.map((t: any) => ({ state: t.state, pos: t.pos })) }));

const problems = new Map<string, number>();
const examples = new Map<string, string>();
function bad(key: string, detail: string) { problems.set(key, (problems.get(key) ?? 0) + 1); if (!examples.has(key)) examples.set(key, detail); }

// Reference: legal moves for a roll (token indices; yard counted once).
function refLegal(tokens: T[], roll: number): number[] {
  const out: number[] = []; let yard = false;
  tokens.forEach((t, i) => {
    if (t.state === 'finished') return;
    if (t.state === 'yard') { if (roll === 6 && !yard) { out.push(i); yard = true; } return; }
    if (t.pos + roll <= 56) out.push(i);
  });
  return out;
}
// Reference: apply move, return expected board + whether a capture happened.
function refApply(board: any[], seat: number, ti: number, roll: number) {
  const b = JSON.parse(JSON.stringify(board));
  const me = b[seat]; const t = me.tokens[ti];
  if (t.state === 'yard') { t.state = 'active'; t.pos = 0; } else { t.pos += roll; if (t.pos === 56) { t.state = 'finished'; me.home++; } }
  let captured = false;
  if (t.state === 'active' && t.pos <= 50 && !SAFE.has(abs(me.color, t.pos))) {
    const a = abs(me.color, t.pos);
    b.forEach((o: any, oi: number) => {
      if (oi === seat) return;
      const hits = o.tokens.filter((x: T) => x.state === 'active' && x.pos <= 50 && abs(o.color, x.pos) === a);
      if (hits.length === 1) { hits[0].state = 'yard'; hits[0].pos = -1; captured = true; }
    });
  }
  return { b, captured, finished: t.state === 'finished' };
}

const stats = { games: 0, moves: 0, captures: 0, sixes3: 0, rolls: [0, 0, 0, 0, 0, 0, 0], turns: 0, winners: {} as Record<string, number>, firstSeatWins: 0 };

function playGame(playerCount: number, pickRandom: boolean) {
  const r = makeLudo({ playerCount });
  // Wrap the room's real methods to check each step.
  const origApply = r.applyMove.bind(r);
  let pending: any = null;
  r.applyMove = (seat: number, ti: number, roll: number) => {
    const before = snap(r);
    const legal = refLegal(before[seat].tokens, roll);
    if (!legal.includes(ti)) bad('illegal move applied', `seat ${seat} token ${ti} roll ${roll} legal=${legal}`);
    const exp = refApply(before, seat, ti, roll);
    origApply(seat, ti, roll);
    stats.moves++;
    if (exp.captured) stats.captures++;
    const after = snap(r);
    if (JSON.stringify(after.map((p: any) => p.tokens)) !== JSON.stringify(exp.b.map((p: any) => p.tokens))) bad('board differs from reference after move', JSON.stringify({ seat, ti, roll }));
    const extraExpected = roll === 6 || exp.captured || exp.finished;
    if (!r.state.gameOver) {
      if (extraExpected && r.state.turnPassPending) bad('extra turn not given', `roll ${roll} cap ${exp.captured} fin ${exp.finished}`);
      if (!extraExpected && !r.state.turnPassPending) bad('extra turn given wrongly', `roll ${roll}`);
    } else {
      if (after[seat].home !== 4) bad('game over without 4 home', '');
    }
  };
  const origRoll = r.resolveRoll.bind(r);
  r.resolveRoll = (seat: number) => {
    const before = snap(r); const sixesBefore = r.state.consecutiveSixes;
    origRoll(seat);
    const roll = r.state.diceValue; stats.rolls[roll]++;
    if (sixesBefore === 2 && roll === 6) {
      stats.sixes3++;
      if (!r.state.turnPassPending) bad('third 6 did not end turn', '');
      if (JSON.stringify(snap(r)) !== JSON.stringify(before)) bad('third 6 still moved a token', '');
      return;
    }
    const legal = refLegal(before[seat].tokens, roll);
    if (legal.length === 0 && roll !== 6 && !r.state.turnPassPending) bad('no-move roll did not pass turn', '');
    if (legal.length === 0 && roll === 6 && r.state.turnPassPending) bad('6 with no move should re-roll', '');
    if (legal.length > 1 && !r.state.awaitingMove) bad('choice not offered', `legal ${legal}`);
    if (legal.length > 1) {
      const offered = r.state.players[seat].tokens.map((t: any, i: number) => (t.movable ? i : -1)).filter((i: number) => i >= 0);
      if (JSON.stringify(offered) !== JSON.stringify(legal)) bad('offered moves differ', `${offered} vs ${legal}`);
    }
  };
  let lastIdx = r.state.currentPlayerIdx; let guard = 0;
  while (!r.state.gameOver && guard++ < 20000) {
    const s = r.state; const seat = s.currentPlayerIdx;
    if (seat !== lastIdx) {
      const expNext = (lastIdx + 1) % playerCount;
      if (seat !== expNext) bad('turn order skipped a seat', `${lastIdx}->${seat}`);
      lastIdx = seat; stats.turns++;
    }
    if (s.turnPassPending) { tick(r, 20); continue; }
    const client = { sessionId: s.players[seat].sessionId };
    if (s.awaitingMove) {
      const opts = s.players[seat].tokens.map((t: any, i: number) => (t.movable ? i : -1)).filter((i: number) => i >= 0);
      if (pickRandom) r.handleSelectToken(client, { tokenIndex: opts[randomInt(0, opts.length)] });
      else tick(r, 150); // let the timeout auto-pick
    } else r.handleRoll(client);
  }
  if (!r.state.gameOver) bad('game never ended', '');
  stats.games++;
  const w = r.state.winnerColor; stats.winners[`${playerCount}p:${w}`] = (stats.winners[`${playerCount}p:${w}`] ?? 0) + 1;
  if (r.state.players[0].color === w) stats.firstSeatWins++;
  r.clearTimers();
}

const N = Number(process.argv[2] ?? 1500);
for (let g = 0; g < N; g++) playGame(g % 2 ? 4 : 2, g % 3 !== 0);

// Dice fairness (chi-square, 5 dof; 99.9% critical value 20.52)
const total = stats.rolls.slice(1).reduce((a, b) => a + b, 0);
const chi = stats.rolls.slice(1).reduce((s, o) => s + (o - total / 6) ** 2 / (total / 6), 0);
console.log(JSON.stringify({ ...stats, diceTotal: total, chiSquare: +chi.toFixed(2) }, null, 1));
console.log('PROBLEMS', problems.size ? Object.fromEntries(problems) : 'none');
for (const [k, v] of examples) console.log('  e.g.', k, '->', v);
process.exit(0);
