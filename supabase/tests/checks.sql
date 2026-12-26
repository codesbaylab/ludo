\set ON_ERROR_STOP 0
\set B '00000000-0000-0000-0000-00000000000b'
\set C '00000000-0000-0000-0000-00000000000c'
\set A '00000000-0000-0000-0000-00000000000a'
-- Sections 1-15 check older rules with tiny amounts; the withdrawal minimum is tested in section 16.
update public.app_settings set withdrawal_min = 0 where id = true;
\echo '--- 1. a player cannot call settle_match'
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; select public.settle_match('[{"user_id":"00000000-0000-0000-0000-00000000000b","delta":100,"release":0},{"user_id":"00000000-0000-0000-0000-00000000000c","delta":0,"release":0}]', 'match_result', 'match', 'x'); commit;
\echo '--- 2. valid settlement (bob wins 8, cat loses 10)'
begin; set local role service_role; select public.settle_match('[{"user_id":"00000000-0000-0000-0000-00000000000b","delta":8,"release":10},{"user_id":"00000000-0000-0000-0000-00000000000c","delta":-10,"release":10}]', 'match_result', 'match', 'm1'); commit;
select 'balances: ' || string_agg(user_id::text || '=' || balance || '/held ' || held, ', ' order by user_id) from public.wallets where user_id in (:'B', :'C');
\echo '--- 3. same match again is refused'
begin; set local role service_role; select public.settle_match('[{"user_id":"00000000-0000-0000-0000-00000000000b","delta":8,"release":0},{"user_id":"00000000-0000-0000-0000-00000000000c","delta":0,"release":0}]', 'match_result', 'match', 'm1'); commit;
\echo '--- 4. payouts bigger than losses are refused'
update public.wallets set held = 10 where user_id in (:'B', :'C');
begin; set local role service_role; select public.settle_match('[{"user_id":"00000000-0000-0000-0000-00000000000b","delta":12,"release":10},{"user_id":"00000000-0000-0000-0000-00000000000c","delta":-10,"release":10}]', 'match_result', 'match', 'm2'); commit;
\echo '--- 5. a loss larger than the hold is refused'
begin; set local role service_role; select public.settle_match('[{"user_id":"00000000-0000-0000-0000-00000000000b","delta":5,"release":0},{"user_id":"00000000-0000-0000-0000-00000000000c","delta":-6,"release":5}]', 'match_result', 'match', 'm3'); commit;
\echo '--- 6. a hold that was already released is refused (the race)'
update public.wallets set held = 0 where user_id = :'C';
begin; set local role service_role; select public.settle_match('[{"user_id":"00000000-0000-0000-0000-00000000000b","delta":8,"release":10},{"user_id":"00000000-0000-0000-0000-00000000000c","delta":-10,"release":10}]', 'match_result', 'match', 'm4'); commit;
select 'balances unchanged after refusals: ' || string_agg(balance::text, ', ' order by user_id) from public.wallets where user_id in (:'B', :'C');
\echo '--- 7. withdrawal to one of our deposit addresses is refused; to a normal address works'
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select public.request_withdrawal(5, '0xabcdef0000000000000000000000000000000001'); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select (public.request_withdrawal(5, '0x' || repeat('b',40))).status; commit;
\echo '--- 8. payout tx hash rules'
begin; set local role authenticated; select public._apply_withdrawal_paid((select id from public.crypto_withdrawals limit 1), '0x' || repeat('1',64)); commit;
select public._apply_withdrawal_paid((select id from public.crypto_withdrawals limit 1), 'paid it');
select public._apply_withdrawal_paid((select id from public.crypto_withdrawals limit 1), '0x' || repeat('1',64));
select 'withdrawal status: ' || status || ' ' || tx_hash from public.crypto_withdrawals;
\echo '--- 9. admin 2-step login'
begin; set local role authenticated; set local request.jwt.claim.sub = :'A'; set local request.jwt.claim.role = 'authenticated'; select 'no factor, flag off, aal1 -> admin? ' || public.is_admin(auth.uid()); commit;
insert into auth.mfa_factors (user_id, status) values (:'A', 'verified');
begin; set local role authenticated; set local request.jwt.claim.sub = :'A'; set local request.jwt.claim.role = 'authenticated'; select 'factor, aal1 -> admin? ' || public.is_admin(auth.uid()) || ', role ' || coalesce(public.admin_role_of(auth.uid()), 'none'); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'A'; set local request.jwt.claim.role = 'authenticated'; select public.admin_set_user_banned(:'B', true, 'x'); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'A'; set local request.jwt.claim.role = 'authenticated'; set local request.jwt.claim.aal = 'aal2'; select 'factor, aal2 -> admin? ' || public.is_admin(auth.uid()); select public.admin_set_settings('{"flags":{"admin_mfa_required":true}}'); commit;
delete from auth.mfa_factors;
begin; set local role authenticated; set local request.jwt.claim.sub = :'A'; set local request.jwt.claim.role = 'authenticated'; select 'no factor but flag on, aal1 -> admin? ' || public.is_admin(auth.uid()); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select 'player looking up admin -> ' || public.is_admin(:'A'::uuid); commit;
\echo '--- 10. match history only for players'
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select 'bob sees matches: ' || count(*) from public.matches; select 'bob sees match rows: ' || count(*) from public.match_players; commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'C'; set local request.jwt.claim.role = 'authenticated'; select 'cat sees matches: ' || count(*) from public.matches; commit;
\echo '--- 11. browsers cannot write tables'
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; insert into public.wallets values (gen_random_uuid(), 1000, 0); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; update public.wallets set balance = 1000 where user_id = auth.uid(); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; update public.profiles set display_name = 'bobby' where id = auth.uid(); commit;
select 'display name now: ' || display_name from public.profiles where id = :'B';
\echo '--- 12. secure ids'
select 'player id: ' || public.gen_player_id() || ', referral: ' || public.gen_referral_code();
\echo '--- 13. display names are cleaned'
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; update public.profiles set display_name = '<img src=x onerror=alert(1)>' || repeat('y', 60) where id = auth.uid(); commit;
select 'name now: ' || display_name || ' (len ' || length(display_name) || ')' from public.profiles where id = :'B';
insert into public.profiles (id, display_name) values (gen_random_uuid(), '"><script>');
select 'inserted name: ' || display_name from public.profiles where display_name like '%script%';
\echo '--- 14. bans: a player cannot unban themselves, and a banned player cannot withdraw'
begin; set local request.jwt.claim.role = 'service_role'; update public.profiles set is_banned = true where id = :'B'; commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; update public.profiles set is_banned = false where id = auth.uid(); commit;
select 'still banned: ' || is_banned from public.profiles where id = :'B';
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select public.request_withdrawal(1, '0x' || repeat('c',40)); commit;
\echo '--- 15. a player with frozen withdrawals cannot send money by transfer (can still receive)'
begin; set local request.jwt.claim.role = 'service_role'; update public.profiles set is_banned = false, withdrawals_frozen = false where id = :'B'; update public.profiles set player_id = 'BOBBOB22' where id = :'B'; update public.profiles set player_id = 'CATCAT33', withdrawals_frozen = true where id = :'C'; commit;
update public.wallets set balance = 50, held = 0 where user_id in (:'B', :'C');
begin; set local role authenticated; set local request.jwt.claim.sub = :'C'; set local request.jwt.claim.role = 'authenticated'; select public.transfer_balance('BOBBOB22', 5); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select 'bob -> frozen cat: ' || (public.transfer_balance('CATCAT33', 5) ->> 'amount'); commit;
select 'after: ' || string_agg(p.display_name || '=' || w.balance, ', ' order by p.display_name) from public.wallets w join public.profiles p on p.id = w.user_id where w.user_id in (:'B', :'C');
begin; set local request.jwt.claim.role = 'service_role'; update public.profiles set withdrawals_frozen = false where id = :'C'; commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'C'; set local request.jwt.claim.role = 'authenticated'; select 'unfrozen cat -> bob: ' || (public.transfer_balance('BOBBOB22', 5) ->> 'amount'); commit;
\echo '--- 16. withdrawals: $10 minimum and $1,000 per 24 hours (rejected requests do not count)'
update public.app_settings set flags = flags - 'admin_mfa_required', withdrawal_min = 10 where id = true;
begin; set local request.jwt.claim.role = 'service_role'; update public.profiles set is_banned = false, withdrawals_frozen = false where id = :'B'; commit;
update public.wallets set balance = 5000, held = 0 where user_id = :'B';
update public.crypto_withdrawals set requested_at = now() - interval '2 days' where user_id = :'B'; -- earlier sections' requests are outside the 24 hours
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select public.request_withdrawal(5, '0x' || repeat('d',40)); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select 'bob withdraws ' || (public.request_withdrawal(600, '0x' || repeat('d',40))).amount_inr; commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select public.request_withdrawal(500, '0x' || repeat('d',40)); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select 'bob withdraws ' || (public.request_withdrawal(400, '0x' || repeat('d',40))).amount_inr; commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select public.request_withdrawal(10, '0x' || repeat('d',40)); commit;
update public.crypto_withdrawals set status = 'rejected' where user_id = :'B' and amount_inr = 400;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select 'after a rejection bob withdraws ' || (public.request_withdrawal(10, '0x' || repeat('d',40))).amount_inr; commit;
select 'bob balance: ' || balance from public.wallets where user_id = :'B';
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select public.admin_set_settings('{"withdrawal_min": 20}'); commit;
begin; set local role authenticated; set local request.jwt.claim.sub = :'A'; set local request.jwt.claim.role = 'authenticated'; select public.admin_set_settings('{"withdrawal_min": 20, "withdrawal_daily_max": 2000}'); commit;
select 'limits now: ' || withdrawal_min || ' / ' || withdrawal_daily_max from public.app_settings;
begin; set local role authenticated; set local request.jwt.claim.sub = :'B'; set local request.jwt.claim.role = 'authenticated'; select public.request_withdrawal(15, '0x' || repeat('d',40)); commit;
