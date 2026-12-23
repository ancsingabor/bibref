-- Removes only bibref's own scheduled job, if it exists.
select cron.unschedule(jobid) from cron.job where jobname = 'bibref-cleanup';
