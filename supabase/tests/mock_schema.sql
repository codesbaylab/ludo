create role anon; create role authenticated; create role service_role;
create schema auth; create schema extensions; create extension pgcrypto schema extensions;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true),''),'anon') $$;
create function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('aal', coalesce(nullif(current_setting('request.jwt.claim.aal', true),''),'aal1')) $$;
create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid, status text);
grant usage on schema auth, extensions to anon, authenticated, service_role;
create table public.profiles (id uuid primary key, display_name text, avatar_color text, created_at timestamptz default now(), is_admin boolean default false, is_banned boolean default false, is_pro boolean default false, pro_since timestamptz, pro_fee_paid numeric, referral_code text, referred_by uuid, player_id text, admin_role text, withdrawals_frozen boolean default false);
alter table public.profiles enable row level security;
create policy profiles_select_own on public.profiles for select using (auth.uid() = id);
create policy profiles_update_own on public.profiles for update using (auth.uid() = id);
create table public.wallets (user_id uuid primary key, balance numeric default 0 check (balance >= 0), held numeric default 0 check (held >= 0), updated_at timestamptz);
create table public.wallet_ledger (id bigserial primary key, user_id uuid, kind text, amount numeric, balance_after numeric, ref_type text, ref_id text, actor_id uuid, note text, created_at timestamptz default now());
create function public.forbid_mutation() returns trigger language plpgsql as $$ begin raise exception 'append only'; end $$;
create trigger wallet_ledger_append_only before delete or update on public.wallet_ledger for each row execute function public.forbid_mutation();
create table public.crypto_withdrawals (id uuid primary key default gen_random_uuid(), user_id uuid, amount_inr numeric check (amount_inr > 0), destination_address text, status text default 'pending', tx_hash text, admin_note text, requested_at timestamptz default now(), resolved_at timestamptz, chain text);
create table public.crypto_deposit_addresses (user_id uuid, chain text, derivation_index int unique, address text unique, primary key (user_id, chain));
create table public.app_settings (id boolean primary key, flags jsonb default '{}', platform_fee_pct numeric default 5, withdrawal_approval_min numeric default 0, adjustment_approval_min numeric default 0, announcement text, announcement_on boolean, announcement_tone text, updated_at timestamptz);
insert into public.app_settings (id, flags) values (true, '{"withdrawals":true}');
create table public.matches (id uuid primary key default gen_random_uuid(), status text, stake numeric, constraint matches_status_check check (status = any (array['waiting','active','finished'])));
create table public.match_players (id uuid primary key default gen_random_uuid(), match_id uuid, user_id uuid, result text);
create table public.rummy_matches (id uuid primary key default gen_random_uuid(), status text);
create table public.rummy_match_players (id uuid primary key default gen_random_uuid(), match_id uuid, user_id uuid, payout numeric);
alter table public.matches enable row level security; alter table public.match_players enable row level security;
alter table public.rummy_matches enable row level security; alter table public.rummy_match_players enable row level security;
create policy matches_select_authenticated on public.matches for select using (auth.role() = 'authenticated');
create policy match_players_select_authenticated on public.match_players for select using (auth.role() = 'authenticated');
create policy rummy_matches_select_authenticated on public.rummy_matches for select to authenticated using (true);
create policy rummy_match_players_select_authenticated on public.rummy_match_players for select to authenticated using (true);
grant all on all tables in schema public to anon, authenticated, service_role;
create function public.ist_day(ts timestamptz) returns date language sql as $$ select ts::date $$;
create function public._days(p_from date, p_to date) returns int language sql as $$ select p_to - p_from $$;
create function public._mask_email(p_email text) returns text language sql as $$ select p_email $$;
create function public.flag_on(p text) returns boolean language sql stable security definer set search_path to 'public' as $$ select coalesce((select (flags ->> p)::boolean from public.app_settings where id = true), true) $$;
create function public.audit_write(a text, b text, c text, d text, e jsonb, f jsonb, g text) returns void language sql as $$ select $$;
create function public.ledger_post(p_user uuid, p_kind text, p_amount numeric, p_ref_type text default null, p_ref_id text default null, p_actor uuid default null, p_note text default null) returns void language plpgsql security definer set search_path to 'public' as $$
begin if p_amount = 0 then return; end if;
insert into public.wallet_ledger (user_id, kind, amount, balance_after, ref_type, ref_id, actor_id, note) values (p_user, p_kind, p_amount, coalesce((select balance from public.wallets where user_id = p_user), 0), p_ref_type, p_ref_id, p_actor, p_note); end $$;
create function public.is_admin(uid uuid) returns boolean language sql stable security definer set search_path to 'public' as $$ select coalesce((select is_admin from public.profiles where id = uid), false) $$;
create function public.admin_role_of(uid uuid) returns text language sql stable security definer set search_path to 'public' as $$ select case when p.is_admin then coalesce(p.admin_role, 'super') end from public.profiles p where p.id = uid $$;
create function public.require_admin_role(p_roles text[]) returns text language plpgsql stable security definer set search_path to 'public' as $$ declare r text := public.admin_role_of(auth.uid()); begin if r is null then raise exception 'not authorized'; end if; if r <> 'super' and not (r = any (p_roles)) then raise exception 'role'; end if; return r; end $$;
create function public.admin_set_user_banned(p_user_id uuid, p_banned boolean, p_reason text) returns void language plpgsql security definer set search_path to 'public' as $$ begin perform public.require_admin_role(array['support']); update public.profiles set is_banned = p_banned where id = p_user_id; end $$;
create function public.prevent_is_admin_self_update() returns trigger language plpgsql as $$ begin return new; end $$;
create trigger profiles_protect_is_admin before update on public.profiles for each row execute function public.prevent_is_admin_self_update();
create function public.request_withdrawal(p_amount numeric, p_address text) returns crypto_withdrawals language plpgsql as $$ begin return null; end $$;
create function public.settle_wallet(p_user_id uuid, p_delta numeric, p_release numeric, p_kind text, p_ref_type text, p_ref_id text) returns numeric language plpgsql as $$ begin return 0; end $$;
create function public.settle_wallet(p_user_id uuid, p_delta numeric, p_release numeric) returns numeric language plpgsql as $$ begin return 0; end $$;
create function public.admin_set_user_banned(p_user_id uuid, p_banned boolean) returns void language sql as $$ select $$;
CREATE OR REPLACE FUNCTION public.admin_set_settings(p_patch jsonb)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare v_before jsonb; v_k text; v_allowed text[] := array['maintenance','cash_tables','transfers','withdrawals','deposits','referrals'];
begin
  perform public.require_admin_role(array[]::text[]);
  if p_patch ? 'flags' then
    for v_k in select jsonb_object_keys(p_patch -> 'flags') loop
      if not (v_k = any (v_allowed)) then raise exception 'unknown feature flag %', v_k; end if;
    end loop;
    update public.app_settings set flags = flags || (p_patch -> 'flags') where id = true;
  end if;
end;
$function$;
create function public.gen_player_id() returns text language sql as $$ select 'X' $$;
create function public.gen_referral_code() returns text language sql as $$ select 'X' $$;
-- users: a (admin super), b, c players

-- transfers (for the 20261226 transfer-freeze migration)
alter table public.app_settings add column transfer_min numeric default 1, add column transfer_max numeric default 500, add column transfer_daily_max numeric default 2000;
create table public.transfers (id uuid primary key default gen_random_uuid(), sender_id uuid, recipient_id uuid, amount numeric, created_at timestamptz default now());
grant all on public.transfers to anon, authenticated, service_role;
insert into public.profiles (id, display_name, is_admin, admin_role) values ('00000000-0000-0000-0000-00000000000a','admin',true,null);
insert into public.profiles (id, display_name) values ('00000000-0000-0000-0000-00000000000b','bob'), ('00000000-0000-0000-0000-00000000000c','cat');
insert into public.wallets values ('00000000-0000-0000-0000-00000000000b',20,10), ('00000000-0000-0000-0000-00000000000c',20,10), ('00000000-0000-0000-0000-00000000000a',0,0);
insert into public.crypto_deposit_addresses values ('00000000-0000-0000-0000-00000000000c','bsc',1,'0xAbCdEf0000000000000000000000000000000001');
insert into public.matches (id, status, stake) values ('11111111-1111-1111-1111-111111111111','finished',10), ('22222222-2222-2222-2222-222222222222','finished',10);
insert into public.match_players (match_id, user_id) values ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000b'), ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000c'), ('22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-00000000000c');
