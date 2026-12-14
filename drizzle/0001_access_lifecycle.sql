CREATE TABLE `invites` (
	`group_id` text NOT NULL,
	`email` text NOT NULL,
	`is_owner` integer DEFAULT false NOT NULL,
	`expires_at` text,
	`invited_by` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	PRIMARY KEY(`group_id`, `email`),
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `invites_email_idx` ON `invites` (`email`);--> statement-breakpoint
ALTER TABLE `group_members` ADD `expires_at` text;--> statement-breakpoint
ALTER TABLE `user_roles` ADD `expires_at` text;