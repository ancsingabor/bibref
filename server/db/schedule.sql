-- Supabase only: removes expired bibref data every six hours, even without visitors.
-- Requires pg_cron. Repeating this keeps one job and touches no other job.
select cron.schedule('bibref-cleanup', '17 */6 * * *', 'select bibref.cleanup()');
