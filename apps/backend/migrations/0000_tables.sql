CREATE TABLE "datasets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"civil_os_dataset_id" uuid NOT NULL,
	"legal_as_of" timestamp with time zone NOT NULL,
	"sales_since" date NOT NULL,
	"schema_version" text,
	"status" text DEFAULT 'downloading' NOT NULL,
	"error" text,
	"folder" text NOT NULL,
	"summary" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	CONSTRAINT "datasets_civil_os_dataset_id" UNIQUE("civil_os_dataset_id"),
	CONSTRAINT "datasets_status" CHECK ("datasets"."status" in ('downloading', 'importing', 'ready', 'failed')),
	CONSTRAINT "datasets_ready" CHECK ("datasets"."status" <> 'ready' or "datasets"."summary" is not null)
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"queue_job_id" bigint NOT NULL,
	"dataset_id" uuid,
	"project_id" uuid,
	"sales_check_id" uuid,
	"run_id" uuid,
	"queued_by_id" uuid NOT NULL,
	"traceparent" text,
	"progress_stage" text,
	"progress_message" text,
	"progress_fraction" double precision,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "jobs_queue_job_id" UNIQUE("queue_job_id"),
	CONSTRAINT "jobs_kind" CHECK ("jobs"."kind" in ('import_dataset', 'check_sales', 'run_models')),
	CONSTRAINT "jobs_subject" CHECK (case "jobs"."kind"
        when 'import_dataset' then "jobs"."dataset_id" is not null and num_nonnulls("jobs"."sales_check_id", "jobs"."run_id") = 0
        when 'check_sales' then "jobs"."project_id" is not null and "jobs"."sales_check_id" is not null and "jobs"."run_id" is null
        when 'run_models' then "jobs"."project_id" is not null and "jobs"."run_id" is not null and "jobs"."sales_check_id" is null
      end),
	CONSTRAINT "jobs_progress" CHECK ("jobs"."progress_fraction" between 0 and 1)
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"dataset_id" uuid NOT NULL,
	"settings" jsonb NOT NULL,
	"settings_version" integer DEFAULT 1 NOT NULL,
	"accepted_steps" text[] DEFAULT '{}' NOT NULL,
	"duplicated_from_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_name" CHECK (length(trim("projects"."name")) between 1 and 120),
	CONSTRAINT "projects_accepted_steps" CHECK ("projects"."accepted_steps" <@ array['data', 'groups', 'sales', 'evaluate', 'variables', 'models', 'results'])
);
--> statement-breakpoint
CREATE TABLE "run_metrics" (
	"run_id" uuid NOT NULL,
	"model_group" text NOT NULL,
	"model" text NOT NULL,
	"sales_set" text NOT NULL,
	"sales" integer NOT NULL,
	"median" double precision,
	"median_low" double precision,
	"median_high" double precision,
	"cod" double precision,
	"cod_low" double precision,
	"cod_high" double precision,
	"prd" double precision,
	"prd_low" double precision,
	"prd_high" double precision,
	"prb" double precision,
	"prb_low" double precision,
	"prb_high" double precision,
	CONSTRAINT "run_metrics_run_id_model_group_model_sales_set_pk" PRIMARY KEY("run_id","model_group","model","sales_set"),
	CONSTRAINT "run_metrics_sales_set" CHECK ("run_metrics"."sales_set" in ('holdout'))
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text,
	"started_by_id" uuid NOT NULL,
	"settings" jsonb NOT NULL,
	"sale_decisions" jsonb NOT NULL,
	"folder" text NOT NULL,
	"tool_versions" jsonb,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sale_decisions" (
	"project_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"choice" text NOT NULL,
	"note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_decisions_project_id_sale_id_pk" PRIMARY KEY("project_id","sale_id"),
	CONSTRAINT "sale_decisions_choice" CHECK ("sale_decisions"."choice" in ('keep', 'exclude'))
);
--> statement-breakpoint
CREATE TABLE "sales_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"settings" jsonb NOT NULL,
	"sale_decisions" jsonb NOT NULL,
	"inputs_hash" text NOT NULL,
	"folder" text NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"encrypted_tokens" text NOT NULL,
	"access_token_expires_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"name" text,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sign_in_at" timestamp with time zone,
	CONSTRAINT "users_issuer_subject" UNIQUE("issuer","subject"),
	CONSTRAINT "users_status" CHECK ("users"."status" in ('active', 'disabled'))
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_dataset_id_datasets_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."datasets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_sales_check_id_sales_checks_id_fk" FOREIGN KEY ("sales_check_id") REFERENCES "public"."sales_checks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_queued_by_id_users_id_fk" FOREIGN KEY ("queued_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_dataset_id_datasets_id_fk" FOREIGN KEY ("dataset_id") REFERENCES "public"."datasets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_duplicated_from_id_projects_id_fk" FOREIGN KEY ("duplicated_from_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_metrics" ADD CONSTRAINT "run_metrics_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_started_by_id_users_id_fk" FOREIGN KEY ("started_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_decisions" ADD CONSTRAINT "sale_decisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_checks" ADD CONSTRAINT "sales_checks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_project_id_created_at_index" ON "jobs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "jobs_dataset_id_index" ON "jobs" USING btree ("dataset_id");--> statement-breakpoint
CREATE INDEX "jobs_sales_check_id_index" ON "jobs" USING btree ("sales_check_id");--> statement-breakpoint
CREATE INDEX "jobs_run_id_index" ON "jobs" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "projects_owner_id_index" ON "projects" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "projects_dataset_id_index" ON "projects" USING btree ("dataset_id");--> statement-breakpoint
CREATE INDEX "runs_project_id_created_at_index" ON "runs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "sales_checks_project_id_created_at_index" ON "sales_checks" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "sessions_user_id_index" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_index" ON "sessions" USING btree ("expires_at");