-- Run the sweep every 10 minutes. The x-cron-secret value is read from Vault at run time
-- (secret name: awoc_cron_secret), so it is never stored in this repository.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.unschedule(jobid) from cron.job where jobname = 'awoc-sweep';
select cron.schedule('awoc-sweep', '*/10 * * * *', $job$
  select net.http_post(
    url := 'https://ydtivlzcqzmwyehunyly.supabase.co/functions/v1/daily-sweep',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'awoc_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000)
$job$);

-- keep pg_cron's own run log small
select cron.unschedule(jobid) from cron.job where jobname = 'awoc-cron-log-cleanup';
select cron.schedule('awoc-cron-log-cleanup', '30 3 * * *',
  $job$ delete from cron.job_run_details where end_time < now() - interval '3 days' $job$);
