CREATE TABLE `app_measure` (
	`path` text PRIMARY KEY NOT NULL,
	`bundle_id` text NOT NULL,
	`modified` integer NOT NULL,
	`bytes` integer NOT NULL,
	`icon` text,
	CONSTRAINT "app_measure_bytes" CHECK("app_measure"."bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE `archive` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`file` text NOT NULL,
	`repo` text NOT NULL,
	`sha256` text NOT NULL,
	`bytes` integer NOT NULL,
	`created_at` integer NOT NULL,
	`origin` text NOT NULL,
	`run_id` integer,
	`step_no` integer,
	`deleted_at` integer,
	FOREIGN KEY (`run_id`,`step_no`) REFERENCES `step`(`run_id`,`no`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "archive_origin" CHECK((origin = 'Step' AND run_id IS NOT NULL AND step_no IS NOT NULL) OR (origin = 'Import' AND run_id IS NULL AND step_no IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `archive_file_unique` ON `archive` (`file`);--> statement-breakpoint
CREATE UNIQUE INDEX `archive_present_repo` ON `archive` (`repo`) WHERE "archive"."deleted_at" IS NULL;--> statement-breakpoint
CREATE TABLE `config_revision` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`sha256` text NOT NULL,
	`body` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `hold` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`label` text,
	`path` text,
	`origin` text NOT NULL,
	`created_at` integer NOT NULL,
	`until` integer,
	`released_at` integer,
	CONSTRAINT "hold_kind" CHECK(kind IN ('Repo', 'App', 'Branch', 'Action')),
	CONSTRAINT "hold_origin" CHECK(origin IN ('Cli', 'Decision', 'Gui')),
	CONSTRAINT "hold_until" CHECK("hold"."until" IS NULL OR "hold"."until" > "hold"."created_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX `hold_unreleased_target` ON `hold` (`kind`,`target`) WHERE "hold"."released_at" IS NULL;--> statement-breakpoint
CREATE TABLE `machine` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`first_seen_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `measure_entry` (
	`snapshot_id` integer NOT NULL,
	`category` text NOT NULL,
	`project` text,
	`bytes` integer NOT NULL,
	`reclaimable_bytes` integer NOT NULL,
	`potential_bytes` integer DEFAULT 0 NOT NULL,
	`status` text NOT NULL,
	`note` text,
	FOREIGN KEY (`snapshot_id`) REFERENCES `measure_snapshot`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "measure_entry_category" CHECK(category IN ('Repos', 'Worktrees', 'Apps', 'Caches', 'Docker', 'Simulators', 'Artifacts', 'DevTools', 'Packages', 'Runtimes', 'Models', 'Archives', 'System', 'Cloud', 'AppleData', 'Unknown', 'Homebrew', 'DevToolData', 'Downloads')),
	CONSTRAINT "measure_entry_status" CHECK(status IN ('Complete', 'Partial', 'Unavailable')),
	CONSTRAINT "measure_entry_bytes" CHECK("measure_entry"."bytes" >= 0 AND "measure_entry"."reclaimable_bytes" >= 0 AND "measure_entry"."reclaimable_bytes" <= "measure_entry"."bytes"),
	CONSTRAINT "measure_entry_potential" CHECK("measure_entry"."potential_bytes" >= 0 AND "measure_entry"."reclaimable_bytes" + "measure_entry"."potential_bytes" <= "measure_entry"."bytes")
);
--> statement-breakpoint
CREATE INDEX `measure_entry_snapshot` ON `measure_entry` (`snapshot_id`);--> statement-breakpoint
CREATE TABLE `measure_item` (
	`snapshot_id` integer NOT NULL,
	`category` text NOT NULL,
	`key` text NOT NULL,
	`label` text NOT NULL,
	`path` text,
	`bytes` integer NOT NULL,
	`reclaimable_bytes` integer NOT NULL,
	`potential_bytes` integer NOT NULL,
	`project` text,
	`detail` text,
	`last_used` integer,
	PRIMARY KEY(`snapshot_id`, `category`, `key`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `measure_snapshot`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "measure_item_category" CHECK(category IN ('Repos', 'Worktrees', 'Apps', 'Caches', 'Docker', 'Simulators', 'Artifacts', 'DevTools', 'Packages', 'Runtimes', 'Models', 'Archives', 'System', 'Cloud', 'AppleData', 'Unknown', 'Homebrew', 'DevToolData', 'Downloads')),
	CONSTRAINT "measure_item_bytes" CHECK("measure_item"."bytes" >= 0 AND "measure_item"."reclaimable_bytes" >= 0 AND "measure_item"."potential_bytes" >= 0 AND "measure_item"."reclaimable_bytes" + "measure_item"."potential_bytes" <= "measure_item"."bytes")
);
--> statement-breakpoint
CREATE TABLE `measure_phase` (
	`snapshot_id` integer NOT NULL,
	`phase` text NOT NULL,
	`duration_ms` integer NOT NULL,
	`status` text NOT NULL,
	PRIMARY KEY(`snapshot_id`, `phase`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `measure_snapshot`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "measure_phase_phase" CHECK(phase IN ('volume', 'survey')),
	CONSTRAINT "measure_phase_status" CHECK(status IN ('Done', 'Failed', 'Skipped')),
	CONSTRAINT "measure_phase_duration" CHECK("measure_phase"."duration_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE `measure_project` (
	`snapshot_id` integer NOT NULL,
	`path` text NOT NULL,
	`worktrees` integer NOT NULL,
	`merged_prs` integer NOT NULL,
	`last_activity` integer,
	PRIMARY KEY(`snapshot_id`, `path`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `measure_snapshot`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "measure_project_counts" CHECK("measure_project"."worktrees" >= 0 AND "measure_project"."merged_prs" >= 0)
);
--> statement-breakpoint
CREATE TABLE `measure_snapshot` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` integer NOT NULL,
	`taken_at` integer NOT NULL,
	`volume_total` integer,
	`volume_available` integer,
	`volume_purgeable` integer,
	`machine_id` text NOT NULL,
	`config_revision_id` integer,
	FOREIGN KEY (`machine_id`) REFERENCES `machine`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`config_revision_id`) REFERENCES `config_revision`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `run` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`scope_kind` text DEFAULT 'All' NOT NULL,
	`scope` text,
	`session` text,
	`config_revision_id` integer,
	`machine_id` text,
	`snapshot_id` integer,
	`paused` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`config_revision_id`) REFERENCES `config_revision`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`machine_id`) REFERENCES `machine`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`snapshot_id`) REFERENCES `measure_snapshot`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "run_scope" CHECK((scope_kind = 'All' AND scope IS NULL) OR (scope_kind IN ('Project', 'Worktree') AND scope IS NOT NULL)),
	CONSTRAINT "run_paused" CHECK(paused IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `size_cache` (
	`path` text PRIMARY KEY NOT NULL,
	`fingerprint` text NOT NULL,
	`bytes` integer NOT NULL,
	`measured_at` integer NOT NULL,
	CONSTRAINT "size_cache_bytes" CHECK("size_cache"."bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE `step` (
	`run_id` integer NOT NULL,
	`no` integer NOT NULL,
	`kind` text NOT NULL,
	`subject` text NOT NULL,
	`spec` text NOT NULL,
	`state` text NOT NULL,
	`approved_at` integer,
	`discard_changes` integer DEFAULT 0 NOT NULL,
	`confirm_destructive` integer DEFAULT 0 NOT NULL,
	`decision` text,
	`started_at` integer,
	`finished_at` integer,
	`detail` text,
	`freed_bytes` integer,
	`freed_by` text,
	`blocker` text,
	PRIMARY KEY(`run_id`, `no`),
	FOREIGN KEY (`run_id`) REFERENCES `run`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "step_kind" CHECK(kind IN ('DriverChore', 'DriverAction')),
	CONSTRAINT "step_state_shape" CHECK((state = 'Pending' AND kind IN ('DriverChore') AND approved_at IS NULL AND started_at IS NULL AND finished_at IS NULL AND detail IS NULL AND freed_bytes IS NULL AND freed_by IS NULL AND blocker IS NULL) OR (state = 'Proposed' AND 1 AND approved_at IS NULL AND started_at IS NULL AND finished_at IS NULL AND detail IS NULL AND freed_bytes IS NULL AND freed_by IS NULL AND blocker IS NULL) OR (state = 'Approved' AND 1 AND approved_at IS NOT NULL AND started_at IS NULL AND finished_at IS NULL AND detail IS NULL AND freed_bytes IS NULL AND freed_by IS NULL AND blocker IS NULL) OR (state = 'Verifying' AND 1 AND (approved_at IS NOT NULL OR NOT (kind IN ('DriverAction'))) AND started_at IS NULL AND finished_at IS NULL AND detail IS NULL AND freed_bytes IS NULL AND freed_by IS NULL AND blocker IS NULL) OR (state = 'Executing' AND 1 AND (approved_at IS NOT NULL OR NOT (kind IN ('DriverAction'))) AND started_at IS NOT NULL AND finished_at IS NULL AND detail IS NULL AND freed_bytes IS NULL AND freed_by IS NULL AND blocker IS NULL) OR (state = 'Done' AND 1 AND (approved_at IS NOT NULL OR NOT (kind IN ('DriverAction'))) AND started_at IS NOT NULL AND finished_at IS NOT NULL AND 1 AND 1 AND 1 AND blocker IS NULL) OR (state = 'Failed' AND 1 AND (approved_at IS NOT NULL OR NOT (kind IN ('DriverAction'))) AND started_at IS NOT NULL AND finished_at IS NOT NULL AND detail IS NOT NULL AND freed_bytes IS NULL AND freed_by IS NULL AND blocker IS NULL) OR (state = 'Held' AND 1 AND approved_at IS NOT NULL AND started_at IS NULL AND finished_at IS NULL AND detail IS NOT NULL AND freed_bytes IS NULL AND freed_by IS NULL AND blocker IS NOT NULL) OR (state = 'Invalidated' AND 1 AND 1 AND started_at IS NULL AND finished_at IS NOT NULL AND detail IS NOT NULL AND freed_bytes IS NULL AND freed_by IS NULL AND blocker IS NULL) OR (state = 'Withdrawn' AND 1 AND 1 AND started_at IS NULL AND finished_at IS NOT NULL AND detail IN ('Kept', 'Aborted', 'Postponed') AND freed_bytes IS NULL AND freed_by IS NULL AND blocker IS NULL)),
	CONSTRAINT "step_discard" CHECK(discard_changes = 0 OR (discard_changes = 1 AND decision = 'Trash' AND (kind IN ('DriverAction') AND json_extract(spec, '$.kind') IS 'RemoveWorktree'))),
	CONSTRAINT "step_confirm" CHECK(confirm_destructive = 0 OR (confirm_destructive = 1 AND decision = 'Trash' AND kind IN ('DriverAction', 'DriverChore') AND json_extract(spec, '$.effect._tag') NOT IN ('ReportOnly') AND ((json_extract(spec, '$.risk') IN ('External') AND NOT (json_extract(spec, '$.facts.pr.state') IS 'Merged')) OR (NOT (json_extract(spec, '$.risk') IN ('External')) AND json_extract(spec, '$.regenerates') IN ('Lost'))))),
	CONSTRAINT "step_decision" CHECK((decision IS NULL) = (approved_at IS NULL) AND (decision IS NULL OR decision IN ('Trash', 'Keep30', 'Keep90', 'KeepForever', 'Later')) AND (decision IS NULL OR decision = 'Trash' OR state IN ('Approved', 'Invalidated', 'Withdrawn'))),
	CONSTRAINT "step_no" CHECK("step"."no" >= 1),
	CONSTRAINT "step_freed" CHECK((freed_bytes IS NULL OR freed_bytes >= 0) AND (freed_by IS NULL) = (freed_bytes IS NULL) AND (freed_by IS NULL OR freed_by IN ('Measured', 'Reported'))),
	CONSTRAINT "step_blocker" CHECK(blocker IS NULL OR json_valid(blocker))
);
--> statement-breakpoint
CREATE INDEX `step_subject` ON `step` (`subject`);--> statement-breakpoint
CREATE INDEX `step_state` ON `step` (`state`);--> statement-breakpoint
CREATE TABLE `measure_action` (
	`snapshot_id` integer NOT NULL,
	`driver` text NOT NULL,
	`key` text NOT NULL,
	`id` text NOT NULL,
	`kind` text NOT NULL,
	`mode` text NOT NULL,
	`alternative_of` text,
	`preselect` integer NOT NULL,
	`risk` text NOT NULL,
	`regenerates` text DEFAULT 'Unknown' NOT NULL,
	`frees` integer,
	`why` text NOT NULL,
	`details` text,
	`effect` text NOT NULL,
	`hint` text,
	`open` text,
	`node` text,
	`whole` integer DEFAULT false NOT NULL,
	`due` integer DEFAULT true NOT NULL,
	`facts` text,
	`act` text,
	PRIMARY KEY(`snapshot_id`, `driver`, `key`, `id`),
	FOREIGN KEY (`snapshot_id`,`driver`,`key`) REFERENCES `measure_owner`(`snapshot_id`,`driver`,`key`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`snapshot_id`,`driver`,`key`,`node`) REFERENCES `measure_node`(`snapshot_id`,`driver`,`key`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "measure_action_whole" CHECK("measure_action"."node" IS NOT NULL OR "measure_action"."whole" = 0),
	CONSTRAINT "measure_action_act" CHECK("measure_action"."act" IS NULL OR "measure_action"."effect" != 'ReportOnly'),
	CONSTRAINT "measure_action_frees" CHECK("measure_action"."frees" IS NULL OR "measure_action"."frees" >= 0)
);
--> statement-breakpoint
CREATE TABLE `measure_claim` (
	`snapshot_id` integer NOT NULL,
	`path` text NOT NULL,
	`driver` text NOT NULL,
	`key` text NOT NULL,
	`facet` text,
	`bytes` integer NOT NULL,
	`unreadable` integer NOT NULL,
	`node` text,
	PRIMARY KEY(`snapshot_id`, `path`),
	FOREIGN KEY (`snapshot_id`,`driver`,`key`) REFERENCES `measure_owner`(`snapshot_id`,`driver`,`key`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`snapshot_id`,`driver`,`key`,`node`) REFERENCES `measure_node`(`snapshot_id`,`driver`,`key`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "measure_claim_bytes" CHECK("measure_claim"."bytes" >= 0)
);
--> statement-breakpoint
CREATE INDEX `measure_claim_owner` ON `measure_claim` (`snapshot_id`,`driver`,`key`);--> statement-breakpoint
CREATE TABLE `measure_conflict` (
	`snapshot_id` integer NOT NULL,
	`path` text NOT NULL,
	`bytes` integer,
	`decided` text,
	`candidates` text NOT NULL,
	PRIMARY KEY(`snapshot_id`, `path`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `measure_snapshot`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `measure_node` (
	`snapshot_id` integer NOT NULL,
	`driver` text NOT NULL,
	`key` text NOT NULL,
	`id` text NOT NULL,
	`parent` text,
	`parent_path` text,
	`parent_present` integer,
	`label` text NOT NULL,
	`facts` text NOT NULL,
	PRIMARY KEY(`snapshot_id`, `driver`, `key`, `id`),
	FOREIGN KEY (`snapshot_id`,`driver`,`key`) REFERENCES `measure_owner`(`snapshot_id`,`driver`,`key`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`snapshot_id`,`driver`,`key`,`parent`) REFERENCES `measure_node`(`snapshot_id`,`driver`,`key`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "measure_node_parent" CHECK(("measure_node"."parent" IS NULL OR "measure_node"."parent_path" IS NULL) AND ("measure_node"."parent_path" IS NULL) = ("measure_node"."parent_present" IS NULL))
);
--> statement-breakpoint
CREATE TABLE `measure_owner` (
	`snapshot_id` integer NOT NULL,
	`driver` text NOT NULL,
	`key` text NOT NULL,
	`label` text NOT NULL,
	`category` text NOT NULL,
	`complete` integer NOT NULL,
	`reclaimable_bytes` integer NOT NULL,
	`potential_bytes` integer NOT NULL,
	`ignored` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`snapshot_id`, `driver`, `key`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `measure_snapshot`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "measure_owner_category" CHECK(category IN ('Repos', 'Worktrees', 'Apps', 'Caches', 'Docker', 'Simulators', 'Artifacts', 'DevTools', 'Packages', 'Runtimes', 'Models', 'Archives', 'System', 'Cloud', 'AppleData', 'Unknown', 'Homebrew', 'DevToolData', 'Downloads')),
	CONSTRAINT "measure_owner_bytes" CHECK("measure_owner"."reclaimable_bytes" >= 0 AND "measure_owner"."potential_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE `measure_skipped_driver` (
	`snapshot_id` integer NOT NULL,
	`driver` text NOT NULL,
	`reason` text NOT NULL,
	`label` text NOT NULL,
	`installed` integer NOT NULL,
	PRIMARY KEY(`snapshot_id`, `driver`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `measure_snapshot`(`id`) ON UPDATE no action ON DELETE cascade
);
