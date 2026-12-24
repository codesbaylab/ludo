import * as E from '../rummy/engine';
import { refValidDeclare, refLoserPoints, C } from './rummyRef';
import { randomInt } from 'crypto';
const out: Record<string, any> = {};
const SU = ['♠', '♥', '♦', '♣']; const RK = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
let id = 0; const card = (rank: string, suit: string | null): C => ({ id: 'x' + id++, rank, suit });
const pick = <T>(a: T[]) => a[randomInt(0, a.length)]!;

// --- deck ---
{ const d = E.buildDoubleDeck(); out.deckSize = d.length; out.printedJokers = d.filter((c) => c.rank === 'JOKER').length;
  const counts: Record<string, number> = {}; d.forEach((c) => (counts[c.rank + c.suit] = (counts[c.rank + c.suit] ?? 0) + 1));
  out.eachCardTwice = Object.entries(counts).every(([k, v]) => (k.startsWith('JOKER') ? v === 4 : v === 2));
  // deal: 13 each, distinct ids, wild never JOKER; indicator removed from play
  let okDeal = true, jokerIndicatorSeen = 0; const wildCounts: Record<string, number> = {};
  for (let i = 0; i < 20000; i++) { const r = E.dealNewRound(i % 2 ? 4 : 2); const ids = new Set<string>();
    const all = [...r.hands.flat(), ...r.closedDeck, ...r.discardPile, r.wildIndicator];
    all.forEach((c) => ids.add(c.id)); if (ids.size !== 108 || all.length !== 108 || r.hands.some((h) => h.length !== 13)) okDeal = false;
    if (r.wildRank === 'JOKER') jokerIndicatorSeen++; wildCounts[r.wildRank] = (wildCounts[r.wildRank] ?? 0) + 1; }
  out.dealConservesAll108 = okDeal; out.wildRankEverJoker = jokerIndicatorSeen; out.wildRankSpread = wildCounts;
  // shuffle uniformity: position of card c0 after shuffle across 108 slots
  const pos = new Array(108).fill(0); for (let i = 0; i < 216000; i++) { const s = E.shuffle(d); pos[s.findIndex((c) => c.id === 'c0')]++; }
  const exp = 2000; out.shuffleChiSquare_107dof = +pos.reduce((a, o) => a + (o - exp) ** 2 / exp, 0).toFixed(1); // 99.9% crit ~ 157
}

// --- build valid 13-card shows of many shapes ---
function run(n: number, suit: string, jokers = 0): C[] {
  // ace-low runs start 1..(14-n), ace-high allowed for windows ending at A
  const start = randomInt(1, 15 - n + 1); // 1..14-n+1  (start 14-n+1 means ...K,A)
  const ranks: string[] = []; for (let k = 0; k < n; k++) { const v = start + k; ranks.push(v === 14 ? 'A' : RK[v - 1]!); }
  const g = ranks.map((r) => card(r, suit)); for (let j = 0; j < jokers; j++) g[randomInt(1, n - 1)] = card('JOKER', null);
  return g;
}
function set(n: number, jokers = 0): C[] { const r = pick(RK); const suits = [...SU].sort(() => Math.random() - 0.5).slice(0, n); const g = suits.map((s) => card(r, s)); for (let j = 0; j < jokers; j++) g[j] = card('JOKER', null); return g; }
const SHAPES: [string, () => C[][]][] = [
  ['3+3+3+4 (classic)', () => [run(3, '♠'), run(3, '♥', 1), set(3), set(4)]],
  ['3+3+3+4 all sequences', () => [run(3, '♠'), run(3, '♥'), run(3, '♦', 1), run(4, '♣')]],
  ['6+3+4', () => [run(6, '♠'), run(3, '♥', 1), set(4)]],
  ['7+3+3', () => [run(7, '♠'), run(3, '♥', 1), set(3)]],
  ['5+4+4 (5-card pure run)', () => [run(5, '♠'), run(4, '♥', 1), set(4)]],
  ['5+5+3', () => [run(5, '♠'), run(5, '♥', 1), set(3)]],
  ['3+5+5 (5-card impure run + 5-card run)', () => [run(3, '♠'), run(5, '♥', 1), run(5, '♦')]],
  ['4+4+5 with 5-card impure run', () => [run(4, '♠'), set(4), run(5, '♥', 2)]],
  ['10+3', () => [run(10, '♠'), run(3, '♥', 1)]],
  ['9+4', () => [run(9, '♠'), set(4)]],
  ['8+5', () => [run(8, '♠'), run(5, '♥', 1)]],
  ['13-card single run', () => [run(13, '♠'), []]],
];
const shapeRes: Record<string, any> = {};
for (const [name, mk] of SHAPES) {
  let total = 0, refOk = 0, engOk = 0, engRejectsValid = 0;
  for (let i = 0; i < 300; i++) {
    const groups = mk(); const hand = groups.flat(); if (hand.length !== 13) continue;
    const free = RK.filter((r) => !hand.some((c) => c.rank === r)); const wild = free.length ? pick(free) : 'none'; // a wild rank not in hand keeps the test clean
    total++; const ref = refValidDeclare(hand, wild); const eng = E.isValidDeclare(hand as any, wild);
    if (ref) refOk++; if (eng) engOk++; if (ref && !eng) engRejectsValid++;
  }
  shapeRes[name] = { tested: total, validByStandardRules: refOk, acceptedByApp: engOk, validButAppSaysInvalid: engRejectsValid };
}
out.declareShapes = shapeRes;
{ // concrete example for the report
  const h = [card('5', '♠'), card('6', '♠'), card('7', '♠'), card('8', '♠'), card('9', '♠'), card('2', '♥'), card('3', '♥'), card('JOKER', null), card('5', '♥'), card('K', '♠'), card('K', '♥'), card('K', '♦'), card('K', '♣')];
  out.exampleHand = '5♠6♠7♠8♠9♠ | 2♥3♥🃏5♥ | K♠K♥K♦K♣ (wild 10)';
  out.exampleStandardValid = refValidDeclare(h, '10'); out.exampleAppValid = E.isValidDeclare(h as any, '10');
  out.exampleLoserPoints = { app: E.computeBestGrouping(h as any, '10').deadwood, standard: refLoserPoints(h, '10') };
}

// --- random near-miss hands: does the app ever accept an invalid show? ---
{ let falseAccept = 0, n = 0; for (let i = 0; i < 3000; i++) { const shape = pick(SHAPES)[1](); const hand = shape.flat(); if (hand.length !== 13) continue;
    hand[randomInt(0, 13)] = card(pick(RK), pick(SU)); const wild = pick(RK); n++;
    if (E.isValidDeclare(hand as any, wild) && !refValidDeclare(hand, wild)) falseAccept++; }
  out.invalidShowsAcceptedByApp = `${falseAccept}/${n}`; }

// --- edge rules ---
{ const w = '7';
  out.KA2_rejected = !E.isValidDeclare([card('K', '♠'), card('A', '♠'), card('2', '♠'), ...run(3, '♥'), ...run(3, '♦'), ...set(4)] as any, w) || 'accepted';
  out.QKA_pure_ok = (E.generateAllMelds([card('Q', '♠'), card('K', '♠'), card('A', '♠')] as any, w)[0]?.pure) === true;
  out.wildAtFaceValueStaysPure = E.generateAllMelds([card('6', '♠'), card('7', '♠'), card('8', '♠')] as any, '7')[0]?.pure === true;
  out.setWithSameSuitTwiceRejected = E.generateAllMelds([card('9', '♠'), card('9', '♠'), card('9', '♥')] as any, w).length === 0;
  out.threeJokersCountAsMeld = E.generateAllMelds([card('JOKER', null), card('JOKER', null), card('7', '♥')] as any, w).length > 0;
}

// --- loser scoring on realistic hands from bot play ---
{ let diff = 0, n = 0, appLower = 0, appHigher = 0, sumAbs = 0; const ex: any[] = [];
  for (let g = 0; g < 400; g++) {
    const deal = E.dealNewRound(2); const wild = deal.wildRank; const deck = { closedDeck: deal.closedDeck, discardPile: deal.discardPile };
    const hand = deal.hands[0]!; const turns = randomInt(0, 25);
    for (let t = 0; t < turns; t++) { E.ensureClosedDeckNotEmpty(deck); hand.push(deck.closedDeck.pop()!);
      let bi = 0, bd = Infinity; for (let i = 0; i < 14; i++) { const tr = hand.slice(0, i).concat(hand.slice(i + 1)); const d = E.computeBestGrouping(tr, wild).deadwood; if (d < bd) { bd = d; bi = i; } }
      deck.discardPile.push(hand.splice(bi, 1)[0]!); }
    const a = E.computeBestGrouping(hand, wild).deadwood; const s = refLoserPoints(hand, wild); n++;
    if (a !== s) { diff++; sumAbs += Math.abs(a - s); if (a < s) appLower++; else appHigher++; if (ex.length < 4) ex.push({ hand: hand.map((c) => (c.rank === 'JOKER' ? '🃏' : c.rank + c.suit)).join(' '), wild, app: a, standard: s }); }
  }
  out.loserScoring = { hands: n, differsFromStandard: diff, appChargesLess: appLower, appChargesMore: appHigher, avgPointGapWhenDifferent: diff ? +(sumAbs / diff).toFixed(1) : 0, examples: ex };
}
console.log(JSON.stringify(out, null, 1));
process.exit(0);
