-- Full review Dec 26, item 6: transfer_balance ignored profiles.withdrawals_frozen, so a player whose withdrawals
-- an admin had frozen could send the money to a friend, who could then withdraw it. A frozen player can no longer
-- send. Receiving is still allowed (money sent to a frozen account stays frozen). Everything else is unchanged.
CREATE OR REPLACE FUNCTION public.transfer_balance(p_player_id text, p_amount numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid(); v_sender public.profiles; v_recipient public.profiles;
  v_amount numeric := round(p_amount, 2); v_min numeric; v_max numeric; v_daily numeric; v_sent_24h numeric;
  v_available numeric; v_first uuid; v_second uuid; v_tid uuid;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if not public.flag_on('transfers') then raise exception 'transfers are temporarily switched off'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'amount must be positive'; end if;
  select * into v_sender from public.profiles where id = v_uid;
  if not found then raise exception 'profile not found'; end if;
  if v_sender.is_banned then raise exception 'account banned'; end if;
  if coalesce(v_sender.withdrawals_frozen, false) then
    raise exception 'transfers are on hold for this account — please contact support';
  end if;
  select * into v_recipient from public.profiles where player_id = upper(trim(p_player_id));
  if not found or v_recipient.is_banned then raise exception 'player not found'; end if;
  if v_recipient.id = v_uid then raise exception 'you cannot send money to yourself'; end if;

  select transfer_min, transfer_max, transfer_daily_max into v_min, v_max, v_daily from public.app_settings where id = true;
  if v_amount < v_min then raise exception 'minimum transfer is %', v_min; end if;
  if v_amount > v_max then raise exception 'maximum per transfer is %', v_max; end if;

  v_first := least(v_uid, v_recipient.id); v_second := greatest(v_uid, v_recipient.id);
  perform 1 from public.wallets where user_id = v_first for update;
  perform 1 from public.wallets where user_id = v_second for update;

  -- Re-read the freeze under the wallet lock, so a freeze that lands while this call waits still counts.
  if exists (select 1 from public.profiles where id = v_uid and withdrawals_frozen) then
    raise exception 'transfers are on hold for this account — please contact support';
  end if;

  select coalesce(sum(amount), 0) into v_sent_24h from public.transfers where sender_id = v_uid and created_at > now() - interval '24 hours';
  if v_sent_24h + v_amount > v_daily then raise exception 'daily transfer limit reached (% per 24 hours)', v_daily; end if;
  select balance - held into v_available from public.wallets where user_id = v_uid;
  if v_available < v_amount then raise exception 'insufficient available balance (some funds are locked in active games)'; end if;

  insert into public.transfers (sender_id, recipient_id, amount) values (v_uid, v_recipient.id, v_amount) returning id into v_tid;
  update public.wallets set balance = balance - v_amount, updated_at = now() where user_id = v_uid;
  update public.wallets set balance = balance + v_amount, updated_at = now() where user_id = v_recipient.id;
  perform public.ledger_post(v_uid, 'transfer_out', -v_amount, 'transfer', v_tid::text, v_uid, 'to ' || v_recipient.player_id);
  perform public.ledger_post(v_recipient.id, 'transfer_in', v_amount, 'transfer', v_tid::text, v_uid, 'from ' || v_sender.player_id);
  return jsonb_build_object('amount', v_amount, 'to', v_recipient.display_name, 'balance', v_available - v_amount);
end;
$function$;

revoke all on function public.transfer_balance(text, numeric) from public, anon;
grant execute on function public.transfer_balance(text, numeric) to authenticated;
