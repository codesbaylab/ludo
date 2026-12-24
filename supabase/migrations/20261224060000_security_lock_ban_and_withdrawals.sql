-- Security fix (audit Dec 24, 2026): players could unban themselves, and banned players could still withdraw.
--
-- 1. profiles_update_own lets a signed-in user update their own row. The protect trigger locked is_admin, is_pro,
--    withdrawals_frozen etc. but not is_banned, so `PATCH /rest/v1/profiles?id=eq.<me> {"is_banned": false}` undid a
--    ban. The trigger now locks is_banned too, except for the service role and admins with the support/super role
--    (admin_set_user_banned runs as the calling admin, so it keeps working).
-- 2. Column-level grants: a signed-in user may only update display_name and avatar_color on profiles (the app never
--    updates any other column from the browser). Defence in depth on top of the trigger.
-- 3. request_withdrawal now refuses banned accounts (it only checked withdrawals_frozen).
--
-- NOT applied to the live project yet. Apply after review.

create or replace function public.prevent_is_admin_self_update()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if auth.role() <> 'service_role' then
    new.is_admin := old.is_admin;
    new.admin_role := old.admin_role;
    new.is_pro := old.is_pro;
    new.pro_since := old.pro_since;
    new.pro_fee_paid := old.pro_fee_paid;
    new.referral_code := old.referral_code;
    new.referred_by := old.referred_by;
    new.player_id := old.player_id;
    new.withdrawals_frozen := old.withdrawals_frozen;
    new.id := old.id;
    new.created_at := old.created_at;
    -- Only support/super admins (via admin_set_user_banned) may change a ban.
    if coalesce(public.admin_role_of(auth.uid()), '') not in ('super', 'support') then
      new.is_banned := old.is_banned;
    end if;
  end if;
  return new;
end;
$function$;

revoke update on table public.profiles from authenticated, anon;
grant update (display_name, avatar_color) on table public.profiles to authenticated;

create or replace function public.request_withdrawal(p_amount numeric, p_address text)
 returns crypto_withdrawals
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v_row public.crypto_withdrawals; v_available numeric; v_frozen boolean; v_banned boolean;
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if not public.flag_on('withdrawals') then raise exception 'withdrawals are temporarily switched off'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if p_address is null or p_address !~ '^0x[0-9a-fA-F]{40}$' then
    raise exception 'destination address does not look like a valid BSC (BEP20) address';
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
revoke all on function public.request_withdrawal(numeric, text) from public, anon;
grant execute on function public.request_withdrawal(numeric, text) to authenticated;
