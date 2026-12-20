CREATE TABLE `application_owners` (
	`app_key` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`added_at` text DEFAULT (current_timestamp) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `application_owners_user_idx` ON `application_owners` (`user_id`);