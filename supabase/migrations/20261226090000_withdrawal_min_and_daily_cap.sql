-- Full review Dec 26, item 10: withdrawals had no minimum and no daily cap (payouts are sent by hand, so a stream of
-- tiny requests costs admin time and gas, and a stolen account could empty itself in one go).
-- Defaults picked: minimum $10 per request, at most $1,000 requested per 24 hours (rejected requests don't count).
-- Super admins change both from Admin > Settings (admin_set_settings keys withdrawal_min / withdrawal_daily_max).
alter table public.app_settings
  add column if not exists withdrawal_min numeric not null default 10 check (withdrawal_min >= 0),
  add column if not exists withdrawal_daily_max numeric not null default 1000 check (withdrawal_daily_max > 0);

CREATE OR REPLACE FUNCTION public.request_withdrawal(p_amount numeric, p_address text)
 RETURNS public.crypto_withdrawals
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_row public.crypto_withdrawals; v_available numeric; v_frozen boolean; v_banned boolean;
  v_min numeric; v_daily numeric; v_24h numeric;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if not public.flag_on('withdrawals') then raise exception 'withdrawals are temporarily switched off'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if round(p_amount, 2) <> p_amount then raise exception 'amount can have at most 2 decimals'; end if;
  select withdrawal_min, withdrawal_daily_max into v_min, v_daily from public.app_settings where id = true;
  if p_amount < coalesce(v_min, 0) then raise exception 'minimum withdrawal is %', v_min; end if;
  if p_address is null or p_address !~ '^0x[0-9a-fA-F]{40}$' then
    raise exception 'destination address does not look like a valid BSC (BEP20) address';
  end if;
  if exists (select 1 from public.crypto_deposit_addresses where lower(address) = lower(p_address)) then
    raise exception 'that address is a Table Kings deposit address; use your own wallet address';
  end if;
  select withdrawals_frozen, is_banned into v_frozen, v_banned from public.profiles where id = auth.uid();
  if coalesce(v_banned, false) then raise exception 'account banned'; end if;
  if coalesce(v_frozen, false) then raise exception 'withdrawals are on hold for this account — please contact support'; end if;
  -- The wallet lock also serialises two requests from the same player, so the 24-hour sum below can't be raced.
  select balance - held into v_available from public.wallets where user_id = auth.uid() for update;
  if not found then raise exception 'wallet not found'; end if;
  select coalesce(sum(amount_inr), 0) into v_24h from public.crypto_withdrawals
   where user_id = auth.uid() and status <> 'rejected' and requested_at > now() - interval '24 hours';
  if v_daily is not null and v_24h + p_amount > v_daily then
    raise exception 'daily withdrawal limit reached (% per 24 hours, % left)', v_daily, greatest(v_daily - v_24h, 0);
  end if;
  if v_available < p_amount then raise exception 'insufficient available balance (some funds are locked in active games)'; end if;
  update public.wallets set balance = balance - p_amount, updated_at = now() where user_id = auth.uid();
  insert into public.crypto_withdrawals (user_id, amount_inr, destination_address, chain)
  values (auth.uid(), p_amount, p_address, 'bsc') returning * into v_row;
  perform public.ledger_post(auth.uid(), 'withdrawal_request', -p_amount, 'withdrawal', v_row.id::text, auth.uid(), null);
  return v_row;
end; $function$;

revoke all on function public.request_withdrawal(numeric, text) from public, anon;
grant execute on function public.request_withdrawal(numeric, text) to authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_settings(p_patch jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_before jsonb; v_k text; v_allowed text[] := array['maintenance','cash_tables','transfers','withdrawals','deposits','referrals','admin_mfa_required'];
begin
  perform public.require_admin_role(array[]::text[]);
  select jsonb_build_object('platform_fee_pct', platform_fee_pct, 'withdrawal_approval_min', withdrawal_approval_min, 'adjustment_approval_min', adjustment_approval_min,
    'withdrawal_min', withdrawal_min, 'withdrawal_daily_max', withdrawal_daily_max,
    'flags', flags, 'announcement', announcement, 'announcement_on', announcement_on, 'announcement_tone', announcement_tone) into v_before from public.app_settings where id = true;
  if p_patch ? 'platform_fee_pct' then
    if (p_patch ->> 'platform_fee_pct')::numeric < 0 or (p_patch ->> 'platform_fee_pct')::numeric > 50 then raise exception 'platform fee must be between 0 and 50'; end if;
    update public.app_settings set platform_fee_pct = (p_patch ->> 'platform_fee_pct')::numeric where id = true;
  end if;
  if p_patch ? 'withdrawal_approval_min' then update public.app_settings set withdrawal_approval_min = greatest((p_patch ->> 'withdrawal_approval_min')::numeric, 0) where id = true; end if;
  if p_patch ? 'adjustment_approval_min' then update public.app_settings set adjustment_approval_min = greatest((p_patch ->> 'adjustment_approval_min')::numeric, 0) where id = true; end if;
  if p_patch ? 'withdrawal_min' then
    if (p_patch ->> 'withdrawal_min')::numeric < 0 then raise exception 'minimum withdrawal cannot be negative'; end if;
    update public.app_settings set withdrawal_min = (p_patch ->> 'withdrawal_min')::numeric where id = true;
  end if;
  if p_patch ? 'withdrawal_daily_max' then
    if (p_patch ->> 'withdrawal_daily_max')::numeric <= 0 then raise exception 'daily withdrawal limit must be above zero'; end if;
    update public.app_settings set withdrawal_daily_max = (p_patch ->> 'withdrawal_daily_max')::numeric where id = true;
  end if;
  if p_patch ? 'flags' then
    for v_k in select jsonb_object_keys(p_patch -> 'flags') loop
      if not (v_k = any (v_allowed)) then raise exception 'unknown feature flag %', v_k; end if;
    end loop;
    update public.app_settings set flags = flags || (p_patch -> 'flags') where id = true;
  end if;
  if p_patch ? 'announcement' then update public.app_settings set announcement = left(coalesce(p_patch ->> 'announcement', ''), 400) where id = true; end if;
  if p_patch ? 'announcement_on' then update public.app_settings set announcement_on = (p_patch ->> 'announcement_on')::boolean where id = true; end if;
  if p_patch ? 'announcement_tone' then update public.app_settings set announcement_tone = p_patch ->> 'announcement_tone' where id = true; end if;
  update public.app_settings set updated_at = now() where id = true;
  perform public.audit_write('setting_changed', 'setting', 'platform', 'Platform settings', v_before, p_patch, null);
end;
$function$;
