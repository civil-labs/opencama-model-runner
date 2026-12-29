-- Who may do what. It runs after every migration, and can run any number of times.
--
-- The migrator is whoever runs this. It owns the tables, and is the only role
-- that changes them.
do $$
begin
  if not exists (select from pg_roles where rolname = 'model_runner_backend') then
    create role model_runner_backend login;
  end if;
  if not exists (select from pg_roles where rolname = 'model_runner_worker') then
    create role model_runner_worker login;
  end if;
end
$$;

-- Start from nothing, so taking a grant out of this file takes it away.
revoke create on schema public from public;
revoke all on all tables in schema public from model_runner_backend, model_runner_worker;
revoke all on all sequences in schema public from model_runner_backend, model_runner_worker;
grant usage on schema public to model_runner_backend, model_runner_worker;

grant select, insert, update, delete on
  users, sessions, datasets, projects, sale_decisions, sales_checks, runs, run_metrics, jobs
  to model_runner_backend;

-- The worker reads what a job froze, and writes its progress and results. It has
-- no access to users, sessions, projects or sale decisions.
grant select, update on datasets, sales_checks, runs, jobs to model_runner_worker;
grant select, insert, delete on run_metrics to model_runner_worker;

-- The queue. The backend adds and cancels jobs, and ends those of lost workers.
grant select, insert, update, delete on
  procrastinate_jobs, procrastinate_events, procrastinate_periodic_defers, procrastinate_workers
  to model_runner_backend, model_runner_worker;
grant usage, select on
  procrastinate_jobs_id_seq, procrastinate_events_id_seq, procrastinate_periodic_defers_id_seq,
  procrastinate_workers_id_seq
  to model_runner_backend, model_runner_worker;
