import { Room, Client, ServerError, Deferred } from '@colyseus/core';
import { r2, floor2 } from '../money';
import { registerChat } from '../chat';
import { ArraySchema } from '@colyseus/schema';
import { RummyState, RummyPlayerState, CardState } from './schema/RummyState';
import * as Engine from '../rummy/engine';
import { DeviceGuard } from '../deviceGuard';
import { getSupabase, authorizeJoin, holdFunds, releaseFunds, settleMatch, getPlatformSettings, Hold } from '../supabase';
import { newRoomCode } from '../roomCode';
import { testOverride, sanitizeName, clientIp, rateLimitOk } from '../roomOptions';

interface JoinOptions {
  name?: string;
  userId?: string;
  accessToken?: string; // verified server-side; every Rummy table here is real-money, so Pro is required.
  deviceId?: string; // per-install id (localStorage ludo_device_id); cash tables refuse two accounts from one device
}

interface CreateOptions {
  // true = private table joined by code only (see onCreate).
  private?: boolean;
  // true = free table: real players but no money (see RummyState.free).
  free?: boolean;
  mode?: 'points' | 'pool';
  playerCount?: number;
  pointValue?: number;
  poolLimit?: number;
  entryFee?: number;
  // Overridable so tests don't have to wait out real timers.
  drawTimeoutMs?: number;
  discardTimeoutMs?: number;
  handEndDelayMs?: number;
  reconnectGraceSeconds?: number;
  preStartGraceSeconds?: number;
}

// 10% platform fee on money actually changing hands, matching Ludo's cash
// tables exactly (LudoRoom.persistResult) — kept as one constant so both
// modes' payout math stays consistent and easy to retune together.
const PLATFORM_FEE_RATE = 0.1;

function cardToState(card: Engine.Card): CardState {
  const c = new CardState();
  c.id = card.id;
  c.rank = card.rank;
  c.suit = card.suit ?? '';
  return c;
}

export class RummyRoom extends Room<RummyState> {
  maxClients = 4;

  private mode: 'points' | 'pool' = 'points';
  private drawTimeoutMs = 20000;
  private discardTimeoutMs = 20000;
  private handEndDelayMs = 3000;
  private reconnectGraceSeconds = 120;
  // Waiting-room drops (e.g. app backgrounded to share the code) keep the seat + stake hold this long.
  private preStartGraceSeconds = 600;
  private heldSeats = new Set<string>();

  private drawTimer: any = null;
  private discardTimer: any = null;
  private handEndTimer: any = null;

  // Real per-player hands are deliberately never part of the synced
  // RummyState schema — every client's own WebSocket already sees the
  // whole schema, so a hand living there would leak straight to every
  // opponent. Kept here as private server state and delivered per-player
  // through a private 'hand' message instead (see sendHandTo).
  private hands: Engine.Card[][] = [];
  private deck: Engine.DeckState = { closedDeck: [], discardPile: [] };
  // Supabase auth user id per session, only populated for clients that pass
  // one at join time. Not part of the synced schema (opponents don't need it).
  private sessionUserIds: Record<string, string> = {};
  private devices = new DeviceGuard();
  private isFree = false;
  private feeRate: number | null = null;   // admin-editable; fixed when the table is first joined
  private startedAt = 0;
  private endReason = 'declare';
  // Reserved worst-case loss per session (see holdFunds in supabase.ts).
  private holds: Record<string, Hold> = {};

  onCreate(options: CreateOptions) {
    this.mode = options.mode === 'pool' ? 'pool' : 'points';
    const playerCount = [2, 4].includes(options.playerCount!) ? options.playerCount! : 4;
    this.maxClients = playerCount;
    // Private table (created via the lobby's "Create Room"): a short shareable
    // code as the roomId, and hidden from automatic matchmaking so joinOrCreate
    // never drops strangers into it — friends join it by code (joinById) only.
    if (options.private) {
      this.roomId = newRoomCode();
      this.setPrivate(true);
    }

    // Test-only timing overrides; ignored in production (see roomOptions.ts).
    this.drawTimeoutMs = testOverride(options.drawTimeoutMs, 20000);
    this.discardTimeoutMs = testOverride(options.discardTimeoutMs, 20000);
    this.handEndDelayMs = testOverride(options.handEndDelayMs, 3000);
    this.reconnectGraceSeconds = testOverride(options.reconnectGraceSeconds, 120);
    this.preStartGraceSeconds = testOverride(options.preStartGraceSeconds, 600);

    const state = new RummyState();
    state.mode = this.mode;
    state.playerCount = playerCount;
    this.isFree = !!options.free;
    state.free = this.isFree;
    // Unused-for-this-mode fields stay at a consistent default (0) so two
    // tables of the same mode+relevant-stake always share metadata shape —
    // filterBy(['mode','playerCount','pointValue','poolLimit','entryFee'])
    // in index.ts would otherwise never match two Points tables against
    // each other just because one had a stray non-zero poolLimit/entryFee.
    // Cash tables: dollar amounts come from the admin-managed list (rummy_cash_options); keep client values inside sane bounds.
    const clampCash = (v: number | undefined, dflt: number, lo: number, hi: number) =>
      this.isFree ? v ?? dflt : Math.min(hi, Math.max(lo, r2(Number.isFinite(Number(v)) ? Number(v) : dflt)));
    state.pointValue = this.mode === 'points' ? clampCash(options.pointValue, 1, 0.01, 5) : 0;
    // Only the standard pool sizes; anything else falls back to 101.
    state.poolLimit = this.mode === 'pool' ? (Engine.POOL_SIZES.includes(Number(options.poolLimit)) ? Number(options.poolLimit) : 101) : 0;
    state.entryFee = this.mode === 'pool' ? clampCash(options.entryFee, 100, 0.5, 100) : 0;

    for (let i = 0; i < playerCount; i++) {
      state.players.push(new RummyPlayerState());
      this.hands.push([]);
    }
    this.setState(state);
    this.setMetadata({
      mode: state.mode,
      playerCount,
      pointValue: state.pointValue,
      poolLimit: state.poolLimit,
      entryFee: state.entryFee,
      free: this.isFree,
    });

    // Waiting room -> board handoff: the old page's socket close can take ~10s to
    // reach us through Render's proxy (we'd only notice via ping timeout), and
    // until onLeave runs there is no reconnection window for the board to
    // resume into. So the client asks us to drop that connection ourselves —
    // terminate() closes the socket server-side at once, which runs the normal
    // unconsented onLeave -> allowReconnection path immediately.
    this.onMessage('handoff', (client) => (client as any).ref?.terminate?.());
    registerChat(this, (c) => this.state.players.find((p) => p.sessionId === c.sessionId));
    this.onMessage('draw', (client, message) => this.handleDraw(client, message));
    this.onMessage('discard', (client, message) => this.handleDiscard(client, message));
    this.onMessage('declare', (client, message) => this.handleDeclare(client, message));
    this.onMessage('drop', (client) => this.handleDrop(client));
  }

  /** Backstop: a bad message must never take the whole server (and every table on it) down. Colyseus routes any
   *  exception thrown by a handler or a room hook here instead of letting it crash the process. */
  onUncaughtException(err: Error, methodName: string) {
    console.error(`[${this.roomName}] ${methodName} threw (room ${this.roomId}); ignored:`, err?.message ?? err);
  }

  /** Per-IP join limit, checked before any database work. */
  onAuth(_client: Client, _options: unknown, request?: any) {
    if (!rateLimitOk('join:' + clientIp(request), 30)) throw new ServerError(4429, 'too_many_joins');
    return true;
  }

  async onJoin(client: Client, options: JoinOptions = {}) {
    // Same real-money ban check as LudoRoom.onJoin, checked before reserving
    // a slot so a banned user can never occupy a seat even briefly.
    const settings = await getPlatformSettings();
    if (this.feeRate === null) this.feeRate = settings.feeRate;
    if (settings.maintenance) throw new ServerError(4503, 'maintenance');
    if (!this.isFree && !settings.cashTables) throw new ServerError(4504, 'cash_tables_off');
    const check = await authorizeJoin(options, !this.isFree);
    if (!check.ok) {
      if (check.reason === 'banned') {
        client.leave();
        return;
      }
      // Distinct, non-retryable rejection the client turns into a message —
      // cash tables need a verified Pro member (see authorizeJoin).
      throw new ServerError(check.reason === 'pro_required' ? 4403 : 4401, check.reason);
    }
    const verifiedUserId = check.userId;
    // One seat per account per table (audit 2, finding 7). A pre-game seat of the same account that is only waiting for a
    // reconnect is handed over (its reconnect is cancelled and its hold released) so a player whose reconnect failed
    // isn't locked out; a connected seat means a second tab or a shared token, which is refused.
    // Two joins with the same account at the same moment: the second waits for nothing and is refused here, before
    // either reaches an await (the seat map below is only written after the hold is placed).
    if (verifiedUserId && this.joiningUsers.has(verifiedUserId)) throw new ServerError(4409, 'already_seated');
    if (verifiedUserId) this.joiningUsers.add(verifiedUserId);
    try {
      // Two accounts from one device can't sit at the same cash table (full review Dec 26, item 7).
      if (verifiedUserId && !this.isFree) await this.devices.check(verifiedUserId, options.deviceId);
      await this.joinSeat(client, options, check, verifiedUserId);
    } finally {
      if (verifiedUserId) { this.joiningUsers.delete(verifiedUserId); this.devices.done(verifiedUserId); }
    }
  }

  private async joinSeat(client: Client, options: JoinOptions, check: { userId?: string; displayName?: string }, verifiedUserId: string | undefined) {
    if (verifiedUserId) {
      const oldSid = Object.keys(this.sessionUserIds).find((sid) => this.sessionUserIds[sid] === verifiedUserId);
      if (oldSid) {
        const oldSeat = this.state.players.find((p) => p.sessionId === oldSid);
        const rec = this.pendingReconnects[oldSid];
        if (!this.state.started && oldSeat && !oldSeat.connected && rec) {
          rec.reject(new Error('replaced'));
          await this.leaveDone[oldSid];
        }
        if (Object.values(this.sessionUserIds).includes(verifiedUserId)) throw new ServerError(4409, 'already_seated');
      }
    }
    // A table that has started (or finished) takes no new players: a newcomer must never inherit a departed
    // player's seat, cards or tokens (and the departed player must not escape their stake that way).
    if (this.state.started || this.state.matchOver) throw new ServerError(4410, 'table_started');

    // Reserve the worst-case loss BEFORE touching any seat state (the await
    // would otherwise let two joins pick the same free slot): the entry fee for
    // Pool, 80 points x the point value for Points.
    let reservedHere = false;
    if (verifiedUserId) {
      const amount = this.holdAmount();
      if (amount > 0) {
        if (!(await holdFunds(verifiedUserId, amount))) {
          throw new ServerError(4402, 'insufficient_funds');
        }
        this.holds[client.sessionId] = { userId: verifiedUserId, amount };
        reservedHere = true;
      }
    }

    const slot = this.state.players.find((p) => !p.connected && !this.heldSeats.has(p.sessionId));
    if (!slot) {
      if (reservedHere) await this.releaseHold(client.sessionId);
      client.leave();
      return;
    }
    const seatIdx = this.state.players.indexOf(slot);
    slot.sessionId = client.sessionId;
    // A verified player's name comes from their profile; the client's name is only used for anonymous free play.
    slot.name = sanitizeName(check.displayName ?? options.name, `Player ${seatIdx + 1}`);
    slot.connected = true;
    if (verifiedUserId) { this.sessionUserIds[client.sessionId] = verifiedUserId; this.devices.seat(client.sessionId, verifiedUserId); }

    if (!this.startIfReady()) {
      const connected = this.state.players.filter((p) => p.connected).length;
      this.state.statusMessage = `Waiting for players… (${connected}/${this.state.players.length})`;
    }
  }

  /** Starts the match once every seat is connected (a join, or a waiting-room player coming back). */
  private startIfReady(): boolean {
    if (this.state.started || !this.state.players.every((p) => p.connected)) return false;
    this.state.started = true;
    // Explicit lock: Colyseus would otherwise re-open the room to matchmaking as soon as a player leaves.
    this.lock().catch(() => {});
    this.startedAt = Date.now();
    this.startNewHand();
    return true;
  }

  async onLeave(client: Client, consented: boolean) {
    const done = this.handleLeave(client, consented);
    this.leaveDone[client.sessionId] = done;
    await done;
  }

  private async handleLeave(client: Client, consented: boolean) {
    const player = this.state.players.find((p) => p.sessionId === client.sessionId);
    if (!player) return;
    const seatIdx = this.state.players.indexOf(player);

    player.connected = false;
    if (this.state.matchOver) return;

    if (!this.state.started) {
      const connected = this.state.players.filter((p) => p.connected).length;
      this.state.statusMessage = `Waiting for players… (${connected}/${this.state.players.length})`;
      if (!consented) {
        this.heldSeats.add(client.sessionId);
        try {
          const rec = this.allowReconnection(client, this.preStartGraceSeconds);
          this.pendingReconnects[client.sessionId] = rec;
          await rec;
          delete this.pendingReconnects[client.sessionId];
          this.heldSeats.delete(client.sessionId);
          player.connected = true;
          if (!this.startIfReady()) {
            const now = this.state.players.filter((p) => p.connected).length;
            this.state.statusMessage = `Waiting for players… (${now}/${this.state.players.length})`;
          }
          return;
        } catch { /* never came back (or replaced by a fresh join from the same account) */ }
        delete this.pendingReconnects[client.sessionId];
        this.heldSeats.delete(client.sessionId);
      }
      // Seat is empty again, so its reserved stake goes back to the player.
      await this.releaseHold(client.sessionId);
      delete this.sessionUserIds[client.sessionId];
      this.devices.free(client.sessionId);
      return;
    }

    if (consented) {
      this.leaveTable(seatIdx, `${player.name} left the game.`, 'forfeit');
      return;
    }

    this.state.statusMessage = `${player.name} disconnected — reconnecting…`;
    try {
      await this.allowReconnection(client, this.reconnectGraceSeconds);
    } catch {
      this.leaveTable(seatIdx, `${player.name} disconnected and never reconnected.`, 'timeout');
      return;
    }

    player.connected = true;
    if (player.left) return;
    this.state.statusMessage = `${player.name} reconnected.`;
    this.sendHandTo(seatIdx);
    if (this.state.currentPlayerIdx !== seatIdx) return;
    if (this.state.phase === 'draw') this.armDrawTimer(seatIdx);
    else if (this.state.phase === 'discard') this.armDiscardTimer(seatIdx);
  }

  // --- Leaving, dropping, missed turns -----------------------------------
  // Who is still playing the current hand: not eliminated (Pool), not dropped this hand, not gone from the table.
  private inHand(i: number): boolean {
    const p = this.state.players[i];
    return !!p && !p.eliminated && !p.dropped && !p.left;
  }

  private nextInHand(from: number): number {
    const n = this.state.players.length;
    for (let step = 1; step <= n; step++) {
      const i = (from + step) % n;
      if (this.inHand(i)) return i;
    }
    return -1;
  }

  /** A seat is gone for good (consented leave, or reconnect grace ran out). Points: it counts as a drop for this hand
   *  (first or middle). Pool: the player is eliminated (leaving a pool forfeits the entry). Play goes on for everyone
   *  else; when only one player is left in the hand, they win it. Counting only players still in the game fixes a
   *  Pool table that stayed stuck (and then crashed) when its last active players left while eliminated players
   *  were still watching (rules check, Dec 24 2026). */
  private leaveTable(seatIdx: number, reason: string, kind: 'forfeit' | 'timeout') {
    if (this.state.matchOver) return;
    const player = this.state.players[seatIdx]!;
    if (player.left) return;
    const wasInHand = this.inHand(seatIdx) && this.state.phase !== 'hand-over';
    player.left = true;
    this.endReason = kind;
    if (this.mode === 'pool') {
      player.eliminated = true;
      player.cumulative = Math.max(player.cumulative, this.state.poolLimit);
    }
    if (wasInHand) {
      this.dropPts[seatIdx] = Engine.dropPoints(this.mode, this.state.poolLimit, !!this.hasDrawn[seatIdx]);
      player.dropped = true;
    }
    this.state.statusMessage = reason;
    this.afterSeatOut(seatIdx);
  }

  private handleDrop(client: Client) {
    const playerIdx = this.state.players.findIndex((p) => p.sessionId === client.sessionId);
    if (playerIdx === -1 || this.state.matchOver) return;
    if (playerIdx !== this.state.currentPlayerIdx || this.state.phase !== 'draw' || !this.inHand(playerIdx)) return;
    this.missedTurns[playerIdx] = 0;
    this.applyDrop(playerIdx, !!this.hasDrawn[playerIdx], '');
  }

  /** Takes a seat out of the current hand with `points` charged for it (a drop, or 80 for an invalid declare). */
  private applyDrop(seatIdx: number, middle: boolean, why: string, points?: number) {
    const player = this.state.players[seatIdx]!;
    const pts = points ?? Engine.dropPoints(this.mode, this.state.poolLimit, middle);
    this.dropPts[seatIdx] = pts;
    player.dropped = true;
    this.state.statusMessage = why || `${player.name} dropped (${pts} points).`;
    this.afterSeatOut(seatIdx);
  }

  private afterSeatOut(seatIdx: number) {
    if (this.state.matchOver) return;
    if (this.state.phase === 'hand-over') {
      // Between Pool hands: the next deal (or the end of the match) is decided when the pause ends.
      if (this.mode === 'pool' && Engine.isPoolOver(this.poolPlayersFromState())) {
        this.handEndTimer?.clear();
        this.finishHandPool([], undefined, true);
      }
      return;
    }
    const left = this.state.players.map((_, i) => i).filter((i) => this.inHand(i));
    if (left.length === 1) {
      this.finishHand({ winnerIdx: left[0]!, lastStanding: true });
      return;
    }
    if (left.length === 0) {
      // Nobody left in this hand (cannot happen with 2+ seats, as the last one standing wins above). Fail safe.
      this.clearTimers();
      this.state.matchOver = true;
      return;
    }
    if (this.state.currentPlayerIdx === seatIdx) {
      this.clearTimers();
      this.endTurn(seatIdx);
      const nextIdx = this.nextInHand(seatIdx);
      this.state.currentPlayerIdx = nextIdx;
      this.state.phase = 'draw';
      this.armDrawTimer(nextIdx);
    }
  }

  // Missed-turn tracking: a turn where a timer acted and the player did nothing themselves counts as missed. On the
  // 3rd missed turn in a row the player is dropped (middle drop) when their next turn's draw timer runs out, so a table
  // can no longer keep going forever with nobody playing (rules check, Dec 24 2026).
  static readonly MAX_MISSED_TURNS = 3;
  private missedTurns: number[] = [];
  private hasDrawn: boolean[] = [];
  private dropPts: number[] = [];
  private timerActedThisTurn = false;
  private playerActedThisTurn = false;

  /** Books the turn that `seatIdx` just finished for the missed-turn count. */
  private endTurn(seatIdx: number) {
    if (this.playerActedThisTurn) this.missedTurns[seatIdx] = 0;
    else if (this.timerActedThisTurn) this.missedTurns[seatIdx] = (this.missedTurns[seatIdx] ?? 0) + 1;
    this.timerActedThisTurn = false;
    this.playerActedThisTurn = false;
  }

  // --- Hand lifecycle -----------------------------------------------------

  private startNewHand() {
    const playerCount = this.state.players.length;
    // Only seats still in the match get cards (eliminated Pool players and players who left get none).
    const seats = this.state.players.map((_, i) => i).filter((i) => !this.state.players[i]!.eliminated && !this.state.players[i]!.left);
    const deal = Engine.dealNewRound(seats.length);

    this.hands = this.state.players.map(() => []);
    seats.forEach((seat, k) => (this.hands[seat] = deal.hands[k]!));
    this.deck = { closedDeck: deal.closedDeck, discardPile: deal.discardPile };
    this.hasDrawn = this.state.players.map(() => false);
    this.dropPts = this.state.players.map(() => 0);
    this.timerActedThisTurn = false;
    this.playerActedThisTurn = false;

    this.state.handNumber++;
    this.state.wildRank = deal.wildRank;
    this.syncDeckCounts();
    this.state.lastHandWinnerIdx = -1;
    this.state.lastHandInvalidDeclareBy = -1;
    this.state.lastHandLastStanding = false;
    this.state.lastHandPoints = new ArraySchema<number>();

    this.state.players.forEach((p, i) => {
      p.dropped = false;
      p.handCount = this.hands[i]!.length;
    });

    const startIdx = this.mode === 'pool' ? this.nextInHand(this.state.currentPlayerIdx) : 0;
    this.state.currentPlayerIdx = startIdx;
    this.state.phase = 'draw';
    const starter = this.state.players[startIdx]!;
    this.state.statusMessage = `${starter.name}'s turn — draw a card.`;

    this.state.players.forEach((_, i) => this.sendHandTo(i));
    this.armDrawTimer(startIdx);
  }

  private sendHandTo(seatIdx: number) {
    const player = this.state.players[seatIdx];
    if (!player || !player.connected) return;
    const client = this.clients.find((c) => c.sessionId === player.sessionId);
    if (!client) return;
    client.send('hand', { cards: this.hands[seatIdx] ?? [] });
  }

  private syncDeckCounts() {
    this.state.closedDeckCount = this.deck.closedDeck.length;
    this.state.discardPileCount = this.deck.discardPile.length;
    const top = this.deck.discardPile[this.deck.discardPile.length - 1];
    this.state.discardTop = top ? cardToState(top) : new CardState();
  }

  private handleDraw(client: Client, message: { source?: 'closed' | 'discard' }) {
    const playerIdx = this.state.players.findIndex((p) => p.sessionId === client.sessionId);
    if (playerIdx === -1 || this.state.matchOver) return;
    if (playerIdx !== this.state.currentPlayerIdx || this.state.phase !== 'draw') return;
    this.playerActedThisTurn = true;
    this.applyDraw(playerIdx, message?.source === 'discard' ? 'discard' : 'closed');
  }

  private applyDraw(playerIdx: number, source: 'closed' | 'discard') {
    Engine.ensureClosedDeckNotEmpty(this.deck);
    let card: Engine.Card | undefined;
    if (source === 'discard' && this.deck.discardPile.length > 0) {
      card = this.deck.discardPile.pop();
    } else if (this.deck.closedDeck.length > 0) {
      card = this.deck.closedDeck.pop();
    }
    // Both piles empty is impossible mid-game (see ensureClosedDeckNotEmpty's
    // invariant note in the client engine this was ported from) — this guard
    // exists only so a freak edge case no-ops instead of crashing the room.
    if (!card) return;

    this.hands[playerIdx]!.push(card);
    this.hasDrawn[playerIdx] = true;
    const player = this.state.players[playerIdx]!;
    player.handCount = this.hands[playerIdx]!.length;
    this.syncDeckCounts();

    this.drawTimer?.clear();
    this.state.phase = 'discard';
    this.state.statusMessage = `${player.name} drew a card — choose to discard or declare.`;
    this.sendHandTo(playerIdx);
    this.armDiscardTimer(playerIdx);
  }

  private handleDiscard(client: Client, message: { cardId?: string }) {
    const playerIdx = this.state.players.findIndex((p) => p.sessionId === client.sessionId);
    if (playerIdx === -1 || this.state.matchOver) return;
    if (playerIdx !== this.state.currentPlayerIdx || this.state.phase !== 'discard') return;
    if (typeof message?.cardId !== 'string') return;
    this.playerActedThisTurn = true;
    this.applyDiscard(playerIdx, message.cardId);
  }

  private applyDiscard(playerIdx: number, cardId: string) {
    const hand = this.hands[playerIdx]!;
    const idx = hand.findIndex((c) => c.id === cardId);
    if (idx === -1) return;
    const [card] = hand.splice(idx, 1);
    this.deck.discardPile.push(card!);

    const player = this.state.players[playerIdx]!;
    player.handCount = hand.length;
    this.syncDeckCounts();
    this.discardTimer?.clear();
    this.sendHandTo(playerIdx);

    this.endTurn(playerIdx);
    const nextIdx = this.nextInHand(playerIdx);
    this.state.currentPlayerIdx = nextIdx;
    this.state.phase = 'draw';
    this.state.statusMessage = `${this.state.players[nextIdx]!.name}'s turn — draw a card.`;
    this.armDrawTimer(nextIdx);
  }

  private handleDeclare(client: Client, message: { cardId?: string }) {
    const playerIdx = this.state.players.findIndex((p) => p.sessionId === client.sessionId);
    if (playerIdx === -1 || this.state.matchOver) return;
    if (playerIdx !== this.state.currentPlayerIdx || this.state.phase !== 'discard') return;
    if (typeof message?.cardId !== 'string') return;

    const hand = this.hands[playerIdx]!;
    const idx = hand.findIndex((c) => c.id === message.cardId);
    if (idx === -1) return;
    const [setAside] = hand.splice(idx, 1);
    this.state.players[playerIdx]!.handCount = hand.length;
    const hand13 = hand; // remaining 13 cards, still this.hands[playerIdx] by reference

    this.discardTimer?.clear();
    // The set-aside card goes to the discard pile either way, same as a
    // normal discard — opponents seeing what a declare attempt gave up is
    // part of a real table, valid or not.
    this.deck.discardPile.push(setAside!);
    this.syncDeckCounts();

    this.playerActedThisTurn = true;
    this.missedTurns[playerIdx] = 0;
    if (Engine.isValidDeclare(hand13, this.state.wildRank)) {
      this.finishHand({ winnerIdx: playerIdx });
    } else {
      // Standard rule: a wrong show costs the declarer 80 points and takes them out of the hand; everyone else keeps
      // playing (with 2 players that means the other player wins the hand at once).
      const who = this.state.players[playerIdx]!.name;
      this.applyDrop(playerIdx, true, `${who} declared invalidly and takes the ${Engine.MAX_PENALTY}-point penalty.`, Engine.MAX_PENALTY);
    }
  }

  private finishHand(result: { winnerIdx?: number; invalidDeclareBy?: number; lastStanding?: boolean }) {
    this.clearTimers();
    const playerCount = this.state.players.length;
    const points: number[] = new Array(playerCount).fill(0);

    if (result.invalidDeclareBy !== undefined) {
      points[result.invalidDeclareBy] = Engine.MAX_PENALTY;
      this.endReason = 'invalid_declare';
      this.state.lastHandInvalidDeclareBy = result.invalidDeclareBy;
      const who = this.state.players[result.invalidDeclareBy]!.name;
      this.state.statusMessage = `${who} declared invalidly and takes the ${Engine.MAX_PENALTY}-point penalty.`;
    } else {
      const winnerIdx = result.winnerIdx!;
      for (let i = 0; i < playerCount; i++) {
        if (i === winnerIdx) continue;
        const p = this.state.players[i]!;
        if (p.eliminated && this.mode === 'pool' && !p.dropped) continue; // not in this hand
        points[i] = p.dropped ? this.dropPts[i] ?? 0 : Engine.computeBestGrouping(this.hands[i]!, this.state.wildRank).deadwood;
      }
      this.state.lastHandWinnerIdx = winnerIdx;
      this.state.lastHandLastStanding = !!result.lastStanding;
      const who = this.state.players[winnerIdx]!.name;
      this.state.statusMessage = result.lastStanding ? `${who} wins this hand — everyone else is out of it.` : `${who} declares and wins this hand.`;
    }

    this.state.lastHandPoints = new ArraySchema<number>();
    points.forEach((p) => this.state.lastHandPoints.push(p));
    this.state.phase = 'hand-over';

    // An invalid declare has no winnerIdx at all — the declarer just eats
    // the flat penalty and everyone else scores 0, so there's no single
    // "winner" to pay in Points mode. Both finishHandPoints/finishHandPool
    // handle that shape via `points` and an optional/undefined winnerIdx
    // rather than needing one unconditionally.
    if (this.mode === 'points') {
      this.finishHandPoints(points, result.winnerIdx);
    } else {
      this.finishHandPool(points, result.winnerIdx, false);
    }
  }

  /** Points mode is always a single-hand match: whoever isn't the winner
   *  pays their points × the table's point value directly into the
   *  winner's payout, minus the same 10% platform fee every other real-
   *  money table in this app takes. An invalid declare has no `winnerIdx`
   *  at all — the declarer just eats the flat penalty, and this settles
   *  as an entirely separate case (nobody "wins" money; the platform takes
   *  no fee either, since nothing was actually contested). */
  private finishHandPoints(points: number[], winnerIdx: number | undefined) {
    this.state.matchOver = true;
    if (winnerIdx === undefined) {
      // Invalid declare: the declarer pays the flat penalty to the others (see persistPointsMatch).
      this.settling = this.persistPointsMatch(points, null).catch((err) => console.error('[rummy] persistPointsMatch failed:', err));
      return;
    }
    this.settling = this.persistPointsMatch(points, winnerIdx).catch((err) => console.error('[rummy] persistPointsMatch failed:', err));
  }

  /** Pool mode folds this hand's points into each player's running total,
   *  eliminating anyone who reaches/crosses the cap, then either deals the
   *  next hand (after a short pause so the result is readable) or, once
   *  exactly one player is left active, settles the whole match. */
  private finishHandPool(points: number[], _winnerIdx: number | undefined, alreadyForfeited: boolean) {
    if (!alreadyForfeited) {
      const before = this.poolPlayersFromState();
      const eliminatedBefore = before.map((p) => p.eliminated);
      const handPoints = points.map((pts, i) => (eliminatedBefore[i] ? 0 : pts));
      const after = Engine.applyPoolHandResult(before, handPoints, this.state.poolLimit);
      after.forEach((p, i) => {
        this.state.players[i]!.cumulative = p.cumulative;
        this.state.players[i]!.eliminated = p.eliminated;
      });
    }

    if (Engine.isPoolOver(this.poolPlayersFromState())) {
      this.state.matchOver = true;
      const survivor = Engine.activePoolPlayers(this.poolPlayersFromState())[0];
      this.clearTimers();
      if (!survivor) { console.error('[rummy] pool over with no survivor; holds will be refunded'); return; }
      this.settling = this.persistPoolMatch(survivor.idx).catch((err) => console.error('[rummy] persistPoolMatch failed:', err));
      return;
    }

    this.handEndTimer?.clear();
    this.handEndTimer = this.clock.setTimeout(() => {
      this.handEndTimer = null;
      if (this.state.matchOver) return;
      this.startNewHand();
    }, this.handEndDelayMs);
  }

  private poolPlayersFromState(): Engine.PoolPlayer[] {
    return this.state.players.map((p, i) => ({ idx: i, name: p.name, cumulative: p.cumulative, eliminated: p.eliminated }));
  }

  // --- Timers (auto-draw / auto-discard if a player leaves the table idle) --

  private armDrawTimer(playerIdx: number) {
    this.drawTimer?.clear();
    this.startTurnCountdown(this.drawTimeoutMs);
    this.drawTimer = this.clock.setTimeout(() => {
      if (this.state.matchOver) return;
      if (this.state.currentPlayerIdx !== playerIdx || this.state.phase !== 'draw') return;
      if ((this.missedTurns[playerIdx] ?? 0) >= RummyRoom.MAX_MISSED_TURNS - 1) {
        // 3rd missed turn in a row: dropped from this hand (middle drop) instead of being auto-played again.
        this.missedTurns[playerIdx] = 0;
        const who = this.state.players[playerIdx]!.name;
        this.applyDrop(playerIdx, true, `${who} missed ${RummyRoom.MAX_MISSED_TURNS} turns in a row and is dropped.`);
        return;
      }
      this.timerActedThisTurn = true;
      this.applyDraw(playerIdx, 'closed');
    }, this.drawTimeoutMs);
  }

  private armDiscardTimer(playerIdx: number) {
    this.discardTimer?.clear();
    this.startTurnCountdown(this.discardTimeoutMs);
    this.discardTimer = this.clock.setTimeout(() => {
      if (this.state.matchOver) return;
      if (this.state.currentPlayerIdx !== playerIdx || this.state.phase !== 'discard') return;
      // Simplest always-legal auto-action: discard whatever was just drawn
      // (the last card in hand), rather than trying to pick a "smart"
      // discard server-side — this only fires when a player has gone idle,
      // so keeping the table moving matters far more than optimizing their
      // discard for them.
      this.timerActedThisTurn = true;
      const hand = this.hands[playerIdx]!;
      const lastCard = hand[hand.length - 1];
      if (lastCard) this.applyDiscard(playerIdx, lastCard.id);
    }, this.discardTimeoutMs);
  }

  private startTurnCountdown(timeoutMs: number) {
    this.state.turnSeq++;
    this.state.turnTimeoutMs = timeoutMs;
  }

  private clearTimers() {
    this.drawTimer?.clear();
    this.discardTimer?.clear();
    this.handEndTimer?.clear();
  }

  // --- Persistence ------------------------------------------------------

  /** Worst-case loss for this table: Pool = entry fee; Points = 80 points x value. */
  private holdAmount(): number {
    if (this.isFree) return 0; // free tables never reserve or move money
    return this.state.mode === 'pool' ? this.state.entryFee : r2(this.state.pointValue * Engine.MAX_PENALTY);
  }

  private async releaseHold(sessionId: string) {
    const hold = this.holds[sessionId];
    if (!hold) return;
    delete this.holds[sessionId];
    await releaseFunds(hold.userId, hold.amount);
  }

  /** Anything still reserved when the room goes away (match never settled) is refunded. */
  async onDispose() {
    if (this.settling) await this.settling; // never release holds while a settlement is still running (audit 2, finding 1)
    await Promise.all(Object.keys(this.holds).map((sid) => this.releaseHold(sid)));
  }

  private settling: Promise<void> | null = null;
  private pendingReconnects: Record<string, Deferred<Client>> = {};
  private leaveDone: Record<string, Promise<void>> = {};
  private joiningUsers = new Set<string>();

  /** Settle every seat in one atomic database call; holds are only forgotten once it succeeded. */
  private async settleAll(userIds: string[], payouts: number[], matchId: string) {
    const sids = this.state.players.map((p) => p.sessionId);
    const rows = sids.map((sid, i) => ({ userId: userIds[i]!, delta: payouts[i]!, release: this.holds[sid]?.amount ?? 0 }));
    if (await settleMatch(rows, 'rummy_match', matchId)) {
      sids.forEach((sid) => delete this.holds[sid]);
    } else {
      await getSupabase()?.from('rummy_matches').update({ status: 'settle_failed' }).eq('id', matchId);
    }
  }

  /** winnerIdx === null means an invalid declare: the declarer pays the
   *  flat penalty, split among the other players (minus the platform fee). */
  private async persistPointsMatch(points: number[], winnerIdx: number | null) {
    if (this.isFree) return; // no money, no wallet settlement
    const supabase = getSupabase();
    if (!supabase) return;

    const players = this.state.players;
    const userIds = players.map((p) => this.sessionUserIds[p.sessionId]);
    if (userIds.some((id) => !id)) {
      console.warn('[rummy] skipping points-match persistence: not every player had an auth userId');
      return;
    }

    const pointValue = this.state.pointValue;
    let payouts: number[];
    // An invalid declare used to move no money at all, which let a player who was about to lose
    // end the hand for free (and contradicted the "-80 pts" loss the result popup shows). Now the declarer
    // pays the flat 80-point penalty, split equally among the other players, after the usual fee.
    const declarer = winnerIdx === null ? this.state.lastHandInvalidDeclareBy : -1;
    let invalidFee = 0;
    if (winnerIdx === null) {
      const owed = r2(Engine.MAX_PENALTY * pointValue);
      const others = players.length - 1;
      const share = floor2(owed / others);
      const feeEach = r2(share * (this.feeRate ?? PLATFORM_FEE_RATE));
      payouts = players.map((_, i) => (i === declarer ? -owed : r2(share - feeEach)));
      invalidFee = r2(owed - payouts.reduce((s, v, i) => (i === declarer ? s : s + v), 0));
    } else {
      const totalOwed = r2(points.reduce((s, pts, i) => (i === winnerIdx ? s : s + r2(pts * pointValue)), 0));
      const fee = r2(totalOwed * (this.feeRate ?? PLATFORM_FEE_RATE));
      const winnerPayout = r2(totalOwed - fee);
      payouts = points.map((pts, i) => (i === winnerIdx ? winnerPayout : -r2(pts * pointValue)));
    }

    const { data: match, error: matchErr } = await supabase
      .from('rummy_matches')
      .insert({
        mode: 'points',
        player_count: players.length,
        point_value: pointValue,
        status: 'finished',
        winner_id: winnerIdx === null ? (players.length === 2 ? userIds[1 - declarer] : null) : userIds[winnerIdx],
        finished_at: new Date().toISOString(),
        end_reason: this.endReason,
        duration_s: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : null,
        fee_amount: winnerIdx === null ? invalidFee : r2(payouts.filter((_, k) => k !== winnerIdx).reduce((s, v) => s + -v, 0) * (this.feeRate ?? PLATFORM_FEE_RATE)),
      })
      .select('id')
      .single();
    if (matchErr || !match) {
      console.error('[rummy] failed to insert rummy_matches row:', matchErr);
      return;
    }

    const rows = players.map((p, i) => ({
      match_id: match.id,
      user_id: userIds[i],
      seat_idx: i,
      result: winnerIdx === null ? (i === declarer ? 'lose' : 'win') : i === winnerIdx ? 'win' : 'lose',
      points: points[i],
      payout: payouts[i],
    }));
    const { error: playersErr } = await supabase.from('rummy_match_players').insert(rows);
    if (playersErr) console.error('[rummy] failed to insert rummy_match_players rows:', playersErr);

    // Even a 0 payout still has to release the seat's reservation.
    await this.settleAll(userIds as string[], payouts, match.id);
  }

  private async persistPoolMatch(survivorIdx: number) {
    if (this.isFree) return; // no money, no wallet settlement
    const supabase = getSupabase();
    if (!supabase) return;

    const players = this.state.players;
    const userIds = players.map((p) => this.sessionUserIds[p.sessionId]);
    if (userIds.some((id) => !id)) {
      console.warn('[rummy] skipping pool-match persistence: not every player had an auth userId');
      return;
    }

    const entryFee = this.state.entryFee;
    const pot = r2(entryFee * players.length);
    const fee = r2(pot * (this.feeRate ?? PLATFORM_FEE_RATE));
    const payout = r2(pot - fee);
    // No upfront debit ever happened (see the module-level note on
    // settlement timing) — the whole match settles in one deferred delta
    // per player here, same as LudoRoom.persistResult: survivor nets
    // payout-minus-their-own-entry, everyone else nets -entryFee.
    const payouts = players.map((_, i) => (i === survivorIdx ? r2(payout - entryFee) : -entryFee));

    const { data: match, error: matchErr } = await supabase
      .from('rummy_matches')
      .insert({
        mode: 'pool',
        player_count: players.length,
        pool_limit: this.state.poolLimit,
        entry_fee: entryFee,
        status: 'finished',
        winner_id: userIds[survivorIdx],
        finished_at: new Date().toISOString(),
        end_reason: this.endReason,
        duration_s: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : null,
        fee_amount: fee,
      })
      .select('id')
      .single();
    if (matchErr || !match) {
      console.error('[rummy] failed to insert rummy_matches row:', matchErr);
      return;
    }

    const rows = players.map((p, i) => ({
      match_id: match.id,
      user_id: userIds[i],
      seat_idx: i,
      result: i === survivorIdx ? 'win' : 'lose',
      points: p.cumulative,
      payout: payouts[i],
    }));
    const { error: playersErr } = await supabase.from('rummy_match_players').insert(rows);
    if (playersErr) console.error('[rummy] failed to insert rummy_match_players rows:', playersErr);

    await this.settleAll(userIds as string[], payouts, match.id);
  }
}
