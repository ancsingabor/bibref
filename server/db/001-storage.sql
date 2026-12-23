-- bibref storage, setup version 1.
-- Runs as one transaction and may be repeated. Works for an account that is not a
-- superuser but may create roles, such as Supabase's "postgres".
-- Touches only schema "bibref" and the three bibref_* roles. Contains no password:
-- set the password of bibref_server_login separately.
begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (select from pg_catalog.pg_roles where rolname = 'bibref_owner') then
    create role bibref_owner nologin;
  end if;
  if not exists (select from pg_catalog.pg_roles where rolname = 'bibref_runtime') then
    create role bibref_runtime nologin;
  end if;
  if not exists (select from pg_catalog.pg_roles where rolname = 'bibref_server_login') then
    create role bibref_server_login login;
  end if;
  -- Lets the setup account create objects as their owner, without inheriting its rights.
  execute pg_catalog.format('grant bibref_owner to %I with inherit false, set true', current_user);
end $$;

alter role bibref_server_login connection limit 10;
alter role bibref_server_login set statement_timeout = '4s';
alter role bibref_server_login set lock_timeout = '2s';
alter role bibref_server_login set idle_in_transaction_session_timeout = '5s';
grant bibref_runtime to bibref_server_login with inherit true, set false;

create schema if not exists bibref authorization bibref_owner;

set local role bibref_owner;
-- New functions are otherwise executable by everyone.
alter default privileges revoke execute on functions from public;

create table if not exists bibref.setup (
  only_row boolean primary key default true check (only_row),
  version integer not null,
  min_server_version integer not null,
  applied_at timestamptz not null default now()
);

create table if not exists bibref.limit_scope (scope text primary key);

create table if not exists bibref.session (
  space text not null,
  id text not null,
  scope text not null,
  owner text not null,
  engine_version text not null,
  revision integer not null default 0 check (revision >= 0),
  state text not null,
  closed boolean not null default false,
  created_at bigint not null,
  last_active_at bigint not null,
  expires_at bigint not null,
  parent_id text,
  run_deadline bigint,
  run_bytes bigint not null default 0 check (run_bytes >= 0),
  run_ended boolean not null default false,
  run_released boolean not null default false,
  primary key (space, id),
  check ((parent_id is null) = (run_deadline is null))
);
create index if not exists session_capacity on bibref.session (scope, expires_at);
create index if not exists session_expiry on bibref.session (expires_at);
create index if not exists session_run on bibref.session (space, parent_id) where parent_id is not null;

-- Command and body are JSON text written by the server and are returned unchanged.
create table if not exists bibref.command_record (
  space text not null,
  session_id text not null,
  revision integer not null,
  request_id text not null,
  command text not null,
  body text not null,
  primary key (space, session_id, revision),
  unique (space, session_id, request_id),
  foreign key (space, session_id) references bibref.session on delete cascade
);

create table if not exists bibref.lease (
  space text not null,
  session_id text not null,
  scope text not null,
  token text not null,
  request_id text not null,
  command text not null,
  started_at bigint not null,
  deadline bigint not null,
  expires_at bigint not null,
  day date not null,
  reserved_ms bigint not null check (reserved_ms > 0),
  cancelled boolean not null default false,
  primary key (space, session_id),
  foreign key (space, session_id) references bibref.session on delete cascade
);
create index if not exists lease_scope on bibref.lease (scope, expires_at);

create table if not exists bibref.usage_day (
  scope text not null,
  day date not null,
  charged_ms bigint not null check (charged_ms >= 0),
  primary key (scope, day)
);

create table if not exists bibref.rate_window (
  bucket text primary key,
  used integer not null check (used >= 0),
  expires_at bigint not null
);
create index if not exists rate_window_expiry on bibref.rate_window (expires_at);

create table if not exists bibref.activity (
  scope text not null,
  browser_id text not null,
  seen_at bigint not null,
  primary key (scope, browser_id)
);
create index if not exists activity_seen on bibref.activity (scope, seen_at);

-- Second barrier: no policies exist, so only the owner can see rows.
alter table bibref.setup enable row level security;
alter table bibref.limit_scope enable row level security;
alter table bibref.session enable row level security;
alter table bibref.command_record enable row level security;
alter table bibref.lease enable row level security;
alter table bibref.usage_day enable row level security;
alter table bibref.rate_window enable row level security;
alter table bibref.activity enable row level security;

---------------------------------------------------------------------------------------
-- Internal helpers. Not executable by the server login.
---------------------------------------------------------------------------------------

-- Serializes every decision about slots, daily time and capacity in one scope.
create or replace function bibref.lock_scope(p_scope text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into bibref.limit_scope (scope) values (p_scope) on conflict do nothing;
  perform 1 from bibref.limit_scope where scope = p_scope for update;
end $$;

-- Keeps the newest records within the count and byte limits. Bytes are those of the JSON
-- list sent to browsers: brackets, commas and record bodies.
create or replace function bibref.trim_history(p_space text, p_id text, p_max integer, p_bytes bigint)
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  keep_from integer;
  kept bigint;
begin
  select min(w.revision), max(w.total) into keep_from, kept from (
    select r.revision, row_number() over (order by r.revision desc) as n,
      1 + sum(octet_length(r.body) + 1) over (order by r.revision desc) as total
    from bibref.command_record r where r.space = p_space and r.session_id = p_id) w
    where w.n <= p_max and w.total <= p_bytes;
  delete from bibref.command_record r where r.space = p_space and r.session_id = p_id
    and (keep_from is null or r.revision < keep_from);
  return coalesce(kept, 2);
end $$;

-- Records an expired reservation as interrupted. The session row must be locked.
-- The full reservation stays charged.
create or replace function bibref.recover(p_space text, p_id text, p_now bigint) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  l bibref.lease;
  s bibref.session;
begin
  delete from bibref.lease where space = p_space and session_id = p_id and expires_at <= p_now
    returning * into l;
  if not found then return false; end if;
  update bibref.session set revision = revision + 1 where space = p_space and id = p_id
    returning * into s;
  insert into bibref.command_record (space, session_id, revision, request_id, command, body)
  values (p_space, p_id, s.revision, l.request_id, l.command, json_build_object(
    'requestId', l.request_id, 'command', l.command::json, 'status', 'failed', 'code', 'interrupted',
    'message', 'The server stopped before completing this command. Previous state was retained.',
    'startedAt', l.started_at, 'finishedAt', p_now, 'durationMs', l.reserved_ms,
    'revision', s.revision, 'events', json_build_array())::text);
  perform bibref.trim_history(p_space, p_id, case when s.parent_id is null then 100 else 256 end, 2097152);
  return true;
end $$;

create or replace function bibref.session_json(s bibref.session) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('id', s.id, 'owner', s.owner, 'version', s.engine_version,
    'revision', s.revision, 'state', s.state::json, 'closed', s.closed,
    'createdAt', s.created_at, 'lastActiveAt', s.last_active_at,
    'history', coalesce((select json_agg(r.body::json order by r.revision) from bibref.command_record r
      where r.space = s.space and r.session_id = s.id), json_build_array()),
    'python', case when s.parent_id is not null then json_build_object('parentId', s.parent_id,
      'deadline', s.run_deadline, 'bytes', s.run_bytes, 'ended', s.run_ended) end)
$$;

create or replace function bibref.lease_json(l bibref.lease) returns json
language sql immutable security definer set search_path = '' as $$
  select json_build_object('requestId', l.request_id, 'command', l.command::json,
    'startedAt', l.started_at, 'deadline', l.deadline)
$$;

---------------------------------------------------------------------------------------
-- Server functions. Refusals are returned as {"error": code}.
---------------------------------------------------------------------------------------

create or replace function bibref.ready() returns json
language sql volatile security definer set search_path = '' as $$
  select json_build_object('version', s.version, 'minServerVersion', s.min_server_version,
    'now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint) from bibref.setup s
$$;

create or replace function bibref.session_create(p_space text, p_scope text, p_id text, p_owner text,
  p_version text, p_state text, p_now bigint, p_ttl_ms bigint, p_slot_bytes bigint, p_storage_bytes bigint)
returns json language plpgsql security definer set search_path = '' as $$
begin
  perform bibref.lock_scope(p_scope);
  if ((select count(*) from bibref.session where scope = p_scope and expires_at > p_now) + 1)
      * p_slot_bytes > p_storage_bytes then
    return json_build_object('error', 'storage_full');
  end if;
  insert into bibref.session (space, id, scope, owner, engine_version, state, created_at, last_active_at, expires_at)
  values (p_space, p_id, p_scope, p_owner, p_version, p_state, p_now, p_now, p_now + p_ttl_ms);
  return json_build_object('ok', true);
end $$;

-- A null p_ttl_ms reads without extending the session's life.
create or replace function bibref.session_get(p_space text, p_id text, p_owner text, p_now bigint, p_ttl_ms bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare
  s bibref.session;
  l bibref.lease;
begin
  perform 1 from bibref.session where space = p_space and id = p_id and owner = p_owner
    and expires_at > p_now for update;
  if not found then return json_build_object('error', 'not_found'); end if;
  perform bibref.recover(p_space, p_id, p_now);
  update bibref.session set expires_at = p_now + p_ttl_ms
    where space = p_space and id = p_id and p_ttl_ms is not null;
  select * into s from bibref.session where space = p_space and id = p_id;
  select * into l from bibref.lease where space = p_space and session_id = p_id;
  return json_build_object('session', bibref.session_json(s),
    'active', case when l.token is not null then bibref.lease_json(l) end);
end $$;

create or replace function bibref.session_remove(p_space text, p_id text, p_owner text, p_now bigint)
returns json language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from bibref.session where space = p_space and id = p_id and owner = p_owner
    and expires_at > p_now for update;
  if not found then return json_build_object('error', 'not_found'); end if;
  if exists (select from bibref.lease where space = p_space and session_id = p_id and expires_at > p_now) then
    return json_build_object('error', 'busy');
  end if;
  delete from bibref.session where space = p_space and id = p_id;
  return json_build_object('ok', true);
end $$;

create or replace function bibref.command_claim(p_space text, p_scope text, p_id text, p_owner text,
  p_revision integer, p_request_id text, p_command text, p_version text, p_token text, p_now bigint,
  p_reserved_ms bigint, p_day date, p_concurrency integer, p_daily_ms bigint, p_ttl_ms bigint, p_slot_bytes bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare
  s bibref.session;
  l bibref.lease;
  r bibref.command_record;
  history_bytes bigint;
begin
  perform bibref.lock_scope(p_scope);
  perform 1 from bibref.session where space = p_space and id = p_id and owner = p_owner
    and expires_at > p_now for update;
  if not found then return json_build_object('error', 'not_found'); end if;
  perform bibref.recover(p_space, p_id, p_now);
  select * into s from bibref.session where space = p_space and id = p_id;

  select * into r from bibref.command_record
    where space = p_space and session_id = p_id and request_id = p_request_id;
  if found then
    if r.command <> p_command then return json_build_object('error', 'request_id_reused'); end if;
    return json_build_object('status', 'recorded', 'record', r.body::json, 'revision', s.revision);
  end if;
  select * into l from bibref.lease where space = p_space and session_id = p_id;
  if found then
    if l.request_id = p_request_id and l.command = p_command then
      return json_build_object('status', 'running', 'active', bibref.lease_json(l));
    end if;
    return json_build_object('error', 'busy');
  end if;

  if s.closed then return json_build_object('error', 'closed'); end if;
  if s.parent_id is not null then
    if p_now >= s.run_deadline then return json_build_object('error', 'timeout'); end if;
    if s.revision >= 256 then return json_build_object('error', 'operation_limit'); end if;
    if s.run_bytes >= 2097152 then return json_build_object('error', 'output_limit'); end if;
  end if;
  if s.engine_version <> p_version then return json_build_object('error', 'incompatible_version'); end if;
  if s.revision <> p_revision then return json_build_object('error', 'stale_revision'); end if;

  if (select count(*) from bibref.lease where scope = p_scope and expires_at > p_now) >= p_concurrency then
    return json_build_object('error', 'capacity');
  end if;
  if coalesce((select charged_ms from bibref.usage_day where scope = p_scope and day = p_day), 0)
      + p_reserved_ms > p_daily_ms then
    return json_build_object('error', 'daily_budget');
  end if;
  select coalesce(sum(octet_length(body) + 1), 1) + 1 into history_bytes
    from bibref.command_record where space = p_space and session_id = p_id;
  -- 1024 bytes cover the session's own identifiers, times and flags.
  if octet_length(s.state) + history_bytes + octet_length(p_command) + 1024 > p_slot_bytes then
    return json_build_object('error', 'storage_full');
  end if;

  insert into bibref.usage_day as u (scope, day, charged_ms) values (p_scope, p_day, p_reserved_ms)
    on conflict (scope, day) do update set charged_ms = u.charged_ms + excluded.charged_ms;
  insert into bibref.lease (space, session_id, scope, token, request_id, command, started_at, deadline,
    expires_at, day, reserved_ms)
  values (p_space, p_id, p_scope, p_token, p_request_id, p_command, p_now, p_now + p_reserved_ms,
    p_now + p_reserved_ms + 30000, p_day, p_reserved_ms);
  update bibref.session set expires_at = case when s.parent_id is null then p_now + p_ttl_ms
    else s.run_deadline + 30000 end where space = p_space and id = p_id;
  return json_build_object('status', 'accepted', 'session', bibref.session_json(s));
end $$;

create or replace function bibref.command_poll(p_space text, p_id text, p_token text, p_now bigint)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('cancel', not exists (select from bibref.lease where space = p_space
    and session_id = p_id and token = p_token and expires_at > p_now and not cancelled))
$$;

create or replace function bibref.command_cancel(p_space text, p_id text, p_owner text, p_request_id text, p_now bigint)
returns json language plpgsql security definer set search_path = '' as $$
begin
  update bibref.lease l set cancelled = true from bibref.session s
    where s.space = p_space and s.id = p_id and s.owner = p_owner and s.expires_at > p_now
      and l.space = s.space and l.session_id = s.id and l.request_id = p_request_id and l.expires_at > p_now;
  if not found then return json_build_object('error', 'not_found'); end if;
  return json_build_object('ok', true);
end $$;

-- A null p_state records an outcome without changing the saved state. A Python run is
-- closed and cleared instead, using p_initial_state. p_run_bytes is the run's new total.
create or replace function bibref.command_finish(p_space text, p_id text, p_token text, p_revision integer,
  p_now bigint, p_state text, p_body text, p_closed boolean, p_duration_ms bigint, p_ttl_ms bigint,
  p_max_history integer, p_transcript_bytes bigint, p_slot_bytes bigint, p_run_bytes bigint, p_initial_state text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  s bibref.session;
  l bibref.lease;
  new_state text;
  history_bytes bigint;
begin
  select * into s from bibref.session where space = p_space and id = p_id and expires_at > p_now for update;
  select * into l from bibref.lease where space = p_space and session_id = p_id for update;
  if l.token is null or l.token <> p_token or l.expires_at <= p_now then
    return json_build_object('error', 'lease_lost');
  end if;
  if p_state is not null and l.cancelled then return json_build_object('error', 'cancelled'); end if;
  if s.id is null then return json_build_object('error', 'not_found'); end if;
  if s.revision <> p_revision then return json_build_object('error', 'stale_revision'); end if;

  new_state := case when p_state is not null then p_state
    when s.parent_id is not null then p_initial_state else s.state end;
  -- What stays: the newest records that fit, counting the new one first.
  select coalesce(max(w.total), 2) into history_bytes from (
    select row_number() over (order by h.revision desc) as n,
      1 + sum(h.bytes + 1) over (order by h.revision desc) as total
    from (select revision, octet_length(body) as bytes from bibref.command_record
        where space = p_space and session_id = p_id
      union all select s.revision + 1, octet_length(p_body)) h) w
    where w.n <= p_max_history and w.total <= p_transcript_bytes;
  if octet_length(new_state) + history_bytes + 1024 > p_slot_bytes then
    return json_build_object('error', 'storage_full');
  end if;

  update bibref.session set revision = s.revision + 1, state = new_state, last_active_at = p_now,
    closed = case when p_state is not null then p_closed else s.closed or s.parent_id is not null end,
    run_bytes = case when s.parent_id is null then 0 else greatest(s.run_bytes, p_run_bytes) end,
    expires_at = case when s.parent_id is null then p_now + p_ttl_ms else s.run_deadline + 30000 end
    where space = p_space and id = p_id;
  insert into bibref.command_record (space, session_id, revision, request_id, command, body)
    values (p_space, p_id, s.revision + 1, l.request_id, l.command, p_body);
  perform bibref.trim_history(p_space, p_id, p_max_history, p_transcript_bytes);
  delete from bibref.lease where space = p_space and session_id = p_id;
  update bibref.usage_day set charged_ms = charged_ms - greatest(0, l.reserved_ms - greatest(0, p_duration_ms))
    where scope = l.scope and day = l.day;
  return json_build_object('revision', s.revision + 1);
end $$;

-- Checks every window before counting in any of them.
create or replace function bibref.rate_take(p_buckets text[], p_limits integer[], p_windows_ms bigint[],
  p_names text[], p_now bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare
  i integer;
  w bibref.rate_window;
begin
  -- Creates missing windows and locks all of them in one fixed order.
  insert into bibref.rate_window as r (bucket, used, expires_at)
    select b, 0, 0 from unnest(p_buckets) b order by b collate "C"
    on conflict (bucket) do update set used = r.used;
  for i in 1 .. cardinality(p_buckets) loop
    select * into w from bibref.rate_window where bucket = p_buckets[i];
    if w.expires_at > p_now and w.used >= p_limits[i] then
      return json_build_object('error', 'rate_limit', 'rateLimit', p_names[i],
        'retryAfter', greatest(1, ceil((w.expires_at - p_now) / 1000.0))::integer);
    end if;
  end loop;
  for i in 1 .. cardinality(p_buckets) loop
    update bibref.rate_window set used = case when expires_at > p_now then used + 1 else 1 end,
      expires_at = case when expires_at > p_now then expires_at else p_now + p_windows_ms[i] end
      where bucket = p_buckets[i];
  end loop;
  return json_build_object('ok', true);
end $$;

create or replace function bibref.usage_read(p_scope text, p_day date, p_now bigint)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'occupiedSlots', (select count(*) from bibref.lease where scope = p_scope and expires_at > p_now),
    'chargedMs', coalesce((select charged_ms from bibref.usage_day where scope = p_scope and day = p_day), 0),
    'reservedMs', coalesce((select sum(reserved_ms) from bibref.lease
      where scope = p_scope and day = p_day and expires_at > p_now), 0),
    'activeBrowsers', (select count(*) from bibref.activity where scope = p_scope and seen_at > p_now - 900000))
$$;

-- Writes at most once a minute per browser, so a suppressed repeat never extends expiry.
create or replace function bibref.activity_touch(p_scope text, p_browser_id text, p_now bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare
  surplus text[];
begin
  if not exists (select from bibref.activity where scope = p_scope and browser_id = p_browser_id
      and seen_at > p_now - 60000) then
    perform bibref.lock_scope(p_scope);
    delete from bibref.activity where scope = p_scope and seen_at <= p_now - 900000;
    insert into bibref.activity as a (scope, browser_id, seen_at) values (p_scope, p_browser_id, p_now)
      on conflict (scope, browser_id) do update set seen_at = greatest(a.seen_at, excluded.seen_at);
    -- Collected once first: a join here is slow while the table has no statistics.
    surplus := array(select browser_id from bibref.activity where scope = p_scope
      order by seen_at desc, browser_id offset 10000);
    if cardinality(surplus) > 0 then
      delete from bibref.activity where scope = p_scope and browser_id = any(surplus);
    end if;
  end if;
  return json_build_object('ok', true);
end $$;

create or replace function bibref.run_create(p_space text, p_parent_space text, p_scope text, p_parent_id text,
  p_owner text, p_version text, p_revision integer, p_id text, p_now bigint, p_deadline bigint,
  p_slot_bytes bigint, p_storage_bytes bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare
  parent bibref.session;
begin
  perform bibref.lock_scope(p_scope);
  select * into parent from bibref.session where space = p_parent_space and id = p_parent_id
    and owner = p_owner and expires_at > p_now for update;
  if not found then return json_build_object('error', 'not_found'); end if;
  if parent.closed then return json_build_object('error', 'closed'); end if;
  if parent.engine_version <> p_version then return json_build_object('error', 'incompatible_version'); end if;
  if parent.revision <> p_revision then return json_build_object('error', 'stale_revision'); end if;
  if exists (select from bibref.lease where space = p_parent_space and session_id = p_parent_id)
      or exists (select from bibref.session where space = p_space and parent_id = p_parent_id
        and not run_released and expires_at > p_now) then
    return json_build_object('error', 'busy');
  end if;
  if ((select count(*) from bibref.session where scope = p_scope and expires_at > p_now) + 1)
      * p_slot_bytes > p_storage_bytes then
    return json_build_object('error', 'storage_full');
  end if;
  insert into bibref.session (space, id, scope, owner, engine_version, state, created_at, last_active_at,
    expires_at, parent_id, run_deadline)
  values (p_space, p_id, p_scope, p_owner, p_version, parent.state, p_now, p_now,
    p_deadline + 30000, p_parent_id, p_deadline);
  return json_build_object('id', p_id, 'deadline', p_deadline);
end $$;

create or replace function bibref.run_end(p_space text, p_id text, p_parent_id text, p_owner text, p_now bigint)
returns json language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from bibref.session where space = p_space and id = p_id and parent_id = p_parent_id
    and owner = p_owner and expires_at > p_now for update;
  if not found then return json_build_object('error', 'not_found'); end if;
  update bibref.lease set cancelled = true where space = p_space and session_id = p_id and expires_at > p_now;
  if found then
    update bibref.session set run_ended = true, closed = true where space = p_space and id = p_id;
  else
    delete from bibref.session where space = p_space and id = p_id;
  end if;
  return json_build_object('ok', true);
end $$;

-- Releases the parent and keeps only the last outcome for 60 seconds.
create or replace function bibref.run_seal(p_space text, p_id text, p_parent_id text, p_owner text,
  p_initial_state text, p_now bigint)
returns json language plpgsql security definer set search_path = '' as $$
begin
  update bibref.session set closed = true, state = p_initial_state, run_released = true, expires_at = p_now + 60000
    where space = p_space and id = p_id and parent_id = p_parent_id and owner = p_owner and expires_at > p_now;
  if not found then return json_build_object('error', 'not_found'); end if;
  delete from bibref.command_record r where r.space = p_space and r.session_id = p_id
    and r.revision < (select max(revision) from bibref.command_record where space = p_space and session_id = p_id);
  return json_build_object('ok', true);
end $$;

---------------------------------------------------------------------------------------
-- Scheduled cleanup. Not executable by the server login. The batch size only bounds one run;
-- it is far above what rate limits allow to accumulate between runs.
---------------------------------------------------------------------------------------

create or replace function bibref.cleanup(
  p_now bigint default floor(extract(epoch from clock_timestamp()) * 1000)::bigint, p_batch integer default 1000000)
returns json language plpgsql security definer set search_path = '' as $$
declare
  s record;
  interrupted integer := 0;
  sessions integer;
  windows integer;
  browsers integer;
  days integer;
begin
  for s in select x.space, x.id from bibref.session x join bibref.lease l on l.space = x.space and l.session_id = x.id
      where l.expires_at <= p_now and x.expires_at > p_now limit p_batch for update of x skip locked loop
    if bibref.recover(s.space, s.id, p_now) then interrupted := interrupted + 1; end if;
  end loop;
  delete from bibref.session d using (select space, id from bibref.session where expires_at <= p_now
    limit p_batch for update skip locked) x where d.space = x.space and d.id = x.id;
  get diagnostics sessions = row_count;
  delete from bibref.rate_window d using (select bucket from bibref.rate_window where expires_at <= p_now
    limit p_batch for update skip locked) x where d.bucket = x.bucket;
  get diagnostics windows = row_count;
  delete from bibref.activity d using (select scope, browser_id from bibref.activity where seen_at <= p_now - 900000
    limit p_batch for update skip locked) x where d.scope = x.scope and d.browser_id = x.browser_id;
  get diagnostics browsers = row_count;
  delete from bibref.usage_day u where u.day < (to_timestamp(p_now / 1000.0) at time zone 'UTC')::date - 2
    and not exists (select from bibref.lease l where l.scope = u.scope and l.day = u.day);
  get diagnostics days = row_count;
  return json_build_object('interrupted', interrupted, 'sessions', sessions, 'rateWindows', windows,
    'activity', browsers, 'days', days);
end $$;

---------------------------------------------------------------------------------------
-- Permissions
---------------------------------------------------------------------------------------

revoke all on schema bibref from public;
revoke all on all tables in schema bibref from public, bibref_runtime;
revoke all on all functions in schema bibref from public, bibref_runtime;
grant usage on schema bibref to bibref_runtime;
grant execute on function
  bibref.ready(),
  bibref.session_create(text, text, text, text, text, text, bigint, bigint, bigint, bigint),
  bibref.session_get(text, text, text, bigint, bigint),
  bibref.session_remove(text, text, text, bigint),
  bibref.command_claim(text, text, text, text, integer, text, text, text, text, bigint, bigint, date, integer, bigint, bigint, bigint),
  bibref.command_poll(text, text, text, bigint),
  bibref.command_cancel(text, text, text, text, bigint),
  bibref.command_finish(text, text, text, integer, bigint, text, text, boolean, bigint, bigint, integer, bigint, bigint, bigint, text),
  bibref.rate_take(text[], integer[], bigint[], text[], bigint),
  bibref.usage_read(text, date, bigint),
  bibref.activity_touch(text, text, bigint),
  bibref.run_create(text, text, text, text, text, text, integer, text, bigint, bigint, bigint, bigint),
  bibref.run_end(text, text, text, text, bigint),
  bibref.run_seal(text, text, text, text, text, bigint)
  to bibref_runtime;

insert into bibref.setup (version, min_server_version) values (1, 1) on conflict do nothing;

-- The account that ran this file also owns the scheduled job, which may only call cleanup.
do $$
begin
  execute pg_catalog.format('grant usage on schema bibref to %I', session_user);
  execute pg_catalog.format('grant execute on function bibref.cleanup(bigint, integer) to %I', session_user);
end $$;

reset role;
commit;
