-- بوابة المشترك على الجديد (Supabase). الصق كله بـ SQL Editor واضغط Run. ينعاد بأمان.
create table if not exists public.cards (
  key text primary key check (length(key) between 20 and 100),
  tenant uuid not null,
  f jsonb not null default '{}'::jsonb,   -- معلومات المشترك للصفحة
  u jsonb not null default '{}'::jsonb,   -- الاستهلاك (يكتبه السيرفر)
  updated_at timestamptz not null default now()
);
alter table public.cards enable row level security;
drop policy if exists cards_owner on public.cards;
create policy cards_owner on public.cards for all to authenticated
  using (tenant = auth.uid()) with check (tenant = auth.uid() and octet_length(f::text) < 500000);
grant select, insert, update, delete on public.cards to authenticated;

-- صفحة المشترك (بدون حساب) تقرا بطاقة وحدة بس بمفتاحها الطويل
create or replace function public.card(k text) returns jsonb language sql stable security definer set search_path = public as $$
  select f || u from public.cards where key = k
$$;
revoke all on function public.card(text) from public;
grant execute on function public.card(text) to anon, authenticated;

-- طلب صيانة من صفحة المشترك: يوصل للوكيل بالتطبيق (طلب واحد كل 10 دقائق لكل مشترك)
create or replace function public.card_request(k text, kind text, txt text, speed text) returns boolean language plpgsql security definer set search_path = public as $$
declare t uuid; nm text; rid text;
begin
  select tenant, f->>'name' into t, nm from public.cards where key = k and k not like 'portal-%';
  if t is null then return false; end if;
  if exists (select 1 from public.docs where tenant = t and coll = 'reqs' and data->>'card' = k and updated_at > now() - interval '10 minutes') then return false; end if;
  rid := to_char(clock_timestamp(), 'YYMMDDHH24MISSMS') || substr(md5(random()::text), 1, 4);
  insert into public.docs (tenant, id, coll, data) values (t, 'reqs/' || rid, 'reqs', jsonb_build_object(
    'id', rid, 'ts', (extract(epoch from now()) * 1000)::bigint, 'card', k, 'name', coalesce(nm, ''),
    'kind', left(coalesce(kind, ''), 20), 'text', left(coalesce(txt, ''), 500), 'speed', left(coalesce(speed, ''), 80), 'done', false));
  return true;
end $$;
revoke all on function public.card_request(text, text, text, text) from public;
grant execute on function public.card_request(text, text, text, text) to anon, authenticated;

select 'تمام ✓ — بوابة المشترك جاهزة' as result;
