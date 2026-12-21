CREATE TABLE `role_applications` (
	`role_id` text PRIMARY KEY NOT NULL,
	`app_key` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `role_applications_app_idx` ON `role_applications` (`app_key`);