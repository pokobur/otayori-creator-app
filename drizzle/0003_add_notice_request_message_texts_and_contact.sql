ALTER TABLE `issues` ADD COLUMN `notice_text` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `issues` ADD COLUMN `request_text` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `issues` ADD COLUMN `message_text` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD COLUMN `contact_text` text DEFAULT '' NOT NULL;
