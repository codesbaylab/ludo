// Independent reference for standard Indian 13-card Rummy (written from the rules, not from engine.ts).
export type C = { id: string; rank: string; suit: string | null };
const ORDER = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const val = (c: C, wild: string) => (c.rank === 'JOKER' || c.rank === wild ? 0 : c.rank === 'A' ? 1 : ['J', 'Q', 'K'].includes(c.rank) ? 10 : Number(c.rank));

// A group is a sequence if some choice of "which wild-rank cards act as jokers" makes the natural cards
// same-suit distinct ranks inside one window of length n (Ace = 1 or 14, no wrap). Pure = no card acting as joker.
export function seqKind(g: C[], wild: string): 'pure' | 'impure' | null {
  const n = g.length; if (n < 3) return null;
  const flex = g.map((c, i) => (c.rank === wild && c.rank !== 'JOKER' ? i : -1)).filter((i) => i >= 0);
  let best: 'pure' | 'impure' | null = null;
  for (let m = 0; m < 1 << flex.length; m++) {
    const nat = g.filter((c, i) => c.rank !== 'JOKER' && !(flex.includes(i) && m & (1 << flex.indexOf(i))));
    const jokers = n - nat.length;
    if (nat.length === 0) continue;
    if (!nat.every((c) => c.suit === nat[0]!.suit)) continue;
    for (const aceHigh of [false, true]) {
      const vs = nat.map((c) => (c.rank === 'A' ? (aceHigh ? 14 : 1) : ORDER.indexOf(c.rank) + 1));
      if (new Set(vs).size !== vs.length) continue;
      const lo = Math.min(...vs), hi = Math.max(...vs);
      if (hi - lo + 1 > n) continue;
      // window [s, s+n-1] containing lo..hi within [1,13] (ace low) or [2,14] (ace high)
      const minS = Math.max(aceHigh ? 2 : 1, hi - n + 1), maxS = Math.min(lo, (aceHigh ? 14 : 13) - n + 1);
      if (minS <= maxS) { const k = jokers === 0 ? 'pure' : 'impure'; if (k === 'pure') return 'pure'; best = 'impure'; }
    }
  }
  return best;
}
export function isSet(g: C[], wild: string): boolean {
  if (g.length < 3 || g.length > 4) return false;
  const flex = g.map((c, i) => (c.rank === wild && c.rank !== 'JOKER' ? i : -1)).filter((i) => i >= 0);
  for (let m = 0; m < 1 << flex.length; m++) {
    const nat = g.filter((c, i) => c.rank !== 'JOKER' && !(flex.includes(i) && m & (1 << flex.indexOf(i))));
    if (nat.length === 0) continue;
    if (!nat.every((c) => c.rank === nat[0]!.rank)) continue;
    if (new Set(nat.map((c) => c.suit)).size !== nat.length) continue;
    return true;
  }
  return false;
}
type M = { mask: number; kind: 'pure' | 'impure' | 'set'; pts: number };
export function allMelds(h: C[], wild: string): M[] {
  const out: M[] = []; const n = h.length;
  for (let mask = 1; mask < 1 << n; mask++) {
    const cnt = popc(mask); if (cnt < 3) continue;
    const g = h.filter((_, i) => mask & (1 << i));
    const s = seqKind(g, wild); const pts = g.reduce((a, c) => a + val(c, wild), 0);
    if (s) out.push({ mask, kind: s, pts }); else if (isSet(g, wild)) out.push({ mask, kind: 'set', pts });
  }
  return out;
}
const popc = (x: number) => { let c = 0; while (x) { x &= x - 1; c++; } return c; };

/** Valid show: all 13 cards in melds of 3+, >= 2 sequences, >= 1 pure. */
export function refValidDeclare(h: C[], wild: string): boolean {
  const melds = allMelds(h, wild); const full = (1 << h.length) - 1;
  const memo = new Map<string, boolean>();
  const go = (rem: number, seq: number, pure: number): boolean => {
    if (rem === 0) return seq >= 2 && pure >= 1;
    const key = rem + ':' + Math.min(seq, 2) + ':' + Math.min(pure, 1); if (memo.has(key)) return memo.get(key)!;
    const lb = rem & -rem; let ok = false;
    for (const m of melds) { if (!(m.mask & lb) || (m.mask & rem) !== m.mask) continue;
      if (go(rem ^ m.mask, seq + (m.kind === 'set' ? 0 : 1), pure + (m.kind === 'pure' ? 1 : 0))) { ok = true; break; } }
    memo.set(key, ok); return ok;
  };
  return go(full, 0, 0);
}

/** Loser's points, standard rule: if the hand has 2+ sequences with 1+ pure, only cards outside melds count;
 *  otherwise every card counts. Capped at 80 either way. */
export function refLoserPoints(h: C[], wild: string): number {
  const total = h.reduce((a, c) => a + val(c, wild), 0);
  const melds = allMelds(h, wild); const n = h.length; const full = (1 << n) - 1;
  // dp over mask of cards covered: best grouped points with (seq>=2 flag, pure flag)
  const best = new Map<string, number>();
  let bestGrouped = -1;
  const go = (rem: number, used: number, seq: number, pure: number, grouped: number) => {
    if (seq >= 2 && pure >= 1 && grouped > bestGrouped) bestGrouped = grouped;
    const key = used + ':' + Math.min(seq, 2) + ':' + Math.min(pure, 1); const prev = best.get(key);
    if (prev !== undefined && prev >= grouped) return; best.set(key, grouped);
    for (const m of melds) { if (m.mask & used) continue; go(rem, used | m.mask, seq + (m.kind === 'set' ? 0 : 1), pure + (m.kind === 'pure' ? 1 : 0), grouped + m.pts); }
  };
  go(full, 0, 0, 0, 0);
  if (bestGrouped < 0) return Math.min(80, total);
  return Math.min(80, total - bestGrouped);
}
