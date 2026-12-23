-- Removes bibref storage and all its data. Runs as one transaction.
-- Nothing is removed with CASCADE: if an object outside schema "bibref" depends on
-- something here, or a bibref role is used elsewhere, this stops and changes nothing.
-- Disable the login and run schedule.undo.sql first.
begin;
set local lock_timeout = '5s';
set local role bibref_owner;

do $$
declare
  f record;
begin
  for f in select p.oid::regprocedure as name from pg_catalog.pg_proc p
      where p.pronamespace = 'bibref'::regnamespace loop
    execute format('drop function %s restrict', f.name);
  end loop;
end $$;

drop table bibref.command_record, bibref.lease, bibref.session, bibref.limit_scope,
  bibref.usage_day, bibref.rate_window, bibref.activity, bibref.setup restrict;
drop schema bibref restrict;
alter default privileges grant execute on functions to public;

reset role;
drop role bibref_server_login;
drop role bibref_runtime;
drop role bibref_owner;
commit;
