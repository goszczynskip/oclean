CREATE TABLE `measure_skipped_place` (
	`snapshot_id` integer NOT NULL,
	`path` text NOT NULL,
	`reason` text NOT NULL,
	PRIMARY KEY(`snapshot_id`, `path`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `measure_snapshot`(`id`) ON UPDATE no action ON DELETE cascade
);
