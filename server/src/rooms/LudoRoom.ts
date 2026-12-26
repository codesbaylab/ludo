import { Room, Client, ServerError, Deferred } from '@colyseus/core';
import { r2 } from '../money';
import { registerChat } from '../chat';
import { randomInt } from 'crypto';
import { LudoState, PlayerState, TokenState } from './schema/LudoState';
import {
  Color,
  TURN_ORDER,
  FINISHED_POS,
  absoluteRingIndex,
  isSafeAbsoluteIndex,
  movableTokenIndices,
} from '../rules';
import { DeviceGuard } from '../deviceGuard';
import { getSupabase, authorizeJoin, holdFunds, releaseFunds, settleMatch, getPlatformSettings, recordDiceCounts, recordMatchRolls, Hold } from '../supabase';
import { newRoomCode } from '../roomCode';
import { testOverride, sanitizeName, clientIp, rateLimitOk } from '../roomOptions';
import { BOT_NAMES, chooseBotToken } from '../bot';

interface JoinOptions {
  name?: string;
  userId?: string; // Supabase auth user id, once Phase C wires client auth. Optional for now.
  accessToken?: string; // Supabase access token — required (and verified) for any stake > 0 table.
  deviceId?: string; // per-install id (localStorage ludo_device_id); cash tables refuse two accounts from one device
}

interface CreateOptions {
  // true = private table joined by code only (see onCreate).
  private?: boolean;
  // Free table where the other seats are computer players (the lobby's "Play vs Computer").
  bots?: boolean;
  // Overridable so tests don't wait through the bots' "thinking" pauses.
  botDelayMs?: number;
  stake?: number;
  // 2 or 4; defaults to 4 (a full table) when omitted or out of range.
  playerCount?: number;
  // Overridable so the automated smoke test doesn't have to wait 15s per turn.
  rollTimeoutMs?: number;
  selectTimeoutMs?: number;
  // How long a disconnected player's seat stays reserved for a reconnect,
  // in seconds. Overridable so tests don't have to wait a full minute.
  reconnectGraceSeconds?: number;
  preStartGraceSeconds?: number;
  // Overridable so tests don't have to wait through the pause below.
  turnPassDelayMs?: number;
}

// Which colors play at a smaller table, chosen for board balance rather
// than arbitrarily: yellow/red sit at opposite corners of the ring (same
// gap as green/blue), matching the classic 2-player Ludo variant.
const COLORS_BY_PLAYER_COUNT: Record<number, Color[]> = {
  2: ['yellow', 'red'],
  4: TURN_ORDER,
};

// Allowed stake range for a (custom) cash table, in dollars (cent precision).
export const MIN_STAKE = 0.25;
export const MAX_STAKE = 50;

export class LudoRoom extends Room<LudoState> {
  maxClients = 4;

  private rollTimeoutMs = 15000;
  private selectTimeoutMs = 15000;
  private reconnectGraceSeconds = 180;
  // Pre-game (waiting room) drops keep the seat much longer: a host who switches to WhatsApp to share the room code
  // gets their socket killed by the phone OS and must find the same seat when they come back.
  private preStartGraceSeconds = 600;
  private heldSeats = new Set<string>(); // seats held for a dropped waiting-room player; a newcomer must not take them
  // Colyseus batches every schema mutation made within one JS tick into a
  // single patch — so a resolveRoll() that sets diceValue/statusMessage and
  // then calls passTurn() synchronously (same tick) never actually shows
  // clients the roll: passTurn() overwrites statusMessage with "<next>'s
  // turn." before either value is ever broadcast, and currentPlayerIdx
  // flips in that same patch. A player watching this (most visibly the
  // idle-timeout auto-roll, but a manual roll with no valid move hits the
  // exact same path) sees the turn jump to the other player with no visible
  // "you rolled a 4, no valid moves" beat — looks like the dice never
  // rolled at all. This delay lets the roll's own patch reach clients (and
  // revealDice's animation start) before the turn actually passes.
  private turnPassDelayMs = 1200;
  private rollTimer: any = null;
  private selectTimer: any = null;
  private passTurnTimer: any = null;
  // Supabase auth user id per session, only populated for clients that pass
  // one at join time. Not part of the synced schema (opponents don't need it).
  private sessionUserIds: Record<string, string> = {};
  private devices = new DeviceGuard();
  // Reserved stake per session (see holdFunds). Entries are removed as they're released/settled.
  private holds: Record<string, Hold> = {};
  // Admin-editable fee, read when the table is first joined so a running match keeps the fee it started with.
  private feeRate: number | null = null;
  private startedAt = 0;
  private diceCounts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
  // Every roll in order, per seat, so a dispute ("I never got a 6") can be settled from stored data.
  private rollLog: number[][] = [];
  private diceFlushed = false;
  // vs-Computer table: seats other than the human's are bots driven by the server.
  private botSeats = new Set<number>();
  private botTimer: any = null;
  private botRollDelayMs = 1500;
  private botPickDelayMs = 1200;

  onCreate(options: CreateOptions) {
    // Test-only timing overrides; ignored in production (see roomOptions.ts).
    this.rollTimeoutMs = testOverride(options.rollTimeoutMs, 15000);
    this.selectTimeoutMs = testOverride(options.selectTimeoutMs, 15000);
    this.reconnectGraceSeconds = testOverride(options.reconnectGraceSeconds, 180);
    this.preStartGraceSeconds = testOverride(options.preStartGraceSeconds, 600);
    this.turnPassDelayMs = testOverride(options.turnPassDelayMs, 1200);

    const playerCount = COLORS_BY_PLAYER_COUNT[options.playerCount!] ? options.playerCount! : 4;
    this.maxClients = playerCount;
    // Private table (created via the lobby's "Create Room"): a short shareable
    // code as the roomId, and hidden from automatic matchmaking so joinOrCreate
    // never drops strangers into it — friends join it by code (joinById) only.
    const botDelayMs = testOverride<number | undefined>(options.botDelayMs, undefined);
    if (botDelayMs !== undefined) { this.botRollDelayMs = botDelayMs; this.botPickDelayMs = botDelayMs; }
    if (options.bots) {
      // Bot tables are free, unrecorded and invite-only (nobody else may be seated).
      options.private = true;
      options.stake = 0;
      this.diceFlushed = true; // keep bot rolls out of the dice-fairness stats
    }
    if (options.private) {
      this.roomId = newRoomCode();
      this.setPrivate(true);
    }

    const state = new LudoState();
    // Custom cash rooms: dollars with cents, within a sane range. (Pro is enforced for
    // the creator in onJoin like any cash table; guests joining by code are checked there too.)
    const rawStake = r2(Number(options.stake ?? 0));
    state.stake = !Number.isFinite(rawStake) || rawStake <= 0 ? 0 : Math.min(MAX_STAKE, Math.max(MIN_STAKE, rawStake));
    COLORS_BY_PLAYER_COUNT[playerCount]!.forEach((color) => {
      const player = new PlayerState();
      player.color = color;
      for (let i = 0; i < 4; i++) player.tokens.push(new TokenState());
      state.players.push(player);
    });
    if (options.bots) {
      // Seat 0 is the human; every other seat is a connected bot from the start.
      state.players.forEach((p, i) => {
        if (i === 0) return;
        p.sessionId = `bot-${i}`;
        p.name = BOT_NAMES[i - 1] ?? `Bot ${i}`;
        p.connected = true;
        this.botSeats.add(i);
      });
    }
    this.setState(state);
    // Read by filterBy(['playerCount', 'stake']) in index.ts so joinOrCreate
    // only matches players who asked for the same table size and stake.
    this.setMetadata({ playerCount, stake: state.stake });

    // Waiting room -> board handoff: the old page's socket close can take ~10s to
    // reach us through Render's proxy (we'd only notice via ping timeout), and
    // until onLeave runs there is no reconnection window for the board to
    // resume into. So the client asks us to drop that connection ourselves —
    // terminate() closes the socket server-side at once, which runs the normal
    // unconsented onLeave -> allowReconnection path immediately.
    this.onMessage('handoff', (client) => (client as any).ref?.terminate?.());
    registerChat(this, (c) => this.state.players.find((p) => p.sessionId === c.sessionId));
    this.onMessage('roll', (client) => this.handleRoll(client));
    this.onMessage('selectToken', (client, message) => this.handleSelectToken(client, message));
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
    // Checked before reserving a slot — a banned user must never occupy a
    // seat (even briefly), since the rest of onJoin assumes a reserved slot
    // is a real, playing participant. Real-money stakes are on the line, so
    // this is enforced here (the authoritative room), not just by hiding
    // the "Play" buttons client-side.
    const settings = await getPlatformSettings();
    if (this.feeRate === null) this.feeRate = settings.feeRate;
    // Admin switches: maintenance blocks every new join; cash tables off blocks stake > 0 tables.
    if (settings.maintenance) throw new ServerError(4503, 'maintenance');
    if (this.state.stake > 0 && !settings.cashTables) throw new ServerError(4504, 'cash_tables_off');
    const check = await authorizeJoin(options, this.state.stake > 0);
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
      if (verifiedUserId && this.state.stake > 0) await this.devices.check(verifiedUserId, options.deviceId);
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
    if (this.state.started || this.state.gameOver) throw new ServerError(4410, 'table_started');

    // Reserve the stake BEFORE touching any seat state (the await below would
    // otherwise let two joins pick the same free slot).
    let reservedHere = false;
    if (this.state.stake > 0 && verifiedUserId) {
      if (!(await holdFunds(verifiedUserId, this.state.stake))) {
        throw new ServerError(4402, 'insufficient_funds');
      }
      this.holds[client.sessionId] = { userId: verifiedUserId, amount: this.state.stake };
      reservedHere = true;
    }

    const slot = this.state.players.find((p) => !p.connected && !this.heldSeats.has(p.sessionId));
    if (!slot) {
      if (reservedHere) await this.releaseHold(client.sessionId);
      client.leave();
      return;
    }
    slot.sessionId = client.sessionId;
    // A verified player's name comes from their profile; the client's name is only used for anonymous free play.
    slot.name = sanitizeName(check.displayName ?? options.name, `Player ${this.state.players.indexOf(slot) + 1}`);
    slot.connected = true;
    if (verifiedUserId) { this.sessionUserIds[client.sessionId] = verifiedUserId; this.devices.seat(client.sessionId, verifiedUserId); }

    if (!this.startIfReady()) {
      const connected = this.state.players.filter((p) => p.connected).length;
      this.state.statusMessage = `Waiting for players… (${connected}/${this.state.players.length})`;
    }
  }

  /** Starts the game once every seat is connected (a join, or a waiting-room player coming back). */
  private startIfReady(): boolean {
    if (this.state.started || !this.state.players.every((p) => p.connected)) return false;
    this.state.started = true;
    // Explicit lock: Colyseus would otherwise re-open the room to matchmaking as soon as a player leaves.
    this.lock().catch(() => {});
    this.startedAt = Date.now();
    this.state.statusMessage = `${this.state.players[0]!.name}'s turn.`;
    this.armRollTimer(0);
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

    player.connected = false;
    if (this.state.gameOver) return;

    if (!this.state.started) {
      // Still filling the table pre-game — no turn order or timers exist
      // yet, so there's nothing to skip and no forfeit-win to apply.
      const connected = this.state.players.filter((p) => p.connected).length;
      this.state.statusMessage = `Waiting for players… (${connected}/${this.state.players.length})`;
      if (!consented) {
        // Dropped socket (backgrounded app, flaky network): keep the seat and the stake hold for a while.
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
      // Explicit client.leave() — not a dropped connection, don't wait for
      // one. sessionUserIds is intentionally NOT cleared: harmless to keep,
      // and client.sessionId survives a (now moot, for a consented leave)
      // reconnect either way.
      const reason = `${player.name} left the game.`;
      this.state.statusMessage = reason;
      if (this.botSeats.size > 0) { this.clearTimers(); this.recordBotGame('quit').catch(() => {}); return; } // room disposes itself once empty
      this.markOut(this.state.players.indexOf(player), reason, 'forfeit');
      return;
    }

    this.state.statusMessage = `${player.name} disconnected — reconnecting…`;
    try {
      await this.allowReconnection(client, this.reconnectGraceSeconds);
    } catch {
      // Grace period expired without a reconnect — they're gone for good.
      const reason = `${player.name} disconnected and never reconnected.`;
      this.state.statusMessage = reason;
      if (this.botSeats.size > 0) { this.clearTimers(); this.recordBotGame('quit').catch(() => {}); return; }
      this.markOut(this.state.players.indexOf(player), reason, 'timeout');
      return;
    }

    // Reconnected within the grace window. The rest of the table was never
    // paused waiting for this (see checkForfeitWin/handleRoll below) — deal
    // timers already kept cycling through whoever's turn it actually was —
    // so this just needs to resume this player's own turn if it's
    // currently theirs, giving them a fresh window rather than whatever was
    // left when they dropped.
    player.connected = true;
    if (player.left) return; // already out of the game (missed 3 turns): they can watch, not play
    this.state.statusMessage = `${player.name} reconnected.`;
    if (this.state.currentPlayerIdx !== this.state.players.indexOf(player)) return;
    if (this.state.awaitingMove) {
      const options = this.currentPlayer()
        .tokens.map((t, i) => (t.movable ? i : -1))
        .filter((i) => i >= 0);
      this.armSelectTimer(this.state.currentPlayerIdx, options);
    } else {
      this.armRollTimer(this.state.currentPlayerIdx);
    }
  }

  /** A seat is out for good: a consented leave, a reconnect grace that ran out, or 3 missed turns in a row. Its tokens
   *  leave the board, it takes no more turns and it can't win (it used to stay in the turn order, auto-played by the
   *  timers, and could still win the pot: rules check, Dec 24 2026). If only one seat is left in, that seat wins. */
  private markOut(seatIdx: number, reason: string, kind: 'forfeit' | 'timeout') {
    const player = this.state.players[seatIdx];
    if (!player || player.left || this.state.gameOver) return;
    player.left = true;
    player.tokens.forEach((t) => {
      t.state = 'yard';
      t.pos = -1;
      t.movable = false;
    });
    const stillIn = this.state.players.filter((p) => !p.left);
    if (stillIn.length === 1) {
      this.declareWinner(this.state.players.indexOf(stillIn[0]!), `${stillIn[0]!.name} wins — ${reason}`, kind);
      return;
    }
    this.state.statusMessage = reason;
    if (this.state.currentPlayerIdx === seatIdx) {
      this.clearTimers();
      this.state.awaitingMove = false;
      this.schedulePassTurn();
    }
  }

  // Missed-turn count per seat (3 in a row puts the seat out). A turn counts as missed when a timer acted for the
  // seat and the player did nothing themselves during that turn.
  private missedTurns: number[] = [];
  private timerActedThisTurn = false;
  private playerActedThisTurn = false;
  static readonly MAX_MISSED_TURNS = 3;

  // --- Turn flow -----------------------------------------------------

  private currentPlayer(): PlayerState {
    // Always populated: the table's player slots (2-4, per COLORS_BY_PLAYER_COUNT)
    // are created up front in onCreate() and currentPlayerIdx only ever cycles
    // within that range.
    return this.state.players[this.state.currentPlayerIdx]!;
  }

  private handleRoll(client: Client) {
    const playerIdx = this.state.players.findIndex((p) => p.sessionId === client.sessionId);
    if (playerIdx === -1) return;
    if (this.state.gameOver) return;
    if (playerIdx !== this.state.currentPlayerIdx) return;
    if (this.state.awaitingMove) return;
    if (this.state.turnPassPending) return;

    this.rollTimer?.clear();
    this.playerActedThisTurn = true;
    this.resolveRoll(playerIdx);
  }

  private resolveRoll(playerIdx: number) {
    const player = this.state.players[playerIdx]!;
    // Cryptographically secure and uniform (no modulo bias) — real money rides on this.
    const result = randomInt(1, 7);
    this.diceCounts[result] = (this.diceCounts[result] ?? 0) + 1;
    (this.rollLog[playerIdx] ??= []).push(result);
    this.state.diceValue = result;
    this.state.rollSeq++;
    this.state.consecutiveSixes = result === 6 ? this.state.consecutiveSixes + 1 : 0;

    if (this.state.consecutiveSixes === 3) {
      this.state.consecutiveSixes = 0;
      this.state.statusMessage = `${player.name} rolled three 6s in a row — turn forfeited!`;
      this.schedulePassTurn();
      return;
    }

    const plainTokens = player.tokens.map((t) => ({ state: t.state, pos: t.pos }));
    const options = movableTokenIndices(plainTokens, result);
    player.tokens.forEach((t) => (t.movable = false));

    if (options.length === 0) {
      if (result === 6) {
        this.state.statusMessage = `${player.name} rolled a 6 but has no valid move — roll again.`;
        this.armRollTimer(playerIdx);
        return;
      }
      this.state.statusMessage = `No valid moves for ${player.name}.`;
      this.schedulePassTurn();
      return;
    }

    if (options.length === 1) {
      this.applyMove(playerIdx, options[0], result);
      return;
    }

    options.forEach((i) => (player.tokens[i]!.movable = true));
    this.state.awaitingMove = true;
    this.state.statusMessage = `${player.name}, choose a token to move.`;
    this.armSelectTimer(playerIdx, options);
  }

  private handleSelectToken(client: Client, message: { tokenIndex?: number }) {
    const playerIdx = this.state.players.findIndex((p) => p.sessionId === client.sessionId);
    if (playerIdx === -1) return;
    if (!this.state.awaitingMove) return;
    if (playerIdx !== this.state.currentPlayerIdx) return;

    const tokenIndex = message?.tokenIndex;
    if (typeof tokenIndex !== 'number') return;
    const player = this.state.players[playerIdx]!;
    const token = player.tokens[tokenIndex];
    if (!token || !token.movable) return;

    this.selectTimer?.clear();
    this.playerActedThisTurn = true;
    this.applyMove(playerIdx, tokenIndex, this.state.diceValue);
  }

  /** Picks a sensible auto-move when the selection timer runs out: prefer a
   *  capture, otherwise whichever token is furthest along its path. */
  private autoPickToken(playerIdx: number, options: number[]) {
    const player = this.state.players[playerIdx]!;
    let best = options[0]!;
    let bestScore = -1;
    options.forEach((i) => {
      const t = player.tokens[i]!;
      const newPos = t.state === 'yard' ? 0 : t.pos + this.state.diceValue;
      const captures = this.wouldCapture(playerIdx, newPos);
      const score = (captures ? 1000 : 0) + newPos;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    this.applyMove(playerIdx, best, this.state.diceValue);
  }

  private wouldCapture(playerIdx: number, newPos: number): boolean {
    if (newPos > 50) return false;
    const color = this.state.players[playerIdx]!.color as Color;
    const absIdx = absoluteRingIndex(color, newPos);
    if (isSafeAbsoluteIndex(absIdx)) return false;
    return this.state.players.some(
      (opp, oi) =>
        oi !== playerIdx &&
        opp.tokens.some((t) => t.state === 'active' && t.pos <= 50 && absoluteRingIndex(opp.color as Color, t.pos) === absIdx)
    );
  }

  private applyMove(playerIdx: number, tokenIndex: number, roll: number) {
    const player = this.state.players[playerIdx]!;
    const token = player.tokens[tokenIndex]!;

    player.tokens.forEach((t) => (t.movable = false));
    this.state.awaitingMove = false;

    // Every branch below must end up setting a message. A plain ring move
    // used to set none at all, which left whatever was there before frozen
    // on screen — and since a 6 grants an extra turn (so passTurn() never
    // runs to overwrite it), players were left staring at "X, choose a
    // token to move." with nothing selectable while the game was actually
    // waiting on them to roll again. It also meant plain moves never
    // appeared in the game log, since that only logs on message changes.
    let moveMessage = `${player.name} moved ${roll}.`;

    if (token.state === 'yard') {
      token.state = 'active';
      token.pos = 0;
      moveMessage = `${player.name} brought a token out.`;
    } else {
      token.pos += roll;
      if (token.pos === FINISHED_POS) {
        token.state = 'finished';
        player.homeCount++;
        moveMessage = `${player.name}'s token reached home!`;
      }
    }

    let capturedSomething = false;
    if (token.state === 'active' && token.pos <= 50) {
      const absIdx = absoluteRingIndex(player.color as Color, token.pos);
      if (!isSafeAbsoluteIndex(absIdx)) {
        this.state.players.forEach((opp, oppIdx) => {
          if (oppIdx === playerIdx) return;
          const hits = opp.tokens.filter(
            (t) => t.state === 'active' && t.pos <= 50 && absoluteRingIndex(opp.color as Color, t.pos) === absIdx
          );
          // A stack of 2+ same-color tokens is a protected block — only a
          // lone opposing token gets captured.
          if (hits.length === 1) {
            hits[0].state = 'yard';
            hits[0].pos = -1;
            capturedSomething = true;
            moveMessage = `${player.name} captured ${opp.name}'s token!`;
          }
        });
      }
    }

    if (player.homeCount === 4) {
      this.declareWinner(playerIdx, `${player.name} wins!`);
      return;
    }

    const extraTurn = roll === 6 || capturedSomething || token.state === 'finished';
    // On an extra turn this message is the only thing telling the player
    // the board is waiting on them again, since passTurn() won't run.
    this.state.statusMessage = extraTurn ? `${moveMessage} Roll again!` : moveMessage;
    if (extraTurn) {
      this.armRollTimer(playerIdx);
    } else {
      // schedulePassTurn, not passTurn: calling passTurn() here would
      // overwrite the message just set, in the same tick, so Colyseus would
      // batch both into one patch and clients would only ever see "<next>'s
      // turn." — the move itself would never show or reach the game log.
      // The delay is mostly absorbed by the client's own dice-reveal/step
      // animation for this same patch, so it doesn't add dead time.
      this.schedulePassTurn();
    }
  }

  private declareWinner(winnerIdx: number, statusMessage: string, endReason: 'normal' | 'forfeit' | 'timeout' = 'normal') {
    const winner = this.state.players[winnerIdx]!;
    this.state.gameOver = true;
    this.state.winnerColor = winner.color;
    this.state.statusMessage = statusMessage;
    this.clearTimers();
    this.flushDice();
    // Kept so onDispose can wait for it: holds must never be released while a settlement is still running,
    // or a loser could move the stake out before the loss is taken (audit 2, finding 1).
    this.settling = this.persistResult(winnerIdx, endReason).catch((err) => console.error('[ludo] persistResult failed:', err));
  }

  private passTurn() {
    this.state.turnPassPending = false;
    this.state.consecutiveSixes = 0;
    this.state.awaitingMove = false;
    this.state.players.forEach((p) => p.tokens.forEach((t) => (t.movable = false)));
    const endingIdx = this.state.currentPlayerIdx;
    const ending = this.state.players[endingIdx]!;
    if (this.botSeats.size === 0 && !ending.left) {
      if (this.playerActedThisTurn) this.missedTurns[endingIdx] = 0;
      else if (this.timerActedThisTurn) this.missedTurns[endingIdx] = (this.missedTurns[endingIdx] ?? 0) + 1;
    }
    this.timerActedThisTurn = false;
    this.playerActedThisTurn = false;
    const n = this.state.players.length;
    let next = (endingIdx + 1) % n;
    for (let step = 0; step < n && this.state.players[next]!.left; step++) next = (next + 1) % n;
    this.state.currentPlayerIdx = next;
    if ((this.missedTurns[endingIdx] ?? 0) >= LudoRoom.MAX_MISSED_TURNS && !ending.left) {
      this.markOut(endingIdx, `${ending.name} missed ${LudoRoom.MAX_MISSED_TURNS} turns in a row and is out.`, 'timeout');
      if (this.state.gameOver) return;
    }
    const nextPlayer = this.currentPlayer();
    this.state.statusMessage = `${nextPlayer.name}'s turn.`;
    this.armRollTimer(this.state.currentPlayerIdx);
  }

  /** Used instead of calling passTurn() directly whenever the turn ends on
   *  the strength of a message (no valid moves / three 6s) that passTurn()
   *  would otherwise immediately clobber in the same patch — see
   *  turnPassDelayMs above for the full reasoning. */
  private schedulePassTurn() {
    this.state.turnPassPending = true;
    this.passTurnTimer?.clear();
    this.passTurnTimer = this.clock.setTimeout(() => {
      this.passTurnTimer = null;
      if (this.state.gameOver) return;
      this.passTurn();
    }, this.turnPassDelayMs);
  }

  // --- Timers (auto-roll / auto-pick if a player leaves the game idle) ---

  private armRollTimer(playerIdx: number) {
    this.rollTimer?.clear();
    this.startTurnCountdown(this.rollTimeoutMs);
    this.rollTimer = this.clock.setTimeout(() => {
      if (this.state.gameOver) return;
      if (this.state.currentPlayerIdx !== playerIdx) return;
      if (this.state.awaitingMove || this.state.turnPassPending) return;
      this.timerActedThisTurn = true;
      this.resolveRoll(playerIdx);
    }, this.rollTimeoutMs);
    // A bot rolls on its own after a short "thinking" beat.
    if (this.botSeats.has(playerIdx)) {
      this.botTimer?.clear();
      this.botTimer = this.clock.setTimeout(() => {
        if (this.state.gameOver || this.state.currentPlayerIdx !== playerIdx || this.state.awaitingMove || this.state.turnPassPending) return;
        this.rollTimer?.clear();
        this.resolveRoll(playerIdx);
      }, this.botRollDelayMs);
    }
  }

  private armSelectTimer(playerIdx: number, options: number[]) {
    this.selectTimer?.clear();
    this.startTurnCountdown(this.selectTimeoutMs);
    this.selectTimer = this.clock.setTimeout(() => {
      if (this.state.gameOver) return;
      if (!this.state.awaitingMove) return;
      this.timerActedThisTurn = true;
      this.autoPickToken(playerIdx, options);
    }, this.selectTimeoutMs);
    if (this.botSeats.has(playerIdx)) {
      this.botTimer?.clear();
      this.botTimer = this.clock.setTimeout(() => {
        if (this.state.gameOver || !this.state.awaitingMove || this.state.currentPlayerIdx !== playerIdx) return;
        this.selectTimer?.clear();
        const seats = this.state.players.map((p) => ({
          color: p.color as Color,
          tokens: p.tokens.map((t) => ({ state: t.state, pos: t.pos })),
        }));
        this.applyMove(playerIdx, chooseBotToken(seats, playerIdx, this.state.diceValue, options), this.state.diceValue);
      }, this.botPickDelayMs);
    }
  }

  /** Tells clients a fresh countdown window just started, and how long it
   *  is. Keyed on a counter rather than left for the client to infer from
   *  currentPlayerIdx/awaitingMove, neither of which changes on an extra
   *  turn — so that case used to leave the on-screen countdown stuck on
   *  whatever was left of the previous one (or hidden entirely). */
  private startTurnCountdown(timeoutMs: number) {
    this.state.turnSeq++;
    this.state.turnTimeoutMs = timeoutMs;
  }

  private clearTimers() {
    this.rollTimer?.clear();
    this.selectTimer?.clear();
    this.passTurnTimer?.clear();
    this.botTimer?.clear();
  }

  // --- Persistence ------------------------------------------------------

  private async releaseHold(sessionId: string) {
    const hold = this.holds[sessionId];
    if (!hold) return;
    delete this.holds[sessionId];
    await releaseFunds(hold.userId, hold.amount);
  }

  /** Anything still reserved when the room goes away (match never settled) is refunded. */
  async onDispose() {
    this.flushDice(); // a game that never finished still counts for the dice-fairness check
    if (this.settling) await this.settling; // settle first; only what settlement did not take is refunded
    await Promise.all(Object.keys(this.holds).map((sid) => this.releaseHold(sid)));
  }

  private flushDice() {
    if (this.diceFlushed) return;
    this.diceFlushed = true;
    recordDiceCounts(this.diceCounts).catch(() => {});
    const rows = this.state.players
      .map((pl, seat) => ({ user_id: this.sessionUserIds[pl.sessionId], seat, rolls: this.rollLog[seat] ?? [] }))
      .filter((r) => r.user_id && r.rolls.length > 0);
    recordMatchRolls(this.roomId, rows).catch(() => {});
  }

  private settling: Promise<void> | null = null;
  private pendingReconnects: Record<string, Deferred<Client>> = {};
  private leaveDone: Record<string, Promise<void>> = {};
  private joiningUsers = new Set<string>();
  private botRecorded = false;

  /** Practice vs computer: no wallet, no real-match history, no stats. Just a private row for the human (bot_matches)
   *  so it shows in their History — including games they walk away from ('quit') and every seat's rolls, so a
   *  "the computer got all the 6s" complaint can be checked against real data. */
  private async recordBotGame(result: 'win' | 'lose' | 'quit') {
    if (this.botRecorded) return;
    const total = this.rollLog.reduce((n, l) => n + (l?.length ?? 0), 0);
    if (result === 'quit' && total < 8) return; // left right away, nothing worth keeping
    this.botRecorded = true;
    const human = this.state.players[0]!;
    const uid = this.sessionUserIds[human.sessionId];
    const supa = getSupabase();
    if (!uid || !supa) return;
    const rolls: Record<string, number[]> = {};
    this.state.players.forEach((p, i) => { rolls[`${i}:${p.color}`] = this.rollLog[i] ?? []; });
    const { error } = await supa.from('bot_matches').insert({
      user_id: uid,
      color: human.color,
      result,
      player_count: this.state.players.length,
      duration_s: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : null,
      rolls,
    });
    if (error) console.error('[ludo] failed to insert bot_matches row:', error);
  }

  private async persistResult(winnerIdx: number, endReason: string) {
    if (this.botSeats.size > 0) return this.recordBotGame(winnerIdx === 0 ? 'win' : 'lose');
    const supabase = getSupabase();
    if (!supabase) return;

    const players = this.state.players;
    const userIds = players.map((p) => this.sessionUserIds[p.sessionId]);
    if (userIds.some((id) => !id)) {
      console.warn('[ludo] skipping result persistence: not every player had an auth userId (Phase C not wired yet)');
      return;
    }

    const { data: match, error: matchErr } = await supabase
      .from('matches')
      .insert({
        stake: this.state.stake,
        status: 'finished',
        winner_id: userIds[winnerIdx],
        finished_at: new Date().toISOString(),
        end_reason: endReason,
        player_count: players.length,
        duration_s: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : null,
        fee_amount: this.state.stake > 0 ? r2(this.state.stake * players.length * (this.feeRate ?? 0.1)) : 0,
      })
      .select('id')
      .single();
    if (matchErr || !match) {
      console.error('[ludo] failed to insert match row:', matchErr);
      return;
    }

    const rows = players.map((p, i) => ({
      match_id: match.id,
      user_id: userIds[i],
      color: p.color,
      result: i === winnerIdx ? 'win' : 'lose',
    }));
    const { error: playersErr } = await supabase.from('match_players').insert(rows);
    if (playersErr) console.error('[ludo] failed to insert match_players rows:', playersErr);

    if (this.state.stake > 0) {
      const pot = r2(this.state.stake * players.length);
      const fee = r2(pot * (this.feeRate ?? 0.1));
      const payout = r2(pot - fee);
      // One atomic settlement for the whole table (settle_match). Holds are only forgotten once it succeeded; if it
      // fails, nothing moved and onDispose refunds the holds instead.
      const sids = players.map((p) => p.sessionId);
      const rows = players.map((p, i) => ({
        userId: userIds[i]!,
        delta: i === winnerIdx ? r2(payout - this.state.stake) : -this.state.stake,
        release: this.holds[p.sessionId]?.amount ?? 0,
      }));
      if (await settleMatch(rows, 'match', match.id)) {
        sids.forEach((sid) => delete this.holds[sid]);
      } else {
        await supabase.from('matches').update({ status: 'settle_failed' }).eq('id', match.id);
      }
    }
  }
}
