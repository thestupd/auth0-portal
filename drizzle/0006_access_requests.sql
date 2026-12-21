CREATE TABLE `access_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`subject_id` text NOT NULL,
	`subject_label` text NOT NULL,
	`subject_app` text,
	`role_id` text NOT NULL,
	`role_name` text NOT NULL,
	`app_key` text NOT NULL,
	`reason` text NOT NULL,
	`expires_at` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`requester_id` text NOT NULL,
	`requester_email` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`note` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `access_requests_app_idx` ON `access_requests` (`app_key`,`status`);--> statement-breakpoint
CREATE INDEX `access_requests_requester_idx` ON `access_requests` (`requester_id`);--> statement-breakpoint
ALTER TABLE `role_applications` ADD `requestable` integer DEFAULT false NOT NULL;