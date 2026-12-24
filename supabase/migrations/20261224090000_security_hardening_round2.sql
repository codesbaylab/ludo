-- Security hardening, round 2 (deep audits, Dec 24, 2026). Apply AFTER 20261224060000 and BEFORE deploying the
-- server from branch security/fix-highs (the new server calls settle_match). Applied to the live project on Dec 24, 2026.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Atomic, conserving match settlement (critical: payout race).
--    All seats of one match settle in one transaction. Checks, before anything changes:
--      * the match was never settled before (ledger already has this ref)            -> refuse
--      * each loss is covered by that seat's hold, and the hold really exists           -> refuse
--      * the deltas add up to zero or less (winners can only get what losers paid)      -> refuse
--    Nothing is clamped: a shortfall is an error, never a silent write-off.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.settle_match(p_rows jsonb, p_kind text, p_ref_type text, p_ref_id text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  r record; v_sum numeric := 0; v_bal numeric; v_held numeric; v_n int;
begin
  if p_ref_type is null or p_ref_id is null then raise exception 'settle_match: reference required'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) < 2 then raise exception 'settle_match: at least two seats'; end if;
  select count(distinct e ->> 'user_id') into v_n from jsonb_array_elements(p_rows) e;
  if v_n <> jsonb_array_length(p_rows) then raise exception 'settle_match: a player appears twice'; end if;
  -- One settlement per match, even if called again (serialised by the advisory lock).
  perform pg_advisory_xact_lock(hashtext(p_ref_type || ':' || p_ref_id));
  if exists (select 1 from public.wallet_ledger where ref_type = p_ref_type and ref_id = p_ref_id and kind = p_kind) then
    raise exception 'settle_match: % % already settled', p_ref_type, p_ref_id;
  end if;

  -- Lock every wallet in a fixed order (no deadlocks), then check everything before changing anything.
  for r in select (e ->> 'user_id')::uuid as uid, round((e ->> 'delta')::numeric, 2) as delta, round((e ->> 'release')::numeric, 2) as rel
             from jsonb_array_elements(p_rows) e order by 1 loop
    select balance, held into v_bal, v_held from public.wallets where user_id = r.uid for update;
    if not found then raise exception 'settle_match: wallet missing for %', r.uid; end if;
    if r.rel < 0 then raise exception 'settle_match: negative release'; end if;
    if r.rel > v_held then raise exception 'settle_match: hold for % is gone (held %, expected %)', r.uid, v_held, r.rel; end if;
    if r.delta < -r.rel then raise exception 'settle_match: loss % exceeds hold % for %', r.delta, r.rel, r.uid; end if;
    if v_bal + r.delta < 0 then raise exception 'settle_match: balance short for %', r.uid; end if;
    v_sum := v_sum + r.delta;
  end loop;
  if v_sum > 0 then raise exception 'settle_match: payouts exceed losses by %', v_sum; end if;

  for r in select (e ->> 'user_id')::uuid as uid, round((e ->> 'delta')::numeric, 2) as delta, round((e ->> 'release')::numeric, 2) as rel
             from jsonb_array_elements(p_rows) e order by 1 loop
    update public.wallets set balance = balance + r.delta, held = held - r.rel, updated_at = now() where user_id = r.uid;
    if r.delta = 0 then
      -- Keep a zero-amount marker so "already settled" also covers a seat that broke even.
      insert into public.wallet_ledger (user_id, kind, amount, balance_after, ref_type, ref_id, actor_id, note)
      values (r.uid, p_kind, 0, (select balance from public.wallets where user_id = r.uid), p_ref_type, p_ref_id, null, null);
    else
      perform public.ledger_post(r.uid, p_kind, r.delta, p_ref_type, p_ref_id, null, null);
    end if;
  end loop;
end;
$function$;
revoke all on function public.settle_match(jsonb, text, text, text) from public, anon, authenticated;
grant execute on function public.settle_match(jsonb, text, text, text) to service_role;

-- The old per-seat settle_wallet clamped a shortfall to 0 (that is how a loss could vanish). It is no longer called;
-- make it refuse instead, in case anything still does.
create or replace function public.settle_wallet(p_user_id uuid, p_delta numeric, p_release numeric, p_kind text, p_ref_type text, p_ref_id text)
 returns numeric language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$ begin raise exception 'settle_wallet is retired: use settle_match'; end; $function$;
drop function if exists public.settle_wallet(uuid, numeric, numeric);
drop function if exists public.increment_wallet_balance(uuid, numeric);

alter table public.matches drop constraint if exists matches_status_check;
alter table public.matches add constraint matches_status_check check (status = any (array['waiting','active','finished','settle_failed']));

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Admin 2-step login. An admin who has a verified 2-step factor (or every admin, once the
--    `admin_mfa_required` flag is on) only counts as an admin in a session that passed the 2-step check (aal2).
--    A stolen password alone then opens nothing.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public._admin_session_ok()
 returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $function$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or (not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
          and coalesce((select (flags ->> 'admin_mfa_required')::boolean from public.app_settings where id = true), false) = false);
$function$;
revoke all on function public._admin_session_ok() from public, anon, authenticated;

create or replace function public.is_admin(uid uuid)
 returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $function$
  select coalesce((select is_admin from public.profiles where id = uid), false)
     and (uid is distinct from auth.uid() or public._admin_session_ok());
$function$;

create or replace function public.admin_role_of(uid uuid)
 returns text language sql stable security definer set search_path to 'public', 'pg_temp'
as $function$
  select case when p.is_admin and (uid is distinct from auth.uid() or public._admin_session_ok())
              then coalesce(p.admin_role, 'super') end
    from public.profiles p where p.id = uid;
$function$;

-- Allow the new switch in admin_set_settings (super admin, 2-step session once a factor exists).
do $$
declare d text;
begin
  select pg_get_functiondef('public.admin_set_settings(jsonb)'::regprocedure) into d;
  if position('''admin_mfa_required''' in d) = 0 then
    d := replace(d, 'array[''maintenance'',''cash_tables'',''transfers'',''withdrawals'',''deposits'',''referrals'']',
                    'array[''maintenance'',''cash_tables'',''transfers'',''withdrawals'',''deposits'',''referrals'',''admin_mfa_required'']');
    if position('''admin_mfa_required''' in d) = 0 then raise exception 'admin_set_settings changed shape; update this migration'; end if;
    execute d;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Withdrawals: never to one of our own deposit addresses; payouts need a real-looking, unused tx hash.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.request_withdrawal(p_amount numeric, p_address text)
 returns crypto_withdrawals
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_row public.crypto_withdrawals; v_available numeric; v_frozen boolean; v_banned boolean;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if not public.flag_on('withdrawals') then raise exception 'withdrawals are temporarily switched off'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if round(p_amount, 2) <> p_amount then raise exception 'amount can have at most 2 decimals'; end if;
  if p_address is null or p_address !~ '^0x[0-9a-fA-F]{40}$' then
    raise exception 'destination address does not look like a valid BSC (BEP20) address';
  end if;
  if exists (select 1 from public.crypto_deposit_addresses where lower(address) = lower(p_address)) then
    raise exception 'that address is a Table Kings deposit address; use your own wallet address';
  end if;
  select withdrawals_frozen, is_banned into v_frozen, v_banned from public.profiles where id = auth.uid();
  if coalesce(v_banned, false) then raise exception 'account banned'; end if;
  if coalesce(v_frozen, false) then raise exception 'withdrawals are on hold for this account — please contact support'; end if;
  select balance - held into v_available from public.wallets where user_id = auth.uid() for update;
  if not found then raise exception 'wallet not found'; end if;
  if v_available < p_amount then raise exception 'insufficient available balance (some funds are locked in active games)'; end if;
  update public.wallets set balance = balance - p_amount, updated_at = now() where user_id = auth.uid();
  insert into public.crypto_withdrawals (user_id, amount_inr, destination_address, chain)
  values (auth.uid(), p_amount, p_address, 'bsc') returning * into v_row;
  perform public.ledger_post(auth.uid(), 'withdrawal_request', -p_amount, 'withdrawal', v_row.id::text, auth.uid(), null);
  return v_row;
end; $function$;

create or replace function public._apply_withdrawal_paid(p_id uuid, p_tx text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_w public.crypto_withdrawals; v_name text; v_tx text := lower(trim(coalesce(p_tx, '')));
begin
  if v_tx !~ '^0x[0-9a-f]{64}$' then raise exception 'tx hash must be a 0x… BSC transaction hash (66 characters)'; end if;
  if exists (select 1 from public.crypto_withdrawals where lower(tx_hash) = v_tx and id <> p_id) then
    raise exception 'that tx hash is already used for another withdrawal';
  end if;
  update public.crypto_withdrawals set status = 'paid', tx_hash = v_tx, resolved_at = now()
   where id = p_id and status = 'pending' returning * into v_w;
  if not found then raise exception 'withdrawal not found or already resolved'; end if;
  select display_name into v_name from public.profiles where id = v_w.user_id;
  perform public.audit_write('withdrawal_paid', 'withdrawal', p_id::text, v_name, jsonb_build_object('status', 'pending'), jsonb_build_object('status', 'paid', 'amount', v_w.amount_inr, 'tx_hash', v_tx), null);
end;
$function$;
-- Internal helper: only reachable through admin_pay_withdrawal / admin_decide_approval (Supabase grants new functions
-- to anon/authenticated by default, so say it explicitly).
revoke all on function public._apply_withdrawal_paid(uuid, text) from public, anon, authenticated;
create unique index if not exists crypto_withdrawals_tx_hash_uniq on public.crypto_withdrawals (lower(tx_hash)) where tx_hash is not null;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Deposits below the minimum are recorded (not silently lost) so support can credit them by hand.
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.crypto_skipped_transfers (
  tx_hash text primary key,            -- <txhash>:<logIndex>
  user_id uuid not null,
  address text not null,
  amount_usdt numeric not null,
  seen_at timestamptz not null default now(),
  resolved boolean not null default false
);
alter table public.crypto_skipped_transfers enable row level security;
drop policy if exists crypto_skipped_select_admin on public.crypto_skipped_transfers;
create policy crypto_skipped_select_admin on public.crypto_skipped_transfers for select using (public.is_admin(auth.uid()));
drop policy if exists crypto_skipped_select_own on public.crypto_skipped_transfers;
create policy crypto_skipped_select_own on public.crypto_skipped_transfers for select using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Match history: only the players of a match (and admins) can read it.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public._played_in(p_match uuid, p_rummy boolean)
 returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $function$
  select case when p_rummy
    then exists (select 1 from public.rummy_match_players where match_id = p_match and user_id = auth.uid())
    else exists (select 1 from public.match_players where match_id = p_match and user_id = auth.uid()) end;
$function$;
revoke all on function public._played_in(uuid, boolean) from public, anon;
grant execute on function public._played_in(uuid, boolean) to authenticated;

drop policy if exists matches_select_authenticated on public.matches;
create policy matches_select_players on public.matches for select to authenticated
  using (public._played_in(id, false) or public.is_admin(auth.uid()));
drop policy if exists match_players_select_authenticated on public.match_players;
create policy match_players_select_players on public.match_players for select to authenticated
  using (user_id = auth.uid() or public._played_in(match_id, false) or public.is_admin(auth.uid()));
drop policy if exists rummy_matches_select_authenticated on public.rummy_matches;
create policy rummy_matches_select_players on public.rummy_matches for select to authenticated
  using (public._played_in(id, true) or public.is_admin(auth.uid()));
drop policy if exists rummy_match_players_select_authenticated on public.rummy_match_players;
create policy rummy_match_players_select_players on public.rummy_match_players for select to authenticated
  using (user_id = auth.uid() or public._played_in(match_id, true) or public.is_admin(auth.uid()));

-- ---------------------------------------------------------------------------------------------------------------
-- 6. Browsers never write tables directly (all writes go through checked functions). Remove the unused grants.
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r', 'p') loop
    execute format('revoke insert, update, delete, truncate, references, trigger on table public.%I from anon, authenticated', t);
  end loop;
end $$;
grant update (display_name, avatar_color) on table public.profiles to authenticated;
alter default privileges in schema public revoke insert, update, delete, truncate, references, trigger on tables from anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 7. Secure random for player IDs and referral codes.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.gen_player_id()
 returns text language plpgsql set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; v text; b bytea; i int;
begin
  loop
    v := ''; b := extensions.gen_random_bytes(8);
    for i in 0..7 loop v := v || substr(alphabet, 1 + (get_byte(b, i) % 31), 1); end loop;
    exit when not exists (select 1 from public.profiles where player_id = v);
  end loop;
  return v;
end;
$function$;
create or replace function public.gen_referral_code()
 returns text language plpgsql set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare v text;
begin
  loop
    v := upper(substr(encode(extensions.gen_random_bytes(6), 'hex'), 1, 7));
    exit when not exists (select 1 from public.profiles where referral_code = v);
  end loop;
  return v;
end;
$function$;
revoke all on function public.gen_player_id() from public, anon, authenticated;
revoke all on function public.gen_referral_code() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 8. Hygiene: fixed search_path, and drop retired overloads that only raise or delegate.
-- ---------------------------------------------------------------------------------------------------------------
alter function public.forbid_mutation() set search_path = public, pg_temp;
alter function public.ist_day(timestamptz) set search_path = public, pg_temp;
alter function public._days(date, date) set search_path = public, pg_temp;
alter function public._mask_email(text) set search_path = public, pg_temp;
drop function if exists public.admin_adjust_wallet_balance(uuid, numeric);
drop function if exists public.admin_mark_withdrawal_paid(uuid, text);
drop function if exists public.admin_reject_withdrawal(uuid, text);
drop function if exists public.admin_set_is_admin(uuid, boolean);
drop function if exists public.admin_set_user_banned(uuid, boolean);
drop function if exists public.admin_set_user_pro(uuid, boolean);
drop function if exists public.credit_crypto_deposit(uuid, text, text, numeric, numeric, integer);

-- ---------------------------------------------------------------------------------------------------------------
-- 9. Belt and braces: server-only money functions are never callable from a browser, and no admin function is
--    callable signed out. (Already true on the live project today; this keeps it true after any future replace.)
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and (p.proname in ('ledger_post','audit_write','settle_wallet','settle_match','_apply_adjustment','_apply_withdrawal_paid',
                                 'hold_funds','release_funds','release_all_holds','credit_crypto_deposit','next_crypto_deposit_index',
                                 'record_dice_counts','record_match_rolls','_admin_session_ok','_refresh_daily_stats','_risk_scan',
                                 '_risk_scan_core','_risk_scan_dice','_risk_upsert','_stat_sum','_user_risk_scores','gen_player_id','gen_referral_code')) loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\_%' loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 10. Display names can never carry markup or be huge, whether set at sign-up (handle_new_user copies it from the
--     sign-up form) or edited later. Pages escape names too; this is the second wall.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public._clean_display_name()
 returns trigger language plpgsql set search_path to 'public', 'pg_temp'
as $function$
begin
  new.display_name := nullif(left(btrim(regexp_replace(coalesce(new.display_name, ''), '[<>&"''`\\[:cntrl:]]', '', 'g')), 40), '');
  if new.display_name is null then new.display_name := 'Player'; end if;
  return new;
end;
$function$;
revoke all on function public._clean_display_name() from public, anon, authenticated;
drop trigger if exists profiles_clean_name on public.profiles;
create trigger profiles_clean_name before insert or update of display_name on public.profiles
  for each row execute function public._clean_display_name();
