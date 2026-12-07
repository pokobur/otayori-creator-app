ALTER TABLE `settings` ADD COLUMN `ai_provider` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD COLUMN `ai_model` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `settings` ADD COLUMN `ai_api_key` text DEFAULT '' NOT NULL;
