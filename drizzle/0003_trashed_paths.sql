CREATE TABLE `trashed_path` (
	`run_id` integer NOT NULL,
	`step_no` integer NOT NULL,
	`path` text NOT NULL,
	`trashed` text NOT NULL,
	`emptied_at` integer,
	PRIMARY KEY(`run_id`, `step_no`, `trashed`),
	FOREIGN KEY (`run_id`,`step_no`) REFERENCES `step`(`run_id`,`no`) ON UPDATE no action ON DELETE no action
);
