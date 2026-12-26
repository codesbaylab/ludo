# Table Kings

A Ludo + Rummy PWA with a real multiplayer backend. `design/` is the client (static
HTML/CSS/JS, deployed to Render as a static site); `server/` is an authoritative Colyseus match
server backed by a Supabase project for auth/wallet-ledger/match-history, also on Render.

## Working conventions

- **Never use the Artifact tool for anything in this project — including design mockups meant
  only for discussion, before any real change.** Explicit user preference. A mockup/prototype is a
  real file committed to `design/` (a standalone page, not wired into the app's navigation or
  data — the same pattern `rummy-lobby.html`/`rummy-board.html` themselves started as, per their
  entry below) and shipped by pushing straight to `main` like everything else (see below), so it's
  reachable by a real URL the user can open on their own phone, not a claude.ai artifact link.
- **Always push directly to `main`, not a feature branch/PR.** Explicit user preference — commit
  and push straight to `main` (both Render services, `ludo-server` and `ludo-client`, auto-deploy
  on push per `render.yaml`) rather than opening a branch/PR and waiting for a merge, unless the
  user asks for a PR for a specific change.
- **Always answer short.** Explicit user preference — keep chat replies brief/direct, not long
  explanations, unless the user asks for more detail.

- **No native `confirm()`/`alert()` anywhere** — use `design/ui-dialog.js` (`ludoConfirm`, `ludoAlert`,
  `ludoError`; styles in `styles.css` `.dlg-*`). Approved design: `design/popup-mockup.html`. Any new
  page needing a dialog must include `<script src="ui-dialog.js">`; callers `await` the confirm, so
  the enclosing handler must be `async`.
- **Render's proxy delays WebSocket close frames (both directions) by ~10-20s** — found by a real-browser
  test against the live server, invisible locally. Handled in code: (1) the waiting-room -> board handoff
  sends a `'handoff'` message right before navigating and the room does `client.ref.terminate()` so
  `onLeave -> allowReconnection` runs immediately (otherwise the board's resume failed for ~10s, then fell
  back to a fresh join); (2) the board's Exit caps its wait on `room.leave()` at 1.5s instead of waiting for
  the echoed close (was ~20s) — LEAVE_ROOM has already been sent. Any future "await the other side's close"
  logic will hit this on Render.
- **Private rooms (Ludo + Rummy cash)**: lobby "Create Room" / Rummy "Create Private Table" call
  `client.create(room, {..., private: true})`; the room sets `this.roomId = newRoomCode()`
  (`server/src/roomCode.ts`, 6 chars, no 0/O/1/I/L) and `setPrivate(true)`, so `joinOrCreate` never puts
  strangers in it. Guests join with `client.joinById(code)` (`?code=` on `waiting-room.html` /
  `rummy-waiting-room.html`; a guest adopts the host's table size/mode/stakes from room state). Wrong code ->
  "not found", full/started -> "locked" (shown at once, no 2-minute retry loop). The code is passed on to the
  board (`&code=`) so a failed handoff re-joins THAT room by code, not `joinOrCreate`. Ludo private rooms are
  free by default (Pro can create custom cash rooms, see below); Rummy cash join/create is Pro-gated like everything else. Verified end-to-end in Chrome
  against the live server (create, stranger isolation, join by code, wrong code, full room, forfeit in the
  same room; Rummy host+guest dealt in the same table). **Gotcha**: don't anchor python string edits on
  `.table-type-btn'/.mode-btn forEach` in `rummy-lobby.html` — the same selector also appears inside
  `render()`, and a handler inserted there is re-registered on every render (caught by a double popup).
- **Balance transfers (player -> player)**: everyone can send AND receive (the point: people who can't
  deposit USDT get balance from those who can, so anyone can afford Pro). Recipient is identified by an
  8-char `profiles.player_id` (no ambiguous chars, unique, auto-generated at signup, protected from client
  edits by the same trigger as `is_pro`). `lookup_player()` returns only the display name (so a typo is
  caught); `transfer_balance(player_id, amount)` is atomic (locks both wallets in a fixed order to avoid
  deadlocks), no fee, enforces admin-set `app_settings.transfer_min/max/daily_max` (24h rolling sum) and
  refuses self/banned/unknown/overdraft. `transfers` ledger (RLS: parties + admin; no client writes);
  `my_transfers()` joins the other party's name for history. UI: `wallet.html` (Player ID card + Send panel +
  history), `profile.html` (shows Player ID), `admin.html` (limits + recent transfers). Verified in a
  rolled-back DB transaction and end-to-end in Chrome (incl. a free user receiving money and buying Pro with it).
  **Known gap (pre-existing, not specific to transfers):** wallets have no non-negative check and stakes are
  not held during a match, so a player can transfer/withdraw their balance mid-match and go negative on a loss.
- **Stake holds (money safety)**: `wallets.held` reserves a cash seat's worst-case loss at JOIN time
  (Ludo = stake, Rummy Pool = entry fee, Rummy Points = 80 pts x point value) via the service-role-only
  `hold_funds()`; available = `balance - held`. `request_withdrawal`, `transfer_balance`, `purchase_pro` and the
  join check only see available funds, and `wallets.balance >= 0` is a CHECK constraint. Settlement uses
  `settle_wallet(user, delta, release)` (applies the result AND releases the hold in one statement; clamps at 0
  rather than dropping the settlement). Holds are released when a seat empties before the game starts, in
  `onDispose` (match never settled => refunded, balance was never touched), and for everyone via
  `release_all_holds()` at server boot (rooms are in-memory, so after a restart every hold is stale — single
  process only; revisit if the server is ever scaled to multiple instances). Join is refused with
  `ServerError(4402 'insufficient_funds')` which every client join loop shows with a wallet link. The hold is
  taken BEFORE any seat state is touched (the await would otherwise let two joins grab the same slot).
  Verified live in Chrome: refused join, pre-start release, reserved funds can't be transferred/withdrawn,
  Ludo + Rummy forfeit settlements exact (Alice 100 -10 stake; Bob +8; Rummy 80 pts => -80 / +72 after 10% fee).
  **Fixed along the way**: the Rummy forfeit path never set `lastHandWinnerIdx`/`lastHandPoints`, so the client's
  result popup crashed on `players[-1]`.
- **"Match ended" popup**: when a board's reconnect error says "disposed"/"not found" (match over or server
  restarted) it stops retrying and shows a popup that returns to the lobby (`game.js`, `rummy-cash-board.html`).
- **Free Rummy with real players**: a third table type in `rummy-lobby.html` ("👥 Free · Real players"; the old
  one is "vs Computer"). `free: true` is a create/join option AND `RummyState.free`; `RummyRoom` then needs no
  Pro, takes no stake hold (`holdAmount()` = 0) and skips both `persist*Match` (no wallet, no history rows),
  and `filterBy` includes `free` so matchmaking never mixes free and cash tables (clients always send the flag
  as true/false). Quick match, private rooms and join-by-code all work for free; a guest joining by code adopts
  the room's `free` flag from state. UI shows play coins (🪙), never ₹, and no wallet chip. Cash tables still
  require Pro. Verified live in Chrome with non-Pro, ₹0 accounts (wallets untouched, no match rows written).
- **Ludo vs Computer**: lobby "🤖 Play vs Computer" -> `stake-confirm.html?stake=0&bots=1` (2/4 players) -> `waiting-room.html`
  `client.create('ludo', {private:true, bots:true})`. `LudoRoom` (create option `bots`) forces stake 0 + private, seats the
  human at seat 0 and fills the rest with connected bot seats (`botSeats`, names in `server/src/bot.ts`). Bots roll/pick on a
  server timer (1.5s / 1.2s, `botDelayMs` overrides for tests) using `chooseBotToken` (capture > home > leave yard > safe/out
  of danger > furthest). Bot games skip the wallet, `matches`/`match_players`, stats and dice stats; the human's result is written to `bot_matches` (own-rows RLS, service-role writes; result win/lose/**quit** — a game left after >= 8 rolls is recorded as quit — plus a `rolls` jsonb with every seat's ordered dice rolls, so "the computer got all the 6s" can be checked from data) and shown in History's All Games list labelled "🤖 vs Computer" (Left/Win/Loss, not counted in the stat tiles). Dice are identical for human and bots (`resolveRoll` -> `crypto.randomInt(1,7)` for every seat), and just end when the human leaves
  (no forfeit). Handoff/reconnect reuse the private-room `&code=` path. Verified with `npm run test:sim:bots` (full game vs 3
  bots) + `test:sim`; NOT yet clicked through in a real browser (needs a Supabase login). Server must be redeployed on Render for it.
- **Branding**: the app is **Table Kings** (was "Ludo Online") — gold crown + spade on racing green (`#0f2b24`). Name lives in
  `manifest.json`, every page `<title>` and `apple-mobile-web-app-title`. Icons in `design/icons/`: `icon-192/512` (rounded,
  transparent corners), `apple-touch-icon` (square, full-bleed), `icon-maskable-192/512` (square, art in the 80% safe zone).
  Regenerated from SVG via headless Chromium + ImageMagick (no committed source SVG; `design/icon-preview.html` has the artwork —
  an unlinked standalone page with the 3 options considered: Chaupar / Royal Ludo / Table Kings; Table Kings won). `login.html` and the
  lobby top bar show `icons/icon-192.png` as the logo (login tagline: "Ludo & Rummy · play for real prizes"); the reset-password and
  Rummy lobby headers still use emoji tiles. Installed apps must be removed/re-added to pick up a new home-screen icon.
- **Custom cash rooms (Pro)**: lobby Cash Tables "➕ Create Cash Room" -> `stake-confirm.html?room=create&custom=1` (stake chips
  or typed amount, ₹10-₹5000 whole rupees, 2/4 players) -> `waiting-room.html?stake=X&room=create` -> `client.create('ludo',
  {private:true, stake})`. Private + stake>0 needs nothing new server-side: the host's `onJoin` already runs the Pro check +
  stake hold, guests joining by code hit the same checks (4403 pro_required / 4402 insufficient_funds) using the room's own
  `state.stake`. `LudoRoom.onCreate` floors/clamps the stake (`MIN_STAKE`/`MAX_STAKE`, keep in sync with stake-confirm.html);
  bot rooms still force 0. A guest's waiting room adopts the host's stake from room state (`renderStakeUI`). Verified with
  `npm run test:sim:cash` (clamping + join-by-code); the Pro/hold paths need a live Supabase, NOT clicked through in a browser.
- **Lobby layout (`lobby.html`)**: order is Free Play (Quick Match | Create Room, Play vs Computer, Join with code + box) ->
  Cash Tables (Pro card, ₹10 | ₹50, Create Cash Room) -> Other Games (Rummy) -> Recent Games. Keep tile subtitles short
  (one line on a phone). Rupee amounts shown to players go through `ludoMoney(n)` in `supabase-client.js` (Indian grouping,
  decimals only when there are paise); used for the wallet chips, Wallet balance/locked and stake-confirm "after stake".
  Transaction rows and the USDT rate still use plain `toFixed`.
- **Deployment config / hosting**: every deployment-specific address lives in `design/config.js` (`window.LUDO_CONFIG.SERVER_URL`,
  the Render `ludo-server` URL) — loaded before `supabase-client.js`/`game.js`/`admin-core.js` on every page that talks to the
  server (`?server=` still overrides). Changing the game-server domain = edit that one line. **The client is hosted on Render**
  (`render.yaml`'s `ludo-client` static-site service, publishing `./design`, no build step) — GitHub Pages was the original
  host but was retired (its terms disallow commercial/real-money sites) in favor of putting both client and server on the same
  platform; a Cloudflare Pages path was also evaluated and explicitly **not** used (decision: Render instead). Server CORS is
  restricted by the `ALLOWED_ORIGINS` env var (comma-separated origins) — **set it on Render at launch**; unset = open.
  **Known gap from the GitHub Pages era, not yet re-verified on Render**: `pages.yml`/the abandoned `cloudflare-pages.yml`
  used to stamp `?v=<commit>` on asset links and write `design/version.txt` on every deploy, which `app-update.js` reads to
  force-reload stale installed-PWA copies (falls back to a `Last-Modified` HEAD check if `version.txt` 404s, so this isn't
  broken, just less precise). Render's plain static-site deploy does neither — relying on Render's CDN to invalidate cache on
  its own per deploy. Not confirmed working; revisit if stale-asset reports come in.
  Launch-day checklist (not yet done): domain + DNS, Supabase Auth Site URL/redirect allowlist, custom SMTP,
  paid always-on game server (single process), paid BSC RPC, Supabase Pro, ALLOWED_ORIGINS, legal pages/age gate.
- **Currency = US dollars (global launch; supersedes every ₹ figure in the notes below)**: the wallet unit is $ (1 USDT/USDC = $1, deposits credited 1:1; the watcher ignores `crypto_settings.usdt_inr_rate` and uses 1, the admin "rate" is informational only; DB column names like `amount_inr`/`usdt_inr_rate`/`in_play_inr` kept as-is). Display goes through `ludoMoney`/`ludoMoneyShort` (`$`, en-US, K/M/B) and `AD.inr` (name kept, prints `$`). Amounts rescaled ~/80-100: Ludo tables $0.25 / $1 (lobby tiles `stake=0.25|1`), custom rooms $0.25-$50 with cents (`MIN_STAKE`/`MAX_STAKE` in `LudoRoom.ts` AND `stake-confirm.html`), Rummy cash points $0.02/$0.05/$0.10 and pool entry $1/$2/$5, Pro fee target $5, transfer limits target $1-$500 / $2000 a day. Practice/free Rummy still use play coins with the old keys (1/2/5 per point, 50/100/200 entry); `rummy-lobby.html` maps the tile keys to dollars only for the cash view (`CASH_VALUE`/`CASH_ENTRY`) and `rummy-waiting-room`/`rummy-cash-board` whitelist dollar values when not `free=1`. Server money math rounds to cents via `server/src/money.ts` (`r2`, `floor2`). Existing test balances were deliberately left alone (so the old big test balances now read as dollars). **Pending DB step**: `app_settings` (pro_fee 999, transfer_min/max/daily 10/50000/200000) could NOT be updated from here (the Supabase MCP write hung on confirmation) - set them in Admin > Settings (Pro fee, Transfer limits). `crypto_settings.usdt_inr_rate` was set to 1 and risk_rules `big_new_transfer`/`transfer_loop` min_amount to 60/25. Admin "Whales" segment still uses the SQL threshold 50000 (now dollars). Admin dates still show IST. Rummy rules accordion text has no currency; legal pages/age gate still TODO.
- **Rummy practice table redesign (supersedes parts of the long `rummy-board.html` notes below)**: modelled on the other Indian
  apps' tables (`design/rummy-table-mockup.html` is the approved static idea). **The Game Log was removed** (nobody else has one and
  it could leak what opponents hold). Per-card meld colour rings + the legend are gone; instead each run of grouped cards in the
  hand has a status chip above it (`renderHand` -> `.hgroup` > `.gchip` + `.gcards`): "Pure sequence ✓" / "Sequence ✓" / "Set ✓",
  and "Invalid · N" (N = the points of those cards; leftover cards are split one chip per suit via `groupIdx` in `arrangeHand`/
  `retagHandInPlace`). After a manual drag a meld that is no longer adjacent shows "Group split". The hint line turns orange
  ("Need a pure sequence…") until a pure sequence exists. The wild card now sits tucked behind the closed deck
  (`.deck-wrap`/`.wild-behind`, label "Closed deck · wild X") instead of its own box; the "Your Hand" header is gone; Arrange is
  now "⇅ Sort". Layout stays zero-overflow at 740x360 / 844x390 / 932x430 (action buttons got tighter padding to pay for the chip row).
  Deliberately NOT built: the finish slot (only one of the reference apps has it; Declare button stays) and a timer ring (the practice
  table has no turn timer). **`rummy-cash-board.html` got the same chips** (portrait, two rows: the row break is placed at the group boundary nearest the middle so a group is never cut in half; one-card invalid groups use the short "✗ N" form so a row stays within 390px; legend/rings/"Your Hand" header removed; it never had a game log). Tested only against a faked Colyseus room (14 cards, chips, select->discard enabled, no overflow at 390/360) — **not yet against a live server**. Lifted cards now rise 9px so they never cover the chip above them.
- **Rummy table layout update (practice + cash)**: pure sequences are ordered low->high in `arrangeHand` (Ace high only when the run has A and K); impure runs/sets keep hand order. Practice landscape: the Sort/Discard/Declare buttons moved into the hint row (grid areas `"hint actions" "cards cards"`), so the hand uses the full width. Card size: `--cw` on `.rummy-page` = `clamp(40px,(--land-h - 315px)/1.39,92px)` (height-limited), `--cc` (deck/wild/discard) = 60px, and the overlap is dynamic: `--step` = `clamp(.42cw,(--land-w - 260px - cw)/13,.78cw)` so 14 cards + group chips always fit the width (the chips force min widths, hence the big 260px reserve; tighter overflowed on a 430x877 phone). Must use `--land-w/--land-h`, NOT vw/vh (wrong when force-rotated). `updateLandVars()` uses `visualViewport` and re-runs at 80/250/600ms after `resize`/`orientationchange` (iOS reports stale sizes right after a rotation). The forced rotation is `rotate(90deg)` (clockwise; `.app` at `top:0; left:var(--land-h)`) = content top at the phone's RIGHT, so the user turns the phone anticlockwise (top to the left) to read it upright; user explicitly wanted this direction (the earlier -90deg was wrong). Practice landscape buttons are CENTRED in the hint row (grid `1fr auto 1fr`, approved mock `design/rummy-buttons-mockup.html`, option A); hint sits left, ellipsised. Menu pages are portrait-only: manifest `orientation: portrait` + a best-effort `screen.orientation.lock` in `app-update.js` (iOS Safari can't lock). Drag-reorder maps screen deltas into the rotated axes (`[dy,-dx]`) — NOT yet tested on a real phone. A real orientation lock is impossible on iOS. Pinch/double-tap zoom is blocked in `ui-dialog.js`. **`rummy-cash-board.html` now has the same landscape/forced-rotate design as the practice table** (same `--land-w/--land-h`, `--cw`/`--step`, `#rotate-wrap`, centred buttons, one hand row, `--cc` 52px; modals live inside `.app` so they rotate too); the old portrait CSS remains only as the desktop fallback. Tested only against the fake room (932x430, 844x390, 430x877, 390x844), no overflow, NOT on a live server/phone. Cash has no Sort button. Cash board sound (Web Audio, no files): card-move on discard/deck-count change in a snapshot (so opponents are heard), a two-note chime when it becomes your turn, shuffle on the first hand message, win/lose tones when a hand/match ends; driven by `playSnapshotSounds` in `renderAll`; no animation sounds. Untested by ear.
- **Admin is mobile-responsive**: at <=980px the sidebar becomes a slide-in drawer (`#ad-side`, opened by the burger in the sticky `.am-bar`; `#ad-scrim`/Esc/link tap close it; built in `AD.boot`), at <=700px `AD.table` tables render as stacked label:value cards (each `td` carries `data-l` = its header text; empty-header cells = action rows), KPI grids go 2-col (1-col under 380px), tabs/chips/pills scroll sideways, filters and field rows stack with 42px tap targets. Checked with a mocked Supabase at 390/820px on all 10 admin pages (no horizontal overflow, no JS errors) but with empty data, so real-data pages (wide charts, long tables) still deserve a look on a phone.
- **Backgrounded-app reconnect (waiting rooms)**: phones kill a backgrounded PWA's socket (e.g. host switches to WhatsApp to share the room code). Server: an UNCONSENTED pre-start leave in `LudoRoom`/`RummyRoom` now holds the seat + stake hold via `allowReconnection(client, preStartGraceSeconds)` (default 600s, create option for tests) instead of freeing it; `heldSeats` stops a newcomer taking that seat (NOT named `reservedSeats` - Colyseus' Room has that property); `startIfReady()` starts the game if the returning player completes the table. Consented leave still frees the seat at once. Client: `waiting-room.html`/`rummy-waiting-room.html` wrap their handlers in `attach(room)` and on a drop run `resume()` (`client.reconnect(room.reconnectionToken)`, retry every 2s, final error text -> 'room no longer available'); `visibilitychange`/`pageshow`/`online` wake the retry immediately; `leaving` flag keeps the Leave button from triggering it. `game.js` and `rummy-cash-board.html` got the same foreground nudge on their existing reconnect loops. Test: `npm run test:sim:reconnect`. A truly hard limit remains: a PWA cannot keep a live socket while the OS suspends it - the fix is fast resume, not staying connected.
- **Discarded-page resume (iOS)**: a backgrounded PWA page can be killed and reloaded on reopen, losing the in-memory room (symptom: board overlay 'This private room is no longer available', because the fresh-join fallback hit a started/full room). Now every attach saves the live `reconnectionToken` to localStorage (`ludoSaveSeat/ludoReadSeat/ludoClearSeat` in `supabase-client.js`, keys `ludoSeat`/`rummySeat`, valid 15 min); `game.js`, `rummy-cash-board.html`, `waiting-room.html`, `rummy-waiting-room.html` try `client.reconnect(savedToken)` BEFORE any fresh join (only if no `?code=` or it matches). Cleared on Leave/Exit, game or match over, and on any lobby tile / Rummy start tap (`lobby.html`, `rummy-lobby.html`) so a new game never resurrects an old seat. Server in-game reconnect grace raised: Ludo 60->180s (`reconnectGraceSeconds`; the table keeps auto-playing the away player's turns), Rummy 60->120s. Seat resume tested only with a mocked Colyseus client + the real-server sim, not on a real phone.
- **Reconnect countdown + give-up**: every reconnect screen (`game.js` board overlay, `rummy-cash-board.html` overlay, both waiting rooms' hint line) shows `Reconnecting… m:ss` via `ludoCountdown()` (`supabase-client.js`) for 60s, then clears the saved seat and redirects to the lobby (`lobby.html` / `rummy-lobby.html`) after a short message; a definitive error (expired/invalid/not found/disposed) skips the wait. `reset()` restarts the 60s window whenever the page returns to the foreground (timers are throttled in the background, so hidden time must not eat the window). Tested with the mocked client + Playwright's fake clock.
- **Button feedback + signup polish**: every `.btn`/`.am-btn` presses down (`:active` scale/dim, `styles.css`) and spawns a tap ripple (`ui-dialog.js` pointerdown listener, so a page needs `<script src="ui-dialog.js">` for the ripple - now on login/reset/history/profile/stake-confirm too); `ludoBusy(btn, on)` (ui-dialog.js) shows a spinner + disables during a request (used by login, signup, forgot-password, reset-password; login/signup go through `setBusy(form)`). Signup success opens a `ludoAlert` success popup then switches to Log In with the email prefilled (or signs straight in if Supabase returns a session). `login.html?ref=CODE` shows a green banner 'NAME invited you to Table Kings' via the anon-callable RPC `referrer_name(p_code)` (SECURITY DEFINER, returns only the display name of a non-banned Pro member; migration `referrer_name_lookup`); an unknown code shows nothing and is dropped from localStorage.
- **Quick chat & emoji** (Ludo + Rummy cash/free boards): `server/src/chat.ts` `registerChat` (called in `LudoRoom`/`RummyRoom` `onCreate`) accepts only whitelisted preset ids (`e0..e7`, gg/nice/oops/hurry/wp/thanks/hello/unlucky), 1 msg/1.2s per session, broadcasts `{sid,name,id}` - no free text, so no moderation and no card-sharing in Rummy. Client `design/chat.js` (`ludoChat.attach(room,{anchor})`, re-called with the new room on every reconnect from `attachRoomHandlers`): 💬 button, tray, bubble feed, mute toggle (localStorage `ludoChatMuted`). Included by `board.html` + `rummy-cash-board.html`. Test: `npm run test:sim:chat`. Server needs a Render redeploy. Voice chat deliberately deferred (private/free tables only, never cash Rummy).
- **Admin-managed cash tables**: the lobby's public Ludo cash tiles come from the `cash_tables` table (stake 0.25-50, icon, sort, active; read-only RLS for players, writes only via super-only `admin_save_cash_table`, audited). Admin > Settings > "Cash tables" adds/edits/removes (remove = `active=false`, Restore brings it back; no hard delete). `lobby.html` renders them into `#cash-tables` before the Pro lock runs; `setGated` queries `.server-gated` live. Rummy cash tiers are still fixed in `rummy-lobby.html`.
- **Admin-managed Rummy cash amounts**: `rummy_cash_options` (kind point|entry, amount, sort, active; same RLS/RPC pattern as `cash_tables`, `admin_save_rummy_option`, super-only, audited; point $0.01-5, entry $0.50-100). Admin > Settings > "Rummy cash amounts". `rummy-lobby.html` cash view builds its tiles/buttons from it (`.cash-opt`, `state.cvalue/centry` hold real dollars; static 1/2/5 + 50/100/200 tiles stay for practice/free); the dollar amount goes straight in the URL. Waiting room/cash board whitelists became range checks and `RummyRoom.onCreate` clamps cash values to the same bounds. Pool sizes (51/101/201) stay fixed. Server needs a Render redeploy for the clamp.
- **Rummy rules section**: `rummy-lobby.html` ends with a "📖 Rummy Rules" accordion (`.rules-box` of `<details class="rule">`: basics, groups, declare, points, Points Rummy, Pool Rummy, table types). Values mirror `rummy-rules.js` (A=1, J/Q/K=10, wild 0, 80 cap, fee 10%); update it if the rules change.
- **Leave warnings**: Rummy cash/free board Exit asks "Leave this table?" (cash wording mentions losing the
  stake), the practice board asks "Leave this game?"; both via `ludoConfirm`.
- **Installed-app staleness**: an iOS home-screen app resumes the last page frozen in memory and a cold start can
  reuse a cached copy (true of any host's static-asset caching, GitHub Pages' old `max-age=600` included), so after
  a deploy the PWA could keep showing the OLD UI.
  `design/app-update.js` (loaded on every non-game page) compares `document.lastModified` with a fresh no-store
  HEAD's `Last-Modified` on open / return-to-foreground / bfcache restore and reloads once (max once per minute, no
  loops). Deliberately NOT on boards/waiting rooms (a reload would drop a player mid-match). New non-game pages
  should include it after `supabase-client.js`. Also: never link to `#anchors` for in-page jumps (the hash persists
  in the installed app's URL and re-scrolls on reopen) — scroll in JS instead (see lobby "Join with code").
- **Cache-busting at deploy**: no longer done — see "Deployment config / hosting" above (the `pages.yml`/
  `cloudflare-pages.yml` sed-stamping step was GitHub Pages/Cloudflare-specific and doesn't exist on Render's
  plain static-site deploy).
- **Admin analytics mockup (not built)**: `design/admin-mock-*.html` (dashboard, users, user, finance, games,
  referrals, risk, reports, audit, settings) share `admin-mock.css` + `admin-mock.js` (hand-rolled SVG charts,
  deterministic fake data, sidebar shell). Standalone and unlinked from the app; for review only. Planned data
  prerequisites are listed in the user's memory (`project_admin_analytics_plan`): wallet ledger, admin audit log,
  roles, match end reason, login/device events, rollups.

## Structure

- `design/styles.css` — shared stylesheet for every page. `html, body` sets
  `touch-action: pan-x pan-y` to block pinch-zoom — deliberately in CSS, not just the viewport
  meta tag every page also sets (`maximum-scale=1.0, minimum-scale=1.0, user-scalable=no`), since
  modern iOS Safari ignores that meta tag for accessibility reasons and still allows pinch-zoom
  without this; `touch-action` is enforced at the touch-input level regardless, and normal
  scrolling is unaffected since pan-x/pan-y stay allowed, only the zoom gesture is excluded.
- `design/game.js` — client rendering + the Colyseus connection (see "Client" below). No longer
  contains game rules — those live server-side now.
- `design/supabase-client.js` — shared Supabase client (publishable key, safe to expose; RLS is
  what actually protects data), plus shared helpers used by every page that shows real match/stat
  data: `ludoTimeAgo` (relative time strings), `ludoFetchStats` (games/wins/win-rate from
  `match_players`), `ludoFetchMatches` (a user's finished matches, newest first — opponent names
  are deliberately left out since `profiles`' RLS only allows reading your own row, so other
  players' `display_name` isn't resolvable client-side as things stand), and
  `ludoFetchPlayerCounts` (reconstructs each match's payout, since player count per match isn't
  stored directly), and `ludoIsAdmin` (checks `profiles.is_admin`). Loaded by every page under
  auth: `lobby.html`, `profile.html`, `history.html`, `wallet.html`, `waiting-room.html`,
  `board.html`, `admin.html`.
- `design/login.html` — real Supabase Auth (email/password signup+login only — the magic-link
  option was removed; it redirected to whatever the project's Auth → URL Configuration Site URL
  is set to, which is a stale `localhost` address, and fixing that is a dashboard/Management-API
  setting outside what this session's Supabase MCP tools can read or write, same root cause as
  the note below). Routes to `admin.html` instead of `lobby.html` after signing in if
  `ludoIsAdmin` is true. Has a "Forgot password?" button (`auth.resetPasswordForEmail`,
  `redirectTo` computed as `reset-password.html` relative to the current origin so it works both
  on GitHub Pages and local dev) — **the project's Auth → URL Configuration allowlist needs
  `reset-password.html` (or a wildcard covering it) added, or Supabase silently redirects to
  that same stale Site URL instead of landing there; not something settable via the MCP tools
  available in this session, only the dashboard or Management API.**
- `design/reset-password.html` — where the emailed reset link lands. supabase-js auto-detects the
  recovery token in the URL and establishes a session; no session means an invalid/expired link
  (shown as such, with a link back to `login.html`), not a form. On success, routes the same way
  `login.html` does (`admin.html` vs `lobby.html` via `ludoIsAdmin`).
- `design/admin*.html` — the admin side is now 10 real pages (same login form, no separate admin
  login; non-admins bounce to `lobby.html`): `admin.html` (dashboard), `admin-users.html`,
  `admin-user.html?id=` (360° view + actions), `admin-finance.html`, `admin-games.html`,
  `admin-referrals.html`, `admin-risk.html`, `admin-reports.html`, `admin-audit.html` (audit log,
  staff/roles, approvals) and `admin-settings.html` (money rules, switches, announcement, system
  health). All share `admin.css` + `admin-core.js` (`window.AD`: boot/auth guard/sidebar shell, `rpc`,
  `run`, SVG charts, tables, CSV) and the `ludoForm` popup from `ui-dialog.js`. See "Admin
  analytics & control" below.
- `design/lobby.html`, `profile.html`, `history.html`, `wallet.html` — all require a real session
  (redirect to `login.html` otherwise — `profile.html`/`history.html`/`wallet.html` had NO auth
  guard at all before this was fixed) and show real data: signed-in name/email, real wallet
  balance, real games-played/wins/win-rate, real per-match results (via the `supabase-client.js`
  helpers above), and a real merged transaction list on `wallet.html` (match stakes/winnings +
  real USDT deposits, time-sorted together — see "Crypto deposits" below; no more mock/fabricated
  entries in that list). `wallet.html`'s Deposit panel is a real USDT (BSC/BEP20) address + QR code
  (fetched from the game server, not the Colyseus WS connection — see "Crypto deposits"); Withdraw
  is a real request (see "Withdrawals"). `profile.html`'s Log Out now actually calls `auth.signOut()` (it previously
  just navigated away, leaving the session live). The fake "✓ Verified"/"Identity Verification
  (KYC)" badges on `profile.html` were removed rather than left fabricated — no such feature
  exists anywhere in the schema or backend. `profile.html` also has a Change Password panel
  (`auth.updateUser({password})`) — works for any signed-in user, admin or not, since it's the
  same page for everyone.
- `design/lobby.html` **gates every real-multiplayer tile behind a live game-server check** — a
  status badge (`#server-status-badge`) polls `GET {SERVER_URL}/health` (same `?server=`
  override/default-URL pattern as `game.js`/`waiting-room.html`, WS scheme swapped for HTTP) every
  4s while down, greying out (`.server-gated.disabled`: `opacity:.45; filter:grayscale(.4);
  pointer-events:none`) Quick Match/Create Room/Play vs Computer/Join-with-code/Join Room/Create Cash Room/both Cash Tables tiles
  until it succeeds — added after a real cold-start trace showed a player could tap straight into
  a dead room and only find out in the waiting room, a screen later, that the server wasn't up
  yet. **Rummy is deliberately not gated** (no `.server-gated` class) since it's fully client-side,
  no Colyseus/server involved at all. Once healthy, polling continues every 30s in the background
  (not just until first success) so the tiles re-grey if the server drops again mid-visit rather
  than staying falsely enabled for the rest of the session.
- `design/stake-confirm.html` — real 2/4-player table-size picker, forwards the choice via
  `?players=` through to `waiting-room.html`. Every lobby entry point (Cash Tables, Quick Match,
  Create Room, Join Room) routes through it — none of them skip straight to `waiting-room.html`.
- `design/waiting-room.html` — joins the real Colyseus room immediately (real Supabase Auth
  session required, same as `board.html`) and renders the live player list off `room.state`
  (names, colors, connected/waiting status) — no longer a static mockup. Once every seat is
  connected it hands its live connection off to `board.html` via `room.reconnectionToken`
  (stashed in `sessionStorage`) instead of a fresh `joinOrCreate`, which would otherwise double
  up on the same room; `board.html` resumes with `client.reconnect()` and retries a few times
  since there's no hard ordering guarantee that the server's finished processing the handoff
  leave before the resume attempt lands (a bare single attempt measurably races and fails).
- `design/board.html` — the actual game; loads `game.js`, `supabase-client.js`, and the
  `colyseus.js` client SDK from CDN.
- `design/rummy-rules.js` — a standalone, dependency-free Rummy rules engine (UMD-wrapped: a
  `window.RummyRules` global in the browser, `module.exports` under Node, so it's unit-testable
  outside a browser too). Implements real Indian/Points Rummy: a 2-deck + 4-printed-joker 108-card
  pack, a randomly-drawn wild-joker rank each round (any suit, plus the printed jokers), meld
  detection (pure sequences, wild-completed sequences, sets — with Ace-low **and** Ace-high
  sequences supported, e.g. both `A-2-3` and `Q-K-A`, but never the `K-A-2` wrap-around), full
  13-card declare validation (exact-cover backtracking requiring the real rule: all cards grouped
  with zero leftover, ≥2 sequences, ≥1 of them pure), and loser scoring via a bitmask DP
  (`computeBestGrouping`) that maximizes points removed subject to needing a pure sequence to
  count for anything — a hand with no achievable pure sequence takes the flat 80-point "full
  count" penalty regardless of what its cards actually add up to (a real rule, and a bug this
  session's own tests caught: an early draft capped the penalty at the hand's own total instead of
  the flat 80). Also caps deadwood at 80 even *with* a pure sequence secured (a cheap pure
  sequence can still leave 80+ points of expensive cards ungrouped — another bug the randomized
  stress test below caught). Since a card matching the wild rank is ambiguous — usable at face
  value *or* as a substitute — meld detection branches over every such card's two interpretations
  rather than assuming one. Also carries the **Pool Rummy** bookkeeping layer (see the
  `rummy-board.html` entry below for the gameplay side): `POOL_SIZES` (`[51, 101, 201]`),
  `createPoolPlayers`/`applyPoolHandResult`/`activePoolPlayers`/`isPoolOver` for cumulative
  scoring and elimination across several hands (a loser's points accumulate hand over hand;
  reaching/crossing the pool cap — `cumulative >= poolLimit`, not `>`, matching the real rule —
  eliminates that seat; last one active takes the entry-fee pot), and `firstActiveFrom(start,
  count, poolPlayers)` to pick the next non-eliminated seat both for who opens each hand and for
  turn order, wrapping around and skipping eliminated seats without needing to resize/reindex the
  players array mid-pool. Deliberately not modeled: real-platform re-entry/second-chance rules.
  **Verified with 48 automated tests** (`node design/rummy-rules.test.js` — no browser needed):
  known pure/impure/Ace-edge sequences and sets, a full valid 13-card winning hand, hands that
  fail for each real reason (only 1 sequence, zero sequences, two sequences neither pure, an
  ungroupable leftover card), deadwood math against hand-computed expected values, `dealNewRound`
  accounting for all 108 cards, a 25-round (100-hand) randomized stress test asserting every
  grouping partitions its hand exactly once with no gaps/overlaps and deadwood always lands in
  `[0, 80]` — this test is what caught both scoring bugs above — and 18 Pool-specific tests
  (accumulation, the `>=` elimination threshold, an eliminated seat's score freezing regardless of
  further hand results, `firstActiveFrom` skipping/wrapping correctly including down to a sole
  survivor, and a hand-verified 4-hand simulated pool lifecycle reaching exactly one survivor).
  Performance: ~7ms per `computeBestGrouping` call on a 14-card hand in Node, comfortably fast
  enough to run on every hand change in the browser.
- `design/rummy-lobby.html` + `design/rummy-board.html` — a **playable practice table**, with
  two selectable game modes (**Points Rummy** and **Pool Rummy**): real Rummy rules (via
  `rummy-rules.js`) against simple computer opponents, entirely client-side, no
  backend/Colyseus/Supabase involved and no real money at stake — built this way specifically so
  the rules could be verified by actually playing, rather than trusting an unplayed mockup or a
  rules explanation. A yellow banner and a "practice only, nothing touches your real wallet" note
  in the results modal(s) keep this honest on-page. Reachable from `lobby.html` via an "Other
  Games" section (a single `tile-wide` linking to `rummy-lobby.html`, reusing the same
  `.tile`/`tile-join` pattern as the "Join with code" tile above it) — this was missing for a
  while after gameplay was added (the pages started as unlinked design mockups reachable only by
  direct URL, and stayed that way past the point where that stopped making sense once they became
  a real playable feature); the wallet chip stays a static demo figure (₹250.00) since no real
  balance is touched.
  - `rummy-lobby.html`: a `.mode-picker` toggle switches between the two modes' pickers (only one
    section visible at a time, both built from the same `.tile`/`.action-grid` chrome as the rest
    of the app). **Points Rummy**: points-value picker (₹1/₹2/₹5 per point). **Pool Rummy**: a
    pool-size picker (51/101/201 — `RummyRules.POOL_SIZES`) and an entry-fee picker (₹50/₹100/₹200
    — each player's fixed buy-in into the pot, unrelated to per-hand scoring). Both modes share a
    2/4-player table-size picker (not 2/6 as originally mocked up — `rummy-board.html`'s felt
    template only has 3 opponent slots, so 4 total players is the real ceiling) and a live-updating
    summary card (max-loss-per-round for Points; pool size/entry/total pot for Pool). "Start Table"
    links to `rummy-board.html?mode=points&players=&value=` or
    `rummy-board.html?mode=pool&players=&pool=&entry=` depending on the toggle (`rummy-board.html`
    defaults to Points / 4 players / ₹1 if loaded without any params at all).
  - `rummy-board.html`'s **shared turn loop** (identical for both modes — the mode only changes
    what happens once a hand ends): `RummyRules.dealNewRound(playerCount)` deals 13 cards each;
    you draw (closed deck or discard pile), then Discard or Declare; bots (`Jilna`/`Ravi`/`Sana`,
    or just `Ravi` in 2-player mode) take their turns automatically on a short delay (`?fast=1`
    collapses this to ~15ms, used only by automated tests) using `botChooseDrawSource`/
    `botChooseDiscardIndex`/`findDeclareOption` from the rules engine, looping until control
    returns to you or someone declares. A `turnToken` counter is bumped on every new hand and
    checked inside the async bot loop so dealing a fresh hand cancels any still-running bot-turn
    loop from the previous one instead of two hands' timers racing. `advanceTurn()`/`pickStarter()`
    branch on mode: Points Rummy just does `(currentPlayerIdx + 1) % playerCount` and always starts
    with you (a deliberate simplification — real Rummy rotates the dealer); Pool Rummy instead uses
    `RummyRules.firstActiveFrom` so eliminated seats are transparently skipped in turn order — no
    other turn-loop code needed to know or care that a seat is out.
  - **Your hand is always auto-arranged, not just sorted**: every hand mutation (draw, discard, a
    fresh deal) calls `arrangeHand()`, which runs `computeBestGrouping` and reorders the hand into
    its best-found groups — pure sequences first, then other sequences, then sets, then deadwood
    — with a colored border per card (green/blue/purple/red respectively) and a small legend, plus
    a gold ring + ★ badge on any card matching the wild rank (it can be played at face value *or*
    as a substitute). This turns the hand display into a rules trainer: a player who doesn't know
    the rules can still see which of their cards go together without being told. A hint line above
    the hand reports the live deadwood total or "✓ Ready to declare!". Card selection is tracked
    by the card's own `id` (not its array index), specifically because re-arranging after every
    mutation would otherwise silently move whatever the player had selected onto a different card
    at the same index.
  - **The card you just drew gets its own highlight**, separate from the meld-color rings and the
    selected/`lifted` state — reported as confusing ("which card did I just get?") since a draw
    immediately re-arranges the whole hand into its best grouping, so the new card can land
    anywhere and visually blend into whichever group it joined. `lastDrawnCardId` (tracked by id,
    same reasoning as `selectedCardId` above) is set in `drawFor0()` right when the card is pushed
    into `state.hands[0]`, and `renderHand()` adds a `.just-drawn` class to that card wherever
    `arrangeHand()` placed it. Deliberately an `outline` rather than another `box-shadow` variant:
    every meld-color ring (`.meld-pure`/`.meld-seq`/`.meld-set`/`.deadwood`/`.wild-rank`) already
    works by fully replacing `box-shadow` on that shared class combo, so a same-mechanism
    "just drawn" ring would just get overridden by whichever meld color also applies — `outline`
    is a separate rendering layer that always shows regardless. Cleared (`lastDrawnCardId = null`)
    on discard and on a fresh deal, so it only lingers for the actual window it's useful: after a
    draw, until you've decided what to do with it — clicking around to inspect other cards first
    doesn't clear it. A brief `outline-width` pulse (2 iterations, ~2s) draws the eye to it, then
    it settles into a steady ring rather than fading away while the player's still deciding.
  - **The hand can also be manually reordered by drag**, on top of the auto-arrange — a player
    asked for this specifically so cards they'd already mentally grouped (e.g. a natural low-high
    run) could be laid out in their own preferred order rather than whatever `arrangeHand()`
    picked. Implemented with pointer events (`pointerdown`/`pointermove`/`pointerup` on
    `document`, not native HTML5 drag-and-drop, which doesn't support touch) so it works with a
    finger on the phone-width layout this app targets, not just a mouse. A `DRAG_THRESHOLD_PX`
    (8px) gate distinguishes a real drag from a plain tap — same pointerdown/up pair, decided only
    once the pointer lifts by how far it actually moved — so tap-to-select-for-discard keeps
    working unchanged as its own `click` listener; a real drag doesn't rebuild the DOM mid-gesture
    (the dragged card just gets a live `transform: translate(...)`, tracked via `findHoverIndex`'s
    nearest-card-center search over every `.pcard` on each `pointermove`), so the same element
    keeps receiving events for the whole gesture, and only on release does `state.hands[0]`
    actually get spliced into the new order. `retagHandInPlace()` (a sibling of `arrangeHand()`,
    sharing its grouping search via `computeMeldsSorted()`) recomputes each card's meld-color tag
    for whatever order the drop just produced, *without* re-sorting the array back into group
    order — reordering never changes which cards are melded together or the hand's deadwood total
    (`computeBestGrouping` works over the card set, not its order), so this can never disagree
    with what `arrangeHand()` itself would have found. The "↕ Arrange" button still calls the
    original `arrangeHand()` via `renderAll()` unchanged, so it now doubles as "reset to
    auto-order" after a manual drag. **A real bug caught while wiring this up**: a drag's release
    sometimes still triggers the browser's own trailing `click` event (which would otherwise
    re-toggle discard-selection right after a reorder) — a `suppressNextClick` flag swallows that
    one click, but a first version reset it on a fixed `setTimeout`, which raced: this drag's own
    `pointerup` handler rebuilds the hand's DOM synchronously (removing the dragged element)
    *before* the browser gets to dispatch that trailing click, so it often never arrives at all —
    leaving the flag `true` for up to 300ms and silently swallowing the *next*, entirely unrelated
    tap if it landed in that window. Caught by a scripted real-pointer-event test (drag, then
    immediately tap a different card) rather than by reasoning about the timing on paper. Fixed by
    resetting the flag at the start of every new `pointerdown` instead of on a timer — a truly new
    gesture is then never affected by a leftover flag from a previous one, however long ago.
    Verified with real `page.mouse` pointer sequences (not the FAST-mode `?fast=1` test suite,
    which selects cards via a raw DOM `.click()` call and doesn't exercise the drag path at all):
    dragging a card to a new position, a plain tap still selecting for discard afterward, and
    dragging an already-selected card elsewhere not accidentally deselecting it. Confirmed the
    full existing points/pool e2e regression suite (which does rely on that raw `.click()` path)
    still passes unchanged, since the drag layer is additive to the existing `click` listener
    rather than a replacement for it.
  - **The drag also live-highlights whichever card's spot you're about to take**, not just
    snapping into place on drop — reported as needed since dropping blind (no feedback until
    release) made it hard to tell where a card would actually land mid-gesture.
    `findHoverIndex()` (already computing `dragCtx.hoverIndex` every `pointermove` for the drop
    itself) now also returns that index's element, and a `.drag-target` class is added/removed on
    it as the hovered card changes — diffed against the *previous* hover index first, so the class
    only actually toggles when the target genuinely changes, not on every single pixel of pointer
    movement. Deliberately a `filter: drop-shadow(...)` glow rather than another `box-shadow` or
    `outline` variant: `box-shadow` is already fully claimed by the meld-color rings (each class
    combo replaces it outright, so a drag-target ring in that same mechanism would just get
    overridden by whichever meld color a card also has) and `outline` is already claimed by the
    just-drawn highlight — `filter` is a wholly separate rendering layer, so it always shows
    regardless of what else is going on with that card. No native/two hand-drawn "gap" indicator
    between cards — the glow on the target card itself is the whole indicator, kept simple since
    other cards don't visually shift out of the way until the actual drop (mid-drag reordering of
    the rest of the hand was scoped out as more complexity than the ask needed). Verified with a
    scripted drag confirming the highlight appears on the correct card as the pointer moves near
    it, moves to a new card as the pointer moves further, and clears entirely on drop — plus a
    screenshot of a real mid-drag frame showing the glow.
  - **Declare is forgiving but honest**: clicking Declare searches all 14 cards (preferring to
    keep whichever card the player tapped, if any) for a removal that makes the remaining 13 a
    valid declare (`findDeclareOption`) — the player doesn't have to manually figure out which
    card to discard to win. If no such arrangement exists, a `confirm()` dialog states plainly
    that this isn't a valid hand yet and declaring anyway costs the 80-point penalty, rather than
    silently blocking the button or silently declaring wrong.
  - **A shared `endHand()` handles every hand's conclusion** for both modes, computing
    `scoreLosers()`/the invalid-declare penalty once. **Points Rummy**: this *is* the round —
    `showPointsResultModal()` renders the final points/₹ breakdown immediately, with Play Again /
    Back to Rummy Lobby. **Pool Rummy**: the hand's points fold into `poolPlayers` via
    `RummyRules.applyPoolHandResult` (an already-eliminated seat's contribution is forced to 0,
    checked against the *pre-hand* eliminated snapshot so a seat crossing the cap on this very
    hand still counts its real points for it) and the match continues:
    - A **Pool Standings panel** (`#pool-standings`, above the felt, visible for the whole match)
      lists every player's running total and pool cap, with eliminated rows struck through — the
      one piece of UI that makes Pool Rummy's defining mechanic (accumulation + elimination)
      actually visible while playing, not just at the end.
    - If `RummyRules.isPoolOver(poolPlayers)` (exactly one seat still active), `showPoolCompleteModal()`
      shows the sole survivor, final per-player point totals, and the real payout (survivor
      `+₹(entryFee × playerCount)`, everyone else `-₹entryFee` flat — pot-based, not proportional
      to how badly they lost), with New Pool (resets `poolPlayers` fresh via
      `createPoolPlayers` and deals) / Back to Rummy Lobby.
    - Otherwise `showHandResultModal()` shows this hand's result and, if **you're** still active,
      a "Next Hand →" button; if you were just eliminated, no button — a short readable pause
      (`?fast=1`-aware, ~30ms in tests vs. 1800ms live) then auto-continues to the next hand as a
      spectator, since bot-only hands need no input from you. Once you're eliminated,
      `renderAll()` hides your entire hand/action-bar (`#hand-section-content`) behind a
      `#you-eliminated-banner` ("watching the rest play out…") instead of showing a dead, unusable
      hand — and opponent felt slots get an `.eliminated` (dimmed) treatment + an "OUT" label in
      place of their card count, driven by the same `poolPlayers[i].eliminated` flag.
  - **Deck exhaustion**: `ensureClosedDeckNotEmpty` reshuffles the discard pile (minus its top
    card) back into the closed deck whenever the closed deck runs dry — never a hard crash, since
    closed-deck-count + discard-pile-count is a fixed invariant (the 108-card pack minus the 52
    cards currently in hands and the 1 wild indicator) that can only be zero on *both* sides
    simultaneously if the whole pack were gone, which the game's flow makes impossible (every turn
    always nets exactly one card into the discard pile).
  - **Animation + sound**: shuffle/deal at the start of every hand, and every draw/discard
    (yours and every bot's) fly a card between two on-screen points instead of the state just
    snapping — plus a full synthesized sound set (shuffle riffle, deal flick, card-move flick, win
    chime, elimination tone) built the same way `design/game.js`'s dice sounds already are: plain
    Web Audio oscillators/noise bursts, no audio files.
    - `dealHand()` (now `async`) plays a ~650ms shuffle jitter (`.closed-deck.shuffling`, a CSS
      keyframe rotating/translating the card-back stack) with the shuffle sound, *then* deals —
      generic card-back clones fly from the deck **round-robin to every seat**, one card at a time
      going around the table 13 times (`playerCount * 13` flights total, `~38ms` apart, several in
      flight at once) with a deal-flick sound each — not just into your own hand while opponents'
      piles silently jump to their final count. Each opponent's mini card-back stack/count grows
      live as their cards land (`backsHtml(round + 1)` / `${round + 1} cards`, reset to 0 at the
      start of the deal); only once every seat has all 13 does your own, fully-arranged hand get
      revealed in one shot (still not animated card-by-card into its exact final post-arrangement
      slot — that part stays a reveal, not a flight). An earlier version only flew cards into your
      own hand and left opponents' piles snapping straight to their final count — reported as "the
      shuffle only shows to me," fixed by this round-robin loop.
    - `flyCard(fromEl, toEl, innerHtml, durationMs)` is the shared primitive: a temporary
      `position:fixed`, `pointer-events:none` clone (`.flying-card`) transitions from one element's
      `getBoundingClientRect()` to another's, then removes itself. Your own discard flies the real,
      face-up selected card; every other flight (draws, bot discards) flies a generic card-back,
      since the source/destination piles are already either hidden (opponents' hands) or already
      visible (the deck/discard pile itself).
    - A `uiBusy` lock guards your three action entry points (draw via deck/discard-pile click,
      Discard, Declare) against a rapid double-click firing the same action twice while its flight
      is still in progress — `phase` itself only flips *after* the animation resolves, so without
      this a second click landing mid-flight would read the still-stale `phase` and race a second
      draw/discard against the first.
    - **Everything collapses to genuinely instant under `?fast=1`** (the flag the automated test
      suite already used) — `flyCard` returns `Promise.resolve()` immediately with no DOM clone at
      all, and every `sfx*()` call no-ops. This isn't just a nice-to-have: a first attempt kept a
      fixed `durationMs + 20` `setTimeout` buffer (to let a CSS transition finish before removing
      the clone) plus a `requestAnimationFrame` hop *even under FAST*, and that alone — several
      real milliseconds of unavoidable wall-clock time per flight — was enough to break the
      existing e2e test scripts' fixed short `sleep()`-after-click margins, intermittently
      selecting/discarding a card before the draw's hand-mutation had actually landed. Caught by
      rerunning the standing test suite after adding animations (not by reasoning about the
      timings on paper) and fixed by making the FAST path skip the animation machinery outright
      rather than just shortening its duration.
    - **Shuffle sound reliably plays now, not just card-move sounds**: `getAudioCtx()` lazily
      creates and caches a single `AudioContext`, and browsers start any `AudioContext` in a
      `suspended` state until a real user gesture has happened on the page. `dealHand()` fires
      automatically on page load with no gesture behind it, so that very first shuffle's sound is
      unavoidably silent (expected, harmless — one hand's worth of silence) — but because the
      *same cached, still-suspended* context was being reused for every later shuffle too (Play
      Again / Next Hand / New Pool), and nothing ever actually resumed it, shuffle sound stayed
      silent for the rest of the session even though draw/discard sounds worked fine (those play
      from click handlers that happen to also be the moment a browser *would* auto-resume a
      context passed through `.resume()` — shuffle's own `sfxShuffle()` call had no such resume
      anywhere near it). Fixed with a one-time `pointerdown` listener on `document` that resumes
      the context on the page's first tap/click, so it's already `running` well before any
      post-load shuffle plays. Also bumped the shuffle noise bursts' `peak` gain (0.06/0.05/0.04 →
      0.09/0.08/0.07) so it's clearly audible against the (louder) card-move sounds rather than
      easy to miss as "no sound" even once it was actually playing.
    - A `trophy-bounce` CSS keyframe (scale+rotate+fade-in, `.5s`) on the modal's icon runs on
      every result modal (win, invalid-declare, pool-complete) for a bit of impact on the moment a
      hand/pool concludes.
    - Verified in real (non-`?fast=1`) headless Chromium: screenshotted the shuffle jitter, the
      deal (multiple card-backs genuinely mid-flight at once), a real face-up card mid-flight on
      your own discard, a bot's flight to/from its felt slot, and the settled win modal with the
      trophy-bounce class applied — zero page/console errors in every run. Also timed a bot's full
      turn end-to-end in real mode (~1.8–2s: two `STEP_MS` pauses plus two ~280ms flights, matching
      the constants exactly) to confirm consecutive bot turns were genuinely progressing and not
      stalled — an earlier debugging pass mistook this for a stuck game purely because a test
      script's own "unchanged status text" stall-detector fired before a bot's turn had had time to
      naturally complete.
  - **Bug caught building Pool Rummy**: the "Last hand: …" line in the pool-complete modal stripped
    the leading trophy/cross emoji with `headline.replace(/^[🏆❌]\s*/, '')` — a regex *character
    class* containing multi-code-unit emoji without the `u` flag splits each into its separate
    surrogate units, so the class only ever matched half of one, corrupting the string into `�` at
    render time in every real browser run. Fixed by switching to an alternation
    (`/^(🏆|❌)\s*/`), which matches each emoji as a whole literal substring regardless of the `u`
    flag — caught by actually reading a real Chromium-rendered playthrough's text, not by the
    regex looking reasonable in isolation.
  - **Verified end-to-end in real headless Chromium**, not just unit-tested. Points Rummy: scripted
    full playthroughs (`?fast=1`) in both 4-player and 2-player mode, each running until the
    round-end modal opens, checking the score-row math sums correctly against the displayed payout
    and that "Play Again" deals a genuinely fresh round (reset deck count, hand size); a dedicated
    run forcing the "declare anyway?" invalid-declare path end-to-end including the confirm()
    dialog; repeated runs (10+) with zero console/page errors and turn counts varying naturally (4
    to 70+) confirming the bots aren't stuck in a fixed pattern. Pool Rummy: scripted full pools
    (4-player and 2-player, 51-point cap for a fast-resolving test) played hand-by-hand to actual
    completion multiple times — confirming the standings panel updates correctly each hand, a
    seat's cumulative score freezes exactly at its elimination hand and matches the engine's own
    unit-tested math, the "Next Hand"/spectator-auto-continue branching triggers correctly
    depending on whether seat 0 is still active, the pool always resolves to exactly one survivor
    with correct final pot payouts — 2-player pools always end the instant either seat crosses the
    cap (the only possible outcome once one of two seats is eliminated), but *how many hands* that
    takes varies with the actual scores and isn't always 1; an earlier version of this note
    over-claimed "resolves in exactly 1 hand" from only having observed short runs — a later run
    legitimately took 40+ hands without either side crossing 51, which turned out to be real
    variance (confirmed by watching cumulative scores keep climbing over more hands, not a stuck
    game) rather than a bug — and "New Pool" genuinely resets cumulative
    scores/elimination state before dealing again; a dedicated repeated-seed run specifically to
    capture the "you're eliminated, mid-pool" spectator banner and confirm the eliminated felt
    slot's dimmed/"OUT" treatment renders correctly. No horizontal overflow at 390/420px in any
    mode/player-count combination tested. Page-scoped CSS for the card/felt rendering lives in each
    file's own
    `<style>` block rather than `styles.css`, since a playing-card table shares little visually
    with the Ludo board grid. **Fixed while building this** (from the earlier mockup phase, still
    true): `.rummy-page`
  (`rummy-board.html`) originally had only `max-width:720px; margin:0 auto;` with no explicit
  `width` — since it's a flex item of `.app` (`display:flex; flex-direction:column`), the auto
  side-margins disable flexbox's default cross-axis stretch (per spec, auto margins on a flex
  item's cross axis override `align-items:stretch`), so it was shrink-to-fitting to its widest
  child's content instead of the viewport — overflowing the page horizontally on mobile. Fixed by
  adding an explicit `width:100%` (plus `box-sizing:border-box` for the padding), verified by
  measuring `document.body.scrollWidth` against `window.innerWidth` before/after in a real
  headless-Chromium run at 390px and 420px widths (390/420 clean after the fix, was 502 before) —
  this exact shrink-to-fit trap doesn't affect any other page in the app, since no other page
  combines a flex `.app` ancestor with an unconstrained-width block using `margin:0 auto`
  centering. **The hand itself renders as two explicit rows, not one horizontally-scrolling
  row**: it originally used a single `overflow-x:auto` flex row (matching `.players-panel`'s
  established scroll-strip pattern elsewhere in the app), but for a 13-14 card rummy hand that
  hid roughly half the hand off-screen behind a scroll gesture — fine for a strip of player
  avatars, not for cards the player needs to see all of at once to plan a discard. `renderHand()`
  now splits `hand` into two roughly-even halves (`Math.ceil(hand.length / 2)` so an odd count
  puts the extra card on top, e.g. 7/6 for 13 cards) and renders each half as its own `.hand-line`
  flex row with its own independent overlap (`margin-left:-14px`, reset to 0 on each line's own
  first card — letting the CSS wrap a single flex row instead would overlap the first card of
  row 2 under the last card of row 1, since the negative margin doesn't know a wrap happened).
  Group gaps and click-to-select indices are computed per-line but still index into the flat
  `hand` array correctly (`lineOffset + j`). Re-splits automatically on every re-render, so
  drawing a 14th card rebalances to 7/7 rather than leaving a lopsided 7/7-turned-8/6. Verified in
  a real headless-Chromium run: no horizontal overflow at 390px, correct 7/6 → 7/7 split across a
  draw, and selecting a card in the second row still lifts the right one.
- **Landscape table layout** (`rummy-board.html`): a real, CSS-media-query-driven second layout
  for the SAME page and the SAME game state — never a separate mockup or a separate DOM, since a
  player approved a standalone mockup (`rummy-board-landscape-mockup.html`, now deleted — its job
  was done once this shipped) proposing exactly this, closer to how RummyCircle's own landscape
  table looks. Gated on `@media (orientation: landscape) and (max-height: 520px)` — the height cap
  specifically so a landscape *desktop* browser window (wide AND tall) doesn't trigger phone-table
  styling meant for an actual rotated phone's short viewport. What changes, all pure CSS restyling
  of the existing elements: opponents shrink into a slim always-visible top row instead of
  portrait's larger cards; the deck/wild/discard center row gets more breathing room and the
  status strip moves to an absolutely-positioned corner tag (freeing a whole line of vertical
  space); the hand's cards get noticeably bigger (`.pcard` 54×75 vs. portrait's 46×64); and
  `#hand-section-content` becomes a CSS grid docking the action buttons (Arrange/Discard/Declare)
  in a column beside the hand instead of a full-width bar under it — landscape has width to spare
  and almost none of the scarcer resource, height. The Pool Standings panel's rows go from stacked
  to `flex-wrap`ped so they don't eat a full column of height either. One thing CSS alone can't do:
  `renderHand()`'s portrait behavior deliberately splits the hand into two rows (see that function's
  own entry above) so the whole hand stays visible without a portrait-width scroll — in landscape
  that split is unnecessary (the extra width easily fits all 13-14 big overlapped cards in one row)
  and would only waste vertical space fighting the two-row CSS, so `renderHand()` checks
  `isLandscapeMode()` (`window.matchMedia` on the *identical* media-query string the CSS uses,
  kept in sync on purpose) and skips the split entirely when landscape is active. A
  `landscapeQuery.addEventListener('change', ...)` re-renders the board the instant a real device
  crosses the portrait/landscape boundary — verified with a live viewport-resize test mid-game:
  the hand correctly re-splits to two rows on rotating to portrait and back to one row on rotating
  back, with no page reload. Two inline `style="width:…; height:…"` attributes (the wild-joker
  indicator card, both in the static HTML and in `renderWildIndicator()`'s own JS template) had to
  move into a `.joker-chip .pcard` CSS rule first — an inline style always wins over any stylesheet
  rule regardless of media query, so leaving it inline would have silently defeated the landscape
  override for that one card. Verified end-to-end in real Chromium at real phone landscape sizes
  (844×390, 932×430, and a narrower 740×360 with a full 14-card hand) in both 2-player and
  4-player tables: zero horizontal overflow, a full hand played start-to-finish with real gameplay
  (draw/discard/declare, pool standings updating), manual drag-reorder and the just-drawn highlight
  both still working at the bigger card size, and the shuffle/deal flight animation correctly
  landing on the resized opponent/deck/hand positions (`flyCard()` reads element positions live via
  `getBoundingClientRect()`, so it never needed any changes itself). The full existing points/pool
  e2e regression suite (fixed at a tall 390×900 test viewport, so `max-height:520px` never matches)
  re-ran clean — confirms portrait is completely unaffected by any of this.
  - **The felt and the hand read as one continuous green table**, not a green card with a separate
    cream card stacked under it — a player asked for this specifically ("keeping my hands as well
    into the green and make the green table more big"). `.felt` and `.hand-section` are still two
    separate sibling elements (nothing moved in the DOM), but in the landscape media query
    `.hand-section` picks up the same dark-green gradient `.felt` uses, the two share a flat 6px
    seam where they meet with zero gap between them, and only the true outer corners (top of the
    felt, bottom of the hand) keep the big rounded radius — so they read as one shape with a subtle
    crease, not two. Every text color inside `#hand-section-content` (the "Your Hand" title, the
    card count, the deadwood hint, the legend) flips from the portrait dark-on-cream colors to
    light-on-green ones inside the same media query, since it's no longer sitting on the page's
    cream background. Also tightened the outer chrome (`.rummy-page` padding, the header's margin)
    further, so the merge isn't the only thing making the table read as bigger. Verified in real
    Chromium (844×390 and a narrower 740×360 with a full 14-card hand, both Points and Pool mode):
    zero overflow, the enabled Declare button's orange gradient still pops against the green, the
    just-drawn highlight and manual drag both still visible/working at the merged layout, and the
    full e2e regression suite (portrait-only test viewport) unaffected.
  - **Landscape is the only playable mode for this table** — a player asked specifically for
    landscape-*only*, not landscape-as-an-option: portrait now shows a full-screen "Rotate your
    phone to play" block (`#rotate-block`) over literally everything, with a link back to
    `rummy-lobby.html` so it's never a dead end. Deliberately a CSS `@media (orientation: portrait)
    and (max-width: 900px)` block-and-ask, not the Screen Orientation API's `lock()`: that API only
    works inside an already-fullscreen context (an installed PWA in `standalone`/`fullscreen`
    display mode — a plain browser tab can never call it) and iOS Safari doesn't implement it at
    all regardless of install state, so it can't be relied on to actually force anything
    cross-platform — the block-and-ask works identically in a browser tab or an installed PWA, on
    any platform, which a real orientation lock provably can't. Paired with `max-width` so a
    portrait-*shaped* desktop window doesn't get a phone-only prompt, same reasoning as the
    landscape table query's own `max-height` pairing. Skipped entirely under `?fast=1` (via a
    `body.fast-test` class added in JS right next to where `FAST` itself is read, since the
    automated test suite runs in a portrait 390×900 viewport and needs to actually click the
    board) — CSS alone can't read a query-string flag, hence the class rather than folding this
    into the media query itself. **A real bug caught while building this**: the overlay's first
    z-index (100) sat *below* `.flying-card`'s (200), so a card mid-flight during the initial
    auto-dealt hand visibly poked through the "rotate your phone" screen — caught by a real
    screenshot taken mid-deal in portrait, not by the z-index numbers looking reasonable in
    isolation; fixed by raising the overlay's z-index above the flight layer. Verified: the block
    shows and fully covers in a real portrait viewport (including mid-deal, after the z-index fix),
    stays hidden in landscape, stays hidden under `?fast=1` even in a portrait test viewport, and a
    live viewport resize toggles it correctly in both directions with no reload — plus the full
    e2e regression suite re-ran clean, confirming automated tests are genuinely unaffected.
  - **The landscape table is now full-bleed** — the whole screen IS the felt, not a big green card
    on the page's cream background anymore. `html, body { overflow: hidden; height: 100% }` (the
    page can never scroll — there's nothing below the fold to scroll to), `body` carries the felt's
    gradient plus an `inset box-shadow` vignette for a richer look, `.app`/`.rummy-page` drop their
    max-width/bottom-padding and `.rummy-page` becomes a `100dvh` column flexbox so every region
    (header, pool standings, felt, hand) gets sized to actually fit instead of overflowing. The
    header (Exit link, title, wallet chip) and the Game Log — previously outside/below the green —
    both moved onto the shared background too: header text flips to white/light, and the log
    becomes a small floating pill fixed at the bottom-left corner (`position: fixed`, so it's
    outside `.rummy-page`'s flex height budget entirely and can never be *why* the page needs to
    scroll) that expands into an overlay on tap rather than an in-flow panel that pushes anything
    down. **Two real bugs caught wiring the log toggle up, neither found by reasoning about the
    CSS on paper:**
    1. The toggle button uses the base stylesheet's `width:100%`, but `.log-panel` is
       `position:fixed` with only `left`/`bottom` set, so its own width is shrink-to-fit around its
       content — a `100%`-width child inside a shrink-to-fit parent resolves against an
       ambiguous/zero basis and collapsed the button's real clickable area to nothing. Fixed with
       `width:auto; display:inline-flex` on the button in landscape instead.
    2. Even after that, a real Playwright click still failed with "the ancestor intercepts pointer
       events." Cause: `styles.css`'s own `@media (min-width:761px)` block — written for the Ludo
       board's desktop 3-column layout, where the log sits permanently open in a side column —
       sets `.log-toggle { pointer-events: none }` and `.log-body { max-height:130px !important }`
       globally, not scoped to that board's own page. Any real phone in landscape is comfortably
       over 761px wide, so that rule was *also* matching here: the toggle rendered with a normal
       rect but had zero hit-testing, and the log body sat permanently expanded at 130px — both
       silently defeating this design. Fixed with `!important` counter-rules in this page's own
       landscape block (`pointer-events: auto !important`, explicit `max-height` for the open/
       closed states) — needed `!important` right back, since equal specificity + equal importance
       falls back to source order, and this page's own `<style>` block loads after `styles.css`.
    Verified in real Chromium at 844×390, a narrower 740×360 with a full 14-card hand, and 2-player
    mode: zero horizontal *or* vertical overflow (`body.scrollHeight === innerHeight` exactly) in
    every case, the log pill actually clickable and expanding into a real overlay without changing
    page height, the portrait rotate-block still fully covering this new full-bleed styling, and
    the full existing e2e regression suite re-ran clean throughout.
    - Reported right after shipping the full-bleed layout: the hand's bottom card row was visibly
      overlapping the floating Game Log pill. Cause: `#hand-section-content`'s grid rows were
      being stretched/centered to fill whatever leftover height `.hand-section`'s `flex:1 1 auto`
      gave it (the CSS grid default, `align-content:normal`, effectively stretches auto-height
      rows into unused container space rather than leaving it at the bottom) — pushing the card
      row low enough to reach the pill's fixed corner position. Fixed with `align-content: start`
      (pins all rows to the top, leaving any leftover height harmlessly below the cards instead)
      plus a `padding-bottom: 44px` safety clearance on the grid itself. Verified with a real
      geometry check (`cardBottom < logTop`, not just a screenshot) confirming zero overlap, and
      the full e2e regression suite re-ran clean.
    - **Closed deck, wild-joker indicator, and discard pile now render at the same size as the
      hand's own cards** (54×75, matching `.pcard`) — a player asked for this specifically so
      every card on the table reads at one consistent size instead of the center-row cards
      looking noticeably smaller (they were 40×56, and the wild-joker chip smaller still at
      26×36 with an 11px pip font) than the hand below them. `.closed-deck`/`.closed-deck
      .card-back`/`.joker-chip .pcard`/`.discard-pile .pcard, .discard-pile.empty` in the
      landscape media query block all changed to `width:54px; height:75px`, with `.joker-chip
      .pcard .pip` bumped to the hand's own 23px so the wild rank's pip glyph scales with the
      bigger card rather than looking undersized inside it. Verified in real headless Chromium at
      844×390 (4-player Points and 2-player Pool) and the narrower 740×360 (4-player, full 14-card
      hand): a live `getBoundingClientRect()` check confirms all four card types measure exactly
      54×75, zero horizontal/vertical overflow in every case, and the full existing points/pool
      e2e regression suite (portrait-only test viewport, unaffected by this landscape-only change)
      re-ran clean.
- `design/index.html` — no longer the design-mockup index (removed); a silent redirect stub to
  `login.html`, since static hosts (Render included) serve `index.html` for the bare site root
  regardless of what `manifest.json` says.
- `design/manifest.json` + `design/icons/` — PWA manifest and app icons (installable to a phone
  home screen). `start_url` is `login.html`, not `index.html`.
- `server/` — the Colyseus + Supabase-persistence backend (see `server/README.md`).
- `render.yaml` — Render Blueprint defining both production services: `ludo-server` (the Colyseus
  backend, Docker) and `ludo-client` (a static site publishing `design/`, no build step). Both
  auto-deploy on push to `main`. Live at https://table-kings.onrender.com/ (GitHub Pages retired —
  see "Deployment config / hosting" above).

## Client (`design/game.js`)

Purely a renderer + network client now — **all game rules moved server-side** (`server/src/rules.ts`
+ `server/src/rooms/LudoRoom.ts`). `game.js` still owns:
- Grid/board rendering, the 3D dice cube visual + synthesized Web Audio sounds, `RING`/`COLORS`/
  `coordFor` (grid-coordinate math only — the server doesn't know or care about (row,col), just
  abstract ring positions).
- Connecting to the Colyseus room (`ws://localhost:2567` by default; override with `?server=`),
  Supabase Auth session lookup (redirects to `login.html` if missing), and rendering off
  `room.state.toJSON()` snapshots — it diffs the previous vs. new snapshot per token to decide
  which cosmetic effect to play (hop, capture flash, dice spin), then re-renders everything from
  the new snapshot. It never mutates game state locally.
- Sending `room.send('roll')` / `room.send('selectToken', {tokenIndex})` — that's the entire
  client -> server API surface now.
- A cosmetic 15s countdown that mirrors the server's real auto-roll/auto-pick timeout (see
  `LudoRoom`) — purely decorative, the client is never trusted to enforce it.
- Auto-reconnect on a dropped connection: `room.onLeave` distinguishes an intentional
  `room.leave()` (Colyseus close code 4000/CONSENTED — no retry) from anything else, and retries
  `client.reconnect(room.reconnectionToken)` every 3s for up to 20 attempts, matching the
  server's reconnection grace window (see `LudoRoom` below) instead of just showing a dead-end
  "Disconnected" message.
- **Per-cell move animation restored**: the server only ever sends a token's final resting
  position (it has no notion of "board cells", just an abstract path index — see `rules.ts`), so a
  multi-square move used to render as one smooth CSS slide straight from A to B — reported as the
  coin "jumping straight to the destination" instead of visibly walking each square. `applySnapshot`
  now reconstructs the intermediate path itself (`coordFor` for every position between the old and
  new one) and steps through it via `animateTokenSteps`, one cell at a time with its own `hop()`
  bounce + sound (`STEP_MS` per cell), matching the old locally-authoritative version's feel.
  Guarded by `MAX_STEP_ANIMATE_DELTA` (6, the longest a single roll can move a token): anything
  bigger snaps instead of crawling cell-by-cell, since a bigger jump means the "previous" snapshot
  being diffed against is actually stale (e.g. the first `onStateChange` after a reconnect,
  compared against whatever was on screen before the drop) rather than a real single move. A yard
  entry (pos -1 → 0) has no path to walk yet either, so it also just gets the immediate bump. A
  capture only flashes after the capturing token's own step animation finishes (`await
  Promise.all(moverPromises)` before `capturedEls.forEach(flashCapture)`), so the "captured!" flash
  lands when the token visibly arrives, not before. Verified with a standalone test of the exact
  diff/sequencing logic (step count, capture-after-arrival ordering, yard-entry and oversized-jump
  snapping) since the sandbox can't drive a real browser against the live board.
- `renderAll(snapshot)` wraps the per-snapshot render calls in try/catch — a bad snapshot logs and
  moves on instead of freezing the board. The wider `applySnapshot(snapshot)` (see below) also
  wraps its own diff loop the same way and always advances `prevSnapshot` in a `finally`, even if
  something threw, specifically because of a real bug this caught: `FINISHED_POS` used to be
  57 server-side (`server/src/rules.ts`) while `coordFor` here only has coordinates up to pos 55
  ring/home-column, treating 56 as its own "finished" — so the server would broadcast an 'active'
  token at pos 56, `coordFor` returned `null`, and destructuring it threw. Without the safety net
  that skipped updating `prevSnapshot`, which fed the same broken snapshot into every subsequent
  diff, permanently freezing that token's movable glow/click handling for the rest of the match.
  Fixed at the source (`FINISHED_POS` corrected to 56), but the try/catch stays as a general
  guard against the next client/server position mismatch, whatever it turns out to be.
- **Dice reveal now gates the move it caused**: `handleStateChange` only updates connectivity
  state (the connecting overlay) immediately; everything else — the token diff, `renderAll`, the
  status log, game-over — goes through `applySnapshot(snapshot)`, chained onto a single
  `renderQueue` promise so snapshots are always applied one at a time, in order. When a snapshot's
  `rollSeq` changed (see below for why that, not `diceValue`), `applySnapshot` calls `revealDice()`
  and then `await`s `DICE_REVEAL_MS` (1750ms: the flight plus a ~300ms hold so the landed face can be read) before
  touching anything else. Root cause this
  fixes: the server can move a token (or even pass the turn) in the very same patch as the roll
  that caused it (e.g. a single valid move gets auto-applied in `resolveRoll` itself), and
  rendering that patch immediately made the token teleport to its destination — hop sound and all
  — while the dice was still visibly mid-spin, before the player had actually seen what they
  rolled. `applySnapshot`'s try/catch wraps its *entire* body (not just `renderAll`), specifically
  because chaining through `renderQueue` means an uncaught throw would now reject that link and
  silently freeze every future render for the rest of the match, not just skip one bad frame —
  worse than the pre-chaining bug above. Verified with a standalone test of the exact
  queuing/timing/error-isolation pattern (a bad snapshot mid-stream doesn't block snapshots after
  it, and a roll's render is provably ordered after its reveal, not concurrent with it).
- `hop()` tracks its cleanup `setTimeout` per element in a `WeakMap` — with per-cell stepping
  those now fire back to back (`STEP_MS` apart, barely wider than the 170ms cleanup), so an
  untracked stale timer clipped mid-walk bounces short.
- **`rollSeq`, not `diceValue`, detects "a new roll happened"**: a die only has 6 faces, so two
  consecutive rolls landing on the same number is a 1-in-6 event on *every single turn* — common
  enough to hit repeatedly during the early "everyone needs a 6" phase of a fresh game. The client
  used to detect a fresh roll by comparing `diceValue` itself
  (`snapshot.diceValue !== prevSnapshot.diceValue`), which silently misses that case: no
  `revealDice()`, no `DICE_REVEAL_MS` wait, so the roll's real consequences (the move, the turn
  passing, the "No valid moves for X."/"X's turn." message) all landed with zero animation or
  visible feedback — looked exactly like the game had frozen or skipped a turn, reported as such
  from a real screenshot even though the underlying "No valid moves" logic itself was independently
  verified correct (`movableTokenIndices` cross-checked against 2,033 real turns across 15 full
  simulated games, zero false positives). Fixed by adding `LudoState.rollSeq`, bumped once inside
  `resolveRoll` every time a real roll happens regardless of its face value; `applySnapshot` keys
  its reveal on that instead. Reproduced against the old logic with a rigged-timing 2-client test
  forcing a same-value-back-to-back roll and confirming the old check would have missed it while
  `rollSeq` catches it every time.
- **Rolling-dice animation (`flyDice` in `game.js`)**: a roll no longer spins the button in place. A
  clone of the cube (`.dice-fly`, `position:fixed`, `z-index:150`) is thrown from the roller (the dice
  button for me, the roller's yard `yardEls[color]` for others, picked from `snapshot.currentPlayerIdx`)
  to near the board center via four Web Animations on one `DICE_REVEAL_MS` timeline: ground path
  (ease-out), height with 3 gravity bounces + squash (`DICE_PATH`), a shadow that shrinks with height,
  and a 3-axis tumble ending exactly on the server's face. Only transform/opacity animate. The resting
  cube jumps to the final orientation, is hidden (`.dice-face.flying`) during the flight and fades
  back after; thuds sync to the impacts. Skipped under `prefers-reduced-motion`. A new roll calls
  `endDiceFlight()` first so back-to-back rolls never overlap. The clone is outside `.dice-face`, so
  the pip rule is `.dice-face .pip, .dice-fly .pip` (missing that left the thrown dice blank).
  Verified in Chrome against a local server: 60fps (max frame gap 18ms with no screenshots), lands
  inside the board, overlay removed, resting cube matches the server value, opponent rolls start
  from their yard, no page errors.
- `revealDice` cancels and clears any pending roll-cleanup `setTimeout` before starting a new roll
  (plus the same reflow-restart trick `hop()` uses). Rolling a 6 grants an extra roll, so
  back-to-back rolls are common — without this, a second roll landing inside the first roll's
  1550ms `.rolling` animation window had its cleanup timer fire mid-spin and cut the CSS animation
  short instead of letting each roll finish its own full spin. Found via a proactive smoothness
  audit, not a user report.
- **Exit shows a "Leaving match…" overlay immediately**: the exit-link handler awaits
  `room.leave(true)` before navigating to `lobby.html` — deliberately, so navigation can't cut the
  WebSocket off before the `LEAVE_ROOM` message actually reaches the server (a bare fire-and-forget
  call raced and lost this way when first tried for the waiting-room → board handoff; skipping the
  await would make the exit look like an unconsented drop to the other player — a 60s reconnect
  grace period and "X disconnected — reconnecting…" instead of "X left the game."). That round
  trip is genuinely fast (a few ms locally; real-world it's just normal network latency to Render,
  not anything server-side — `LudoRoom.onLeave`'s consented-leave branch does no awaited work), but
  with nothing on screen acknowledging the click, the board sat there unchanged the whole time and
  then jumped straight to the lobby — reported as an unexplained delay. Reusing the
  connecting-overlay for "Leaving match…" the instant the confirm dialog closes doesn't shorten the
  (already tiny) wait, it just makes clear the app is actually doing something.
- Known gotcha: don't put `filter: drop-shadow(...)` on `.dice-cube` itself — it has
  `transform-style: preserve-3d` and combining the two flattens/hides the cube in Chromium.
  The drop-shadow lives on the outer `.dice-face` button instead.
- Known gotcha: the "movable token" glow uses `filter: drop-shadow(...)`, not `box-shadow` —
  box-shadow spread on a percentage `border-radius:50%` circle renders as a square on some
  mobile browsers instead of a ring.

## Backend (`server/`)

Plan: `C:\Users\PC\.claude\plans\streamed-humming-island.md`.

- **Supabase project**: `ludo-backend` (project id `suojgcpxdelpvbfjcrfn`, region ap-south-1, org
  "Yosh Call App"). Schema: `profiles` (includes `is_admin bool`), `wallets` (internal ledger,
  starts at a fake ₹240), `matches`, `match_players`, `crypto_deposit_addresses`, `crypto_deposits`,
  `crypto_settings` (see "Crypto deposits" below) — RLS on every table (clients can only read
  their own profile/wallet/deposit-address/deposit-history + read match history, unless `is_admin`;
  all writes are server-side via the service role key, except the two admin RPCs below). A
  `handle_new_user()` trigger on `auth.users` auto-creates the `profiles`/`wallets` row on signup
  (client has no insert policy on either — this is the only way those rows get created). No
  advisories/lints outstanding.
- **Admin**: `profiles.is_admin` gates access — a `before update` trigger
  (`prevent_is_admin_self_update`) silently reverts any attempt to change it from a non-
  `service_role` connection, so a plain client `.update()` can never touch it. `is_admin(uid)` is a
  `SECURITY DEFINER` helper (needed so the `profiles`/`wallets` RLS policies checking "is the
  caller an admin" don't query `profiles` from within a `profiles` policy — that recurses
  infinitely; caught by testing, not theoretical). All admin RPCs have `EXECUTE` revoked from
  `anon`/`public`, granted only to `authenticated` — the linter still flags them as "callable by
  authenticated users" but that's intentional, since the admin (an authenticated user) is who's
  supposed to call them; the in-function `is_admin(auth.uid())` check is the real gate, not the
  grant. `design/admin.html` is the only client of any of these:
  - `admin_adjust_wallet_balance(user_id, delta)` — atomic, same single-`UPDATE` pattern as
    `increment_wallet_balance`.
  - `get_platform_stats()` — total users/matches/fee revenue in one query.
  - `admin_set_usdt_rate(rate)` — updates `crypto_settings.usdt_inr_rate` (which otherwise has no
    UPDATE policy for anyone — this RPC is the only way to change it, on purpose, so it's never a
    stray client `.update()` call).
  - `admin_set_user_banned(user_id, banned)` — toggles `profiles.is_banned`. Enforced server-side
    in `LudoRoom.onJoin` (see "Colyseus server" below), not just hidden client-side.
  - `admin_set_is_admin(user_id, is_admin)` — the actual UI for promoting/demoting admins (the
    dashboard/service-role path above still works too, just isn't the only way anymore). Getting
    past `prevent_is_admin_self_update` from a real admin's own JWT needs one specific trick:
    `auth.role()` reflects the *original caller's* JWT for the whole transaction regardless of the
    function's own `SECURITY DEFINER` privileges, so the RPC does
    `perform set_config('request.jwt.claim.role', 'service_role', true)` (transaction-scoped,
    reverts automatically) right before the `UPDATE`, satisfying the trigger's check without
    weakening it for any other caller or table. Also refuses to let an admin demote themselves
    (avoids a last-admin lockout). Both the bypass and the self-demotion guard were verified
    directly against the real database, inside a transaction rolled back afterward: promoting a
    real test user actually stuck (not silently reverted by the trigger), a non-admin caller was
    rejected, and a self-demotion attempt was rejected — all with zero persisted side effects.
  - `crypto_deposit_addresses`/`crypto_deposits` also each got an `is_admin(auth.uid())` SELECT
    policy (same pattern as `wallets_select_admin`) so `admin.html` can show every user's USDT
    deposit history — neither table had any admin visibility before this.
  `admin.html` itself now also has: a Crypto Deposits section (the current rate + an edit form
  calling `admin_set_usdt_rate`, and every deposit across all users); a search box over Users &
  Wallets plus Ban/Unban and Promote/Demote buttons per row (the promote/demote button is disabled
  on the signed-in admin's own row, mirroring the RPC's own guard); and a tap-to-expand player
  breakdown (color, name, win/lose) on each row in All Matches, reusing the `match_players` data
  already fetched for the games/wins stats rather than a second query. Verified end-to-end in a
  real Chromium browser with a mocked Supabase client (search filtering, rate update, ban/promote
  state changes, match drill-down, and the self-row guard all confirmed rendering correctly).
- **Colyseus server** (`server/`): an authoritative `LudoRoom` — see `server/README.md` for
  setup and `npm run test:sim` for the 4-client full-game regression check. Hosting: self-hosted
  via Docker on Render's free tier (`server/Dockerfile`, `render.yaml`) — chosen over Colyseus
  Cloud, which has no free tier.
- **Ban enforcement**: `onJoin` is now `async` and checks `profiles.is_banned` for `options.userId`
  (via `getSupabase()`) *before* reserving a seat — same `client.leave()` rejection the "room is
  full" case already used, so a banned user can never occupy a slot even briefly. Deliberately
  enforced here (the authoritative room), not only by hiding the "Play" buttons client-side, since
  real stakes are on the line. `getSupabase()` returning `null` (no service role key configured)
  no-ops this the same way it already no-ops `persistResult` — never crashes, just quietly doesn't
  check. **Not verified against a live Supabase connection from this project's dev sandbox**: that
  network path is blocked here the same way the crypto-deposit TronGrid calls are (see "Crypto
  deposits" below) — `is_banned` and the `admin_set_user_banned` RPC that flips it *were* verified
  directly against the real database, but the `onJoin` code path itself is a straightforward
  `select` + boolean check reviewed rather than live-tested end-to-end.
- **Reconnection & leaving mid-game**: `onLeave` gives a disconnected player a 60s grace window
  (`this.allowReconnection(client, reconnectGraceSeconds)`, overridable via the `reconnectGraceSeconds`
  create option for tests) before giving up. The game does **not** pause for everyone else while
  that plays out — `LudoState.started` (true once every seat has connected at least once) gates
  this: pre-`started`, a leave is just an incomplete lobby; once `started`, the existing roll/select
  timers (which never checked connection status) keep cycling through whoever's turn it is
  regardless of who's connected, so the remaining players just keep playing. `checkForfeitWin`
  runs once someone's confirmed gone for good (consented leave, or the grace period expiring) —
  if that leaves exactly one player connected, they win by forfeit via the same `declareWinner`
  path a normal 4-tokens-home win uses (including `persistResult`); with 2+ still connected, the
  game simply continues. `handleRoll`/`handleSelectToken` no longer require every player to be
  connected — only that the sender is the current player. `design/game.js` mirrors this:
  `snapshot.started` (not "is everyone connected") gates the dice button and the full-board
  overlay, and the overlay only blocks for *my own* connection being the problem, not someone
  else's — another player leaving now shows as a status message + player-row "(disconnected)"/
  turn-banner "(away)" tag, not a frozen board. `sessionUserIds` is intentionally never deleted on
  leave, since `client.sessionId` is preserved across a successful reconnect.
- **Turn-pass delay**: a roll that ends the turn without a move (no valid moves, or three 6s in a
  row) no longer calls `passTurn()` synchronously in the same tick as `resolveRoll()` — it schedules
  it via `schedulePassTurn()` after `turnPassDelayMs` (1200ms in prod, overridable for tests). Root
  cause: Colyseus batches every schema mutation made within one JS tick into a single outgoing
  patch, so the old synchronous `passTurn()` overwrote `statusMessage` ("No valid moves for X.")
  with "Y's turn." and flipped `currentPlayerIdx` before either value was ever broadcast — a player
  (most visibly one who got auto-rolled by the idle timeout, but a manual roll with no valid move
  hit the same path) saw the turn jump straight to the other player with no visible "you rolled a
  4, no valid moves" beat, i.e. looked like the dice never rolled at all. `LudoState.turnPassPending`
  (true for that window) is synced so `design/game.js` can disable the dice button and hide the
  cosmetic countdown during it instead of leaving them looking live. Reproduced and verified via a
  real timed 2-client test (idle player, timer-driven auto-roll) before shipping.
- **Every move sets a status message**: `applyMove` used to set `statusMessage` only for a yard
  entry, a capture, or a token reaching home — a plain ring move set none at all. For a
  turn-ending move `passTurn()` overwrote it anyway so nothing showed, but on an **extra turn**
  (rolling a 6, capturing, or finishing a token) `passTurn()` never runs, so whatever was there
  before stayed frozen on screen: players were left staring at "X, choose a token to move." with
  nothing selectable while the game was actually waiting on them to roll again (reported from a
  real screenshot, reproduced in a 2-client test). It also meant plain moves never reached the
  game log, which only logs on a message change. Now every branch builds a `moveMessage`
  (including a plain `X moved N.`) and extra turns get `… Roll again!` appended. The
  non-extra-turn branch goes through `schedulePassTurn()` rather than `passTurn()` for the same
  Colyseus same-tick-batching reason as the turn-pass delay above — otherwise the move message
  would be overwritten before it was ever broadcast. That delay is mostly absorbed by the
  client's own dice-reveal/step animation for the same patch, so it doesn't add dead time.
- **`turnSeq` / `turnTimeoutMs`**: `LudoState.turnSeq` bumps (via `startTurnCountdown`) every time
  `armRollTimer`/`armSelectTimer` starts a fresh window, and `turnTimeoutMs` carries the real
  timeout. `design/game.js`'s cosmetic countdown keys off `turnSeq` instead of
  `currentPlayerIdx:awaitingMove` — neither of those changes on an extra turn, so the countdown
  used to stay stuck mid-tick from the previous window (or stay hidden, if that one had already
  expired) while the server had quietly armed a whole new 15s. The client also counts down from
  when the snapshot *arrived* (`renderingArrivedAt`), not from when it renders: rendering now
  deliberately lags arrival by the dice reveal plus the per-cell step animation (~2.6s worst
  case) while the server's timer runs the whole time, so counting from render time showed a full
  15s that then got auto-rolled out from under the player with seconds still on the clock.
- **Atomic wallet updates**: `persistResult` calls the `increment_wallet_balance(p_user_id,
  p_delta)` Postgres RPC (migration `add_atomic_increment_wallet_balance_rpc`, `SECURITY DEFINER`,
  execute revoked from anon/authenticated — only `service_role` can call it) instead of a
  read-then-write, so concurrent matches finishing for the same user can no longer race.
- **Table size**: rooms support 2 or 4 players (`playerCount` create option, default 4) — 2p uses
  colors yellow/red (opposite corners on the ring). `index.ts` registers `filterBy(['playerCount',
  'stake'])` so matchmaking never mixes players who asked for different table sizes or stakes into
  the same room. All entry points (`lobby.html`'s Cash Tables, Quick Match, Create Room, and Join
  Room) route through `stake-confirm.html`'s player-count picker before `waiting-room.html`/
  `board.html` — nothing joins a room without the player explicitly choosing table size first.
- **Client integration done** (Phase C): `design/game.js` talks to a running Colyseus server
  instead of running its own rules locally; `login.html`/`lobby.html` use real Supabase Auth.
- **Live server**: deployed on Render's free tier at `wss://ludo-x96u.onrender.com` (spins down
  after ~15 min idle; first connection after that has a ~30-60s cold start). `design/game.js`
  now defaults to this URL; `?server=` still overrides it for local dev. **The initial
  `joinOrCreate` retries through that cold start** instead of failing outright: both
  `design/waiting-room.html` and `design/game.js`'s `connect()` used to make a single
  `joinOrCreate` attempt and immediately show "Could not reach the game server. Is it running?"
  on any failure — which is exactly what a cold-starting Render instance looks like from the
  client (a real screenshot showed this on a totally healthy, just-idle server), not just a
  genuinely dead one. First shipped as 20 attempts/3s apart (~60s total, matching `game.js`'s
  drop-reconnect window) — a real trace on a multi-day-idle instance showed the "Waking up…"
  message appear and then still time out after that full 60s, so the real worst-case cold start
  runs longer than Render's own "50 seconds or more" estimate suggests. Widened to 30 attempts/4s
  apart (~2 minutes total), with the message updated to "this can take a couple of minutes…" so
  it doesn't undersell the wait. Only falls back to the original "is it running?" message if every
  attempt over that ~2min window fails. The handoff `client.reconnect()` from `waiting-room.html`
  into `board.html` keeps its own separate, much shorter 5-attempt/400ms retry unchanged — that one is
  absorbing a same-tick server race (the leave from the previous page vs. the resume on this one),
  not a cold start, since the server was necessarily already warm for the waiting room to have
  connected in the first place.
- **Withdrawal requests are real** (request/approve/reject/audit-trail), but payout itself is a
  **manual v1 step by design** — see "Withdrawals" below. There is still no sweep/hot-wallet
  system, so the admin sends USDT from their own wallet software; the app never signs or
  broadcasts an on-chain transaction.
- **Not yet done**: no spectator handling.
- **Open decision, deferred**: match history doesn't show opponent names (just your own
  color/result/stake/time) because `profiles`' RLS only lets a client read its own row. Showing
  real opponent names would mean adding a policy that makes `display_name` readable by any
  authenticated user, not just its owner — a deliberate privacy/product call to revisit later,
  not something to change as a side effect of another task.

### Rummy multiplayer (real money — server verified, client wired but not yet playtested live)

The practice table (`rummy-lobby.html`/`rummy-board.html`, documented under Structure above) is
client-only against bots, by design, with no real stakes, and is untouched by any of this. This is
a **separate real-money multiplayer path**, mirroring Ludo's server architecture — decided after
the user confirmed real stakes, real-players-only (no bot fallback), and building both Points and
Pool at once, ahead of public launch. Built in two passes: the server foundation first (verified
with 4000+ randomized engine comparisons and full simulated network games — see below), then the
client (`rummy-lobby.html`'s new Cash Tables path, `rummy-waiting-room.html`, `rummy-cash-board.html`
— see "Client is now wired up" near the end of this section for what shipped and what's still
deliberately trimmed).

- **`server/src/rummy/engine.ts`** — a faithful TypeScript port of `design/rummy-rules.js`'s
  authoritative logic (deal, meld detection, declare validation, deadwood scoring, Pool
  bookkeeping), **duplicated rather than imported** because Render's Docker build context is
  `./server` only (`dockerContext: ./server` in `render.yaml`) — a cross-directory `require` into
  `design/` resolves fine locally but 404s inside the deployed container. The client's bot-decision
  helpers (`botChooseDrawSource`/`botChooseDiscardIndex`) and `findDeclareOption` (a UX nicety for
  suggesting which card to drop) are deliberately **not** ported — real-money tables are
  real-players-only, and the server only ever needs to validate a declare attempt the client
  already committed to, not suggest one. **Verified against the original, not just trusted to be a
  faithful copy**: `server/src/test/compareRummyEngine.ts` (`npm run test:rummy-engine`) requires
  `design/rummy-rules.js` directly (fine for a dev-only script that never ships — see the Dockerfile
  note above) and randomly compares `computeBestGrouping`/`isValidDeclare`/`applyPoolHandResult`
  against it across 4000+ random hands plus a hand-built known-valid 13-card declare — full
  agreement on every check.
- **Hands are never part of the synced Colyseus schema** (`server/src/rooms/schema/RummyState.ts`)
  — unlike Ludo's board state, which is fully public, a card hand is exactly the kind of hidden
  information Colyseus's default full-state-to-every-client sync would leak straight to every
  opponent. `RummyState` only carries what a real table shows everyone: player names/connected/
  `handCount` (card-back counts, not contents), the wild rank, the discard pile's top card, deck
  counts, whose turn/phase it is, and (Pool mode) each seat's running `cumulative`/`eliminated`.
  Each player's actual hand is kept in `RummyRoom`'s own private `hands: Card[][]` array and
  delivered only to that player via a private `client.send('hand', {cards})` message — on the
  initial deal, after every draw/discard of their own, and again on a successful reconnect (Colyseus
  doesn't replay past messages automatically, so a reconnecting client would otherwise have an
  empty hand until their next mutation).
- **Turn flow**: `phase` cycles `'draw'` (current player draws from the closed deck or discard pile)
  → `'discard'` (discard a card, or attempt `'declare'` by setting one aside and checking if the
  remaining 13 validate) → back to `'draw'` for the next seat, using `Engine.firstActiveFrom` to
  skip eliminated seats (a no-op in Points mode, where nobody is ever eliminated) — one shared code
  path for both modes, same reasoning `rummy-board.html`'s own `advanceTurn()` already documented.
  A declare attempt — valid or not — always ends the hand immediately (mirrors the practice table's
  `endHand()` exactly); an invalid one costs the declarer the flat 80-point penalty.
- **Auto-timeout keeps a table moving** if someone goes idle, same philosophy as `LudoRoom`'s
  auto-roll/auto-pick: a draw timeout (default 20s, overridable for tests) auto-draws from the
  closed deck; a discard timeout auto-discards whatever card is at the end of the current player's
  hand (i.e. whatever they just drew) — deliberately the simplest always-legal default rather than
  any "smart" server-side discard choice, since this only fires once a player's already gone idle
  and keeping the table moving matters far more than optimizing a move on their behalf.
- **Reconnection** mirrors `LudoRoom`'s 60s-default grace-window pattern
  (`allowReconnection`/`reconnectGraceSeconds`) exactly, plus re-sending the reconnected player's
  private hand (see above) and re-arming whichever timer matches the current `phase` for their
  seat if it's currently their turn.
- **Forfeit is necessarily different from Ludo's**: Ludo can let 2+ remaining players "just keep
  playing" through a departed player's turn via the existing auto-timers — nobody else needs to
  take *their* specific actions. A card game can't: once only one player is left connected, nobody
  can finish the hand fairly (the others' actual hands are gone/unknown to a fair continuation), so
  `checkForfeit()` awards the sole survivor the current hand outright the moment it's down to one
  connected seat (everyone else scored at the flat max penalty, as a forfeit charge) — and in Pool
  mode, force-eliminates every other seat immediately so the survivor also takes the whole match,
  not just the one hand. A deliberate simplification flagged here rather than silently shipped.
- **Wallet settlement happens once per whole match, deferred to the end** — same principle as
  `LudoRoom.persistResult`: nothing is pre-deducted at join time; every player's net delta is
  computed and applied in one pass via the same `increment_wallet_balance` RPC Ludo already uses,
  after a flat 10% platform fee (`PLATFORM_FEE_RATE` in `RummyRoom.ts`, matching Ludo's cash-table
  fee — a deliberate consistency choice, not something the user specified a number for). **Points
  mode is always a single-hand match**: whoever isn't the winner pays `their points × the table's
  point value` toward the winner's payout (fee taken off the winner's side, same shape as Ludo's
  `payout - stake`); an invalid declare makes the declarer pay 80 pts x point value, split equally
  among the other players after the 10% fee (it used to move no money, which a live test showed let a
  losing player end the hand for free and contradicted the popup's "-₹80"; 2p at ₹1: declarer -80,
  opponent +72, fee 8). **Pool mode settles once, when the match ends** (one survivor): pot =
  `entryFee × playerCount`, survivor nets `pot - fee - entryFee`, everyone else nets `-entryFee` —
  balances to `-fee` overall, unlike the practice table's own display math (`+pot` for the survivor,
  `-entryFee` for everyone else, which doesn't net to anything sensible — harmless there since no
  real wallet is ever touched, but had to be fixed for real money here).
- **`rummy_matches` + `rummy_match_players`** (new tables, migration `add_rummy_matches`) — same
  shape and RLS pattern as `matches`/`match_players` (any `authenticated` user may `SELECT` all
  rows; the real privacy boundary is `profiles`' own RLS, same as Ludo's history already relies on;
  all writes are server-side via the service role key). `rummy_match_players.payout` stores the
  real wallet delta each row caused directly — unlike `match_players`, which leaves payout to be
  recomputed client-side from a single `stake` value, Rummy's payout isn't a simple function of one
  number, so it's recorded at write time instead.
- **Verified with real network play, not just unit tests**: `server/src/test/simulateRummyMatch.ts`
  (`npm run test:sim:rummy`) spins up a real Colyseus server and drives real `colyseus.js` clients
  through complete Points (4p and 2p) and Pool (2p, 51-point cap for a fast-resolving run) matches
  using only the public `draw`/`discard`/`declare` message API — decisions made via the practice
  table's own bot heuristics (`botChooseDrawSource`/`botChooseDiscardIndex`/`findDeclareOption` from
  `design/rummy-rules.js`, borrowed here only to drive believable play; the server itself never
  depends on them, per the engine-port note above). All three passed: Points matches resolved in
  one hand with a real winner or invalid-declare recorded; the Pool match resolved to exactly one
  survivor (4 hands) with sane cumulative scores. `npm run test:sim` (Ludo's existing full-game
  test) re-ran clean afterward too, confirming the new `rummy` room registration in `index.ts`
  didn't disturb the existing one.
- **Client is now wired up (first pass)** — `rummy-lobby.html` gained a `table-type-picker` toggle
  ("🎲 Practice (free)" / "💵 Cash Table (real money)") right at the top, above the existing mode/
  stakes pickers, which are **entirely reused unchanged** for both table types (the same points-
  value/pool-size/entry-fee/player-count tiles just feed a different destination depending on which
  type is selected). Practice's own behavior is untouched — same href, same page, same zero-server
  local simulation, zero regression risk. Cash Tables reuse those exact picker values but route
  through two new pages instead: `rummy-waiting-room.html` (a close copy of `waiting-room.html`,
  joining the `rummy` room instead of `ludo` — same cold-start retry, same real-players-only "starts
  once everyone's connected" flow, no bot fallback per the earlier scoping decision) and
  `rummy-cash-board.html` (the real network-driven board, replacing local simulation with
  `room.send('draw'/'discard'/'declare', …)` and rendering off `room.state` plus the private
  `'hand'` message — see the server section above for why hands can't just live in synced state).
  The "Start Table" button on the Cash side is gated behind a live `/health` check (same pattern as
  `design/lobby.html`'s `server-gated` tiles, scoped to just this one button since Practice still
  needs no server at all) and behind a real Supabase session check (redirects to `login.html` — the
  server enforces this too via `userId`, but failing fast in the lobby is a much better experience
  than silently not being able to join two screens later). "Recent Rummy Games" on this page is now
  a real query against `rummy_match_players`/`rummy_matches` for the signed-in user (was two
  hardcoded fake rows) — showing fabricated numbers next to a page that now has an actual real-money
  mode felt wrong to leave as-is.
  - **Deliberately trimmed for this first pass**, to keep it shippable rather than re-building
    every practice-table polish feature against a network data source in one go: `rummy-cash-board.html`
    is **portrait-only** (no landscape table, no forced-rotation transform — those are pure CSS/UX
    layered on top of `rummy-board.html`'s local state and would need re-verifying against network
    timing regardless), has **no manual drag-reorder** (hand is always auto-arranged via the same
    `computeBestGrouping`-based logic, same visual meld coloring, just not draggable), and **no
    fly-card/shuffle animations or sound** (state changes render immediately). The wild rank is shown
    as a text badge ("Wild Rank: 7") rather than the actual indicator card face, since `RummyState`
    only syncs `wildRank` (a string, safe to broadcast) — the full indicator `CardState` was never
    added to the schema; a real addition, not a bug, if the card face matters enough to warrant it
    later. None of this affects correctness or real money — purely presentation depth the practice
    table has that this one doesn't yet.
  - **Not yet done, still**: an admin-visible Rummy section in `admin.html` (mirroring the existing
    Crypto Deposits/Withdrawal Requests sections), and surfacing Rummy results in `wallet.html`'s
    merged transaction history (right now a Cash Table result only shows up in `rummy-lobby.html`'s
    own history list, not the wallet's). Also: no join-by-room-code for a Rummy Cash Table (the
    "Join with code" tile stays disabled/preview-only for both table types, same as before — real
    join-by-code isn't wired up for either Rummy path yet).
  - **Not exercised against a live Chromium session or the real deployed server in this pass** —
    the sandbox this was built in has no browser tool and can't reach `onrender.com` (see the
    server-side section's own verification notes for why). Every inline `<script>` block was
    syntax-checked (`node --check`), and the underlying server logic these pages talk to was
    verified for real (4000+ engine comparisons, full simulated network games — see above); the
    client wiring itself — the actual join → deal → draw/discard/declare → payout loop rendered in
    a real browser against the real live server — still needs a real playthrough before this ships
    to real users for real money. Flagging this plainly rather than claiming end-to-end verification
    that wasn't actually possible here.

## Admin analytics & control

- **Roles**: `profiles.admin_role` ∈ super / finance / support / analyst. `require_admin_role(array[…])`
  always allows super. Analyst is read-only and sees masked emails; support handles bans, notes, Pro,
  freezes and risk alerts; finance handles payouts/adjustments/rate/approvals. Only super edits fees,
  flags, announcement, referral levels, risk rules and roles (`admin_set_admin_role`, cannot lower
  self). `prevent_is_admin_self_update` also protects admin_role/withdrawals_frozen/player_id.
- **Append-only**: `wallet_ledger` (every money function calls `ledger_post`; Σ ledger = Σ wallets,
  checked live by `admin_books_check`) and `admin_audit_log` (`audit_write` from every admin action)
  forbid UPDATE/DELETE via `forbid_mutation()`. Report exports are audited too.
- **Two-person approval**: `app_settings.withdrawal_approval_min` / `adjustment_approval_min` (0 = off).
  Above it, the action becomes an `admin_approvals` row a *different* admin decides
  (`admin_decide_approval`). Old 2-arg RPCs (`admin_adjust_wallet_balance(uuid,numeric)`,
  `admin_mark_withdrawal_paid`, `admin_reject_withdrawal`, `admin_set_is_admin`) are stubs that raise.
- **Settings & switches**: `app_settings` has `platform_fee_pct`, `flags` (maintenance, cash_tables,
  transfers, withdrawals, deposits, referrals) and the announcement banner. The game server reads fee
  % + flags with a 15 s cache (`getPlatformSettings`); maintenance blocks every join (ServerError
  4503), cash_tables off blocks stake>0 / non-free tables (4504). The 4 join loops (waiting rooms,
  `game.js`, `rummy-cash-board.html`) show a message for both codes. The lobby shows the announcement
  (`ludoShowAnnouncement`); `ludoLogEvent` (login / app_open + a per-install device id) feeds
  `player_events`, rate-limited server-side to one per 10 min.
- **Reporting**: `daily_stats(day, metric, dim, value)` rollups (IST days) rebuilt lazily by
  `_refresh_daily_stats`; `user_activity_days` → DAU/WAU/retention; matches carry `end_reason`,
  `fee_amount`, `duration_s`, `player_count`; `dice_stats` counts rolls per face (χ² verdict).
  `admin_report(name, from, to, params, export)` powers 12 downloadable reports (CSV; PDF = browser print).
- **Risk engine**: 8 rules in `risk_rules` → `_risk_scan()` upserts `risk_alerts`; per-user score from
  open alerts. Admins work alerts (investigate/dismiss/resolve, freeze withdrawals) on `admin-risk.html`.
- **System health**: `GET /api/admin/status` on the game server (admin-verified; uptime, version,
  players, tables, ₹ in play, deposit watcher) plus `admin_system()`/`admin_books_check()`.
- **Dice integrity**: rolls use `crypto.randomInt(1, 7)` (and the Rummy shuffle `randomInt` too), never
  `Math.random`. Every Ludo match stores each player's ordered rolls in `match_rolls` (one row per player
  per match, `smallint[]`, flushed with the dice counts at match end / room dispose; admin-readable only,
  writes via the service-role `record_match_rolls`). Risk rule `dice_outlier` (`_risk_scan_dice`, called
  from the new `_risk_scan` wrapper around `_risk_scan_core`) flags a player whose 6-rate has |z| >= 3.5
  over >= 200 rolls (editable params). No "pity"/luck balancing — that would be rigging real-money play.
  Verified: honest spread = no alert, skewed = alert (rolled-back DB test); both sims pass.
- **Deploy**: the Pages workflow's `sed` stamps `?v=<sha>` on a fixed asset list — `admin.css` and
  `admin-core.js` are in it; any new shared asset must be added there.
- **Verified** with Playwright (real Chrome, seeded QA accounts, since removed of admin rights): all 10
  pages × 4 roles render with no errors, no horizontal overflow at 390px; settings edits, notes,
  ban/unban, freeze, adjustments, reports (13 incl. CSV), two-person payout approval end-to-end (requester
  can't approve own), role limits via direct RPC calls for support/analyst/plain player, plain player
  cannot call admin RPCs / read or forge ledger+audit / self-promote; a live cash match on Render
  recorded `end_reason=forfeit`, fee, duration and matching ledger rows; maintenance + cash-table
  switches blocked joins live (4503 / 4504; free tables stayed open with cash off).
- **Not built**: scheduled report e-mails and alert channels (no e-mail infra), Excel (CSV only), per-user
  device history before players sign in on an updated client.
- **Tooling gotcha**: the Supabase MCP here declines SQL containing DROP FUNCTION / DELETE FROM, so
  migrations use stubs/forwarders and an `active` flag (referral levels) instead of deletes.

## Crypto deposits (USDT on BNB Smart Chain)

**BSC (BEP20) USDT is the ONLY network and coin, for deposits AND withdrawals** (Tron and Solana were removed; old `chain='tron'|'solana'`
rows stay in the tables as history but are no longer served or watched). Custodial, self-hosted, no payment gateway. USDT on BSC has
18 decimals. Cost for players: ~$0.01 network fee.

- **Addresses**: `server/src/crypto/bsc.ts` derives one EVM address per user from `BSC_MASTER_SEED` (`SOLANA_MASTER_SEED` / `TRON_MASTER_SEED`
  still accepted as fallbacks so the existing phrase keeps working) at `m/44'/60'/0'/0/{index}` via ethers v6. No key is stored. Index 0 =
  the gas wallet. `next_crypto_deposit_index()` allocates indexes (old Solana indexes are just gaps). `crypto_deposit_addresses` PK is
  `(user_id, chain)`, new rows chain='bsc'.
- **Watcher** (`depositWatcher.ts`): every 20s reads the USDT contract's `Transfer` logs whose recipient is any deposit address (one
  `eth_getLogs` per 50 addresses, 1000-block chunks), only blocks >= 15 confirmations deep. The scan position lives in `chain_cursors`
  (chain 'bsc'), re-reading 20 blocks behind it; first run starts ~1 h back. Credits via the idempotent `credit_crypto_deposit`
  (7-arg, now writes chain='bsc'; tx_hash = `<txhash>:<logIndex>`). Only the exact USDT contract counts (`BSC_USDT_OVERRIDE` for testnet);
  dust under `MIN_DEPOSIT_USDT` (default 1) ignored. `BSC_RPC_URL` defaults to the free public node (rate-limited) - use a provider
  URL in prod. Credited 1:1 in dollars.
- **Sweep** (`npm run sweep -- --to <0x address> [--execute]`, run by hand on your own PC): a BSC address needs its own BNB to send, so for
  each address holding USDT the gas wallet (index 0) first tops it up, then the address sends its USDT to the destination. Dry run default.
  **Not yet run on testnet/mainnet - rehearse first.** Keep a little BNB (~$0.03 per swept address) on the gas wallet.
- **Withdrawals**: `request_withdrawal` validates `^0x[0-9a-fA-F]{40}$` and records chain='bsc'; payout is still manual (you need USDT + a
  little BNB in a BSC wallet). The wallet page validates the same format client-side.
- **Same `0x` address exists on every EVM chain**: USDT sent on Polygon/Ethereum/etc. to a deposit address is NOT credited (only the BSC
  contract is watched) - hence the red "BSC (BEP20) only" warning on the deposit page. USDC is no longer accepted.
- **Verified**: `npm run test:bsc` (offline: derivation, event scan with a fake provider/DB). **Not run against a live BSC RPC / testnet.**
- **Render**: set `BSC_MASTER_SEED` (or keep the old seed var) and `BSC_RPC_URL`; the old `SOLANA_RPC_URL` / `TRONGRID_*` are unused.
- **Legal note**: custodying crypto for users can plausibly make this a VASP under Indian law (FIU-IND/PMLA, TDS
  194S) - separate from the real-money Ludo question; unresolved, flagged for anything beyond internal testing.

## Withdrawals

Deliberately split into two halves with very different risk levels: the request/accounting side is
fully automated; the actual outbound USDT transfer is a **manual v1 step**, not signed or
broadcast by this app. There is no sweep/hot-wallet system yet (see "Crypto deposits" above), so
there's nowhere for the server to automatically pay out *from* even if it wanted to — the admin
sends the USDT themselves, from their own wallet software, using whatever funds they've manually
moved out of the per-user deposit addresses.

- **`request_withdrawal(p_amount, p_address)`** (migration `crypto_withdrawals`) — row-locks the
  caller's wallet (`select ... for update`), checks sufficient balance, deducts it immediately, and
  inserts a `crypto_withdrawals` row (`status = 'pending'`). Deducting at request time (not at
  approval time) is what makes a double-request impossible — the second request simply sees the
  already-reduced balance. Destination address gets a `0x` + 40 hex format check (BSC) — enough to catch a bad paste, not a checksum validator.
- **`admin_mark_withdrawal_paid(p_withdrawal_id, p_tx_hash)`** / **`admin_reject_withdrawal(p_withdrawal_id,
  p_note)`** — same `is_admin(auth.uid())`-guarded pattern as every other `admin_*` RPC in this
  project. Marking paid just records the tx hash the admin pasted in after sending the funds
  themselves; rejecting refunds the reserved amount back to the wallet. Both are guarded by `where
  status = 'pending'` so a withdrawal can't be resolved twice.
- **RLS**: same shape as `crypto_deposits` — `crypto_withdrawals_select_own` (a user sees their own
  requests) + `crypto_withdrawals_select_admin` (`is_admin(auth.uid())` sees all). No client insert
  policy on the table itself — the only way a row is created is through `request_withdrawal()`.
- **`design/wallet.html`**: the Withdraw panel now takes a real amount + BSC (BEP20) address and calls
  `request_withdrawal` directly; "Transaction History" merges withdrawals in as a third source
  alongside match results and deposits, showing Pending/Paid/Rejected status per row.
- **`design/admin.html`**: a "Withdrawal Requests" section lists pending (and past) requests with
  a tx-hash input + Mark Paid / Reject per row, mirroring the existing Crypto Deposits section's
  layout/conventions exactly.
- **Verified**: the migration, RLS policies, and RPCs applied cleanly with no new security
  advisories beyond the same `SECURITY DEFINER`-is-publicly-callable warning every other `admin_*`/
  `is_admin` function in this project already carries (accepted there too — these all self-check
  `auth.uid()`/`is_admin()` internally rather than relying on `REVOKE`). Not exercised against a
  real browser session in this pass (no browser tool available here) — the inline scripts in both
  pages were syntax-checked, and the SQL logic (locking, balance math, `status = 'pending'` guards)
  was reviewed against the exact working pattern `admin_adjust_wallet_balance`/`admin_set_user_banned`
  already use in production.

## Pro membership + multi-level referral

Free plan = free tables only (stake 0), never touches the wallet. Pro = one-time, non-refundable
fee (admin-set, `app_settings.pro_fee`, default ₹500) charged from the wallet; unlocks cash
tables (Ludo stake > 0 and every Rummy cash table) and the referral link. Migrations
`pro_membership_and_referrals`, `referral_code_without_pgcrypto`, `revoke_anon_on_withdrawal_rpcs`.

- **`purchase_pro()`** (SECURITY DEFINER, one transaction): locks profile + wallet, checks balance,
  deducts the fee, sets `is_pro`/`pro_since`/`pro_fee_paid`/`referral_code`, then walks the
  `referred_by` chain one `referral_levels` row per step paying `round(fee * percent / 100, 2)` to
  each upline that is Pro and not banned (a non-Pro upline just earns nothing at their level; the
  walk continues). `referral_rewards` has `unique (invitee_id, level)` + `on conflict do nothing`,
  same idempotency pattern as crypto deposits. Verified in a rolled-back transaction: double purchase
  blocked, unfunded blocked, 2-level chain paid exactly 100/25 on a 500 fee.
- **Protected profile columns**: the existing `prevent_is_admin_self_update` trigger now also
  reverts client changes to `is_pro`, `pro_since`, `pro_fee_paid`, `referral_code`, `referred_by`
  unless `service_role`; RPCs get past it with the same `set_config('request.jwt.claim.role',
  'service_role', true)` trick `admin_set_is_admin` uses.
- **Signup capture**: `login.html?ref=CODE` (kept in localStorage) → `signUp` metadata `ref_code` →
  `handle_new_user()` sets `referred_by` only if the code belongs to a Pro member; anything else is
  silently ignored. New wallets now start at ₹0 (the fake ₹240 default is gone; existing balances
  were NOT reset).
- **Admin RPCs**: `admin_set_pro_fee`, `admin_set_referral_levels(jsonb)` (replaces all levels
  atomically, max 10, total <= 100%), `admin_set_user_pro` (grant/revoke, no fee, no payouts).
  `admin.html` has a "Pro & Referrals" section (fee, levels editor, payouts) + Grant/Revoke Pro per user.
- **Server enforcement**: `authorizeJoin()` in `server/src/supabase.ts`, called by `LudoRoom.onJoin`
  (when `stake > 0`) and `RummyRoom.onJoin` (always). For real-money joins it REQUIRES a Supabase
  `accessToken` join option and verifies it with `auth.getUser` (a bare client-supplied `userId` is
  not trusted there — otherwise a free user could claim a Pro user's id); free play still accepts the
  legacy `userId`. Rejection is `ServerError(4403 'pro_required' | 4401)`, which every client join
  loop treats as non-retryable and shows "Cash tables are for Pro members". Banned still just
  `client.leave()`s. No-ops without a service-role key (local dev/tests), like `persistResult`.
  **Not verified against a live Supabase from this sandbox** — reviewed + tsc + sims only.
- **UI**: lobby locks cash tiles for free users (→ `wallet.html#pro`), `stake-confirm.html`
  redirects free users there for stake > 0 and shows the real balance, `wallet.html` has the upgrade
  card, `profile.html` has the Refer & Earn panel (Pro only; `my_referral_summary()` RPC).
- `design/pro-referral-mockup.html` is the approved design mockup, left in place (unlinked).

## Full review fixes (Dec 26, 2026, branch fix/review-code-parts — not merged/applied until the owner says)

- **Colyseus packages**: the server depends on `@colyseus/core` 0.15.57 + `@colyseus/ws-transport` directly instead of the
  `colyseus` meta-package (which pulled in unused `@colyseus/auth`, redis drivers, `grant`, `uuid`, `elliptic`). Same code,
  imports changed from `'colyseus'` to `'@colyseus/core'`. `npm audit --omit=dev`: 12 -> 3 (left: nanoid 2 inside core 0.15,
  only exploitable with non-integer sizes, which Colyseus never passes). The real fix is a 0.15 -> 0.16+ major upgrade
  (schema v3, client SDK, reconnection API) — a separate project with a full live retest.
- **One device per cash table** (`server/src/deviceGuard.ts`): every cash join (Ludo stake > 0, Rummy non-free) collects the
  account's device ids from `player_events` (last 90 days) plus the `deviceId` join option (`window.ludoDeviceId()`, the same
  localStorage id `ludoLogEvent` logs). A join is refused with `ServerError(4411 'same_device')` when a different account
  at the table (seated or joining at the same moment) shares any of them. Free tables are not checked. A failed lookup does
  not block the join. Clearing storage or a second phone gets past it; the risk rules still flag those. Test:
  `npm run test:sim:devices`.
- **Withdrawal limits** (migration `20261226090000_withdrawal_min_and_daily_cap.sql`): `app_settings.withdrawal_min`
  (default $10) and `withdrawal_daily_max` (default $1,000 requested per player per rolling 24 h, rejected requests not
  counted), enforced in `request_withdrawal`, editable by super admins (Admin > Settings > Withdrawal limits via
  `admin_set_settings`), shown on `wallet.html`. DB checks section 16.
- **Transfer freeze** is on its own branch `security/transfer-freeze-check` (migration `20261226080000_...`), kept separate.

## Running it

Frontend alone (no live multiplayer): serve `design/` statically, e.g. `python -m http.server`
from `design/`, or use the deployed Render static site (https://table-kings.onrender.com/) — but
the board will sit on "Connecting…" forever without a running Colyseus server.

Full stack locally:
```
cd server && npm install && npm run dev     # ws://localhost:2567
# separately, serve design/ (e.g. `python -m http.server` from design/) and open board.html
```
`design/config.js` (`window.LUDO_CONFIG.SERVER_URL`) defaults to the live Render game server
(`wss://ludo-x96u.onrender.com`); pass `?server=ws://localhost:2567` (or any other host) to
override it for local dev.
