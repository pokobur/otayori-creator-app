ALTER TABLE `templates` ADD COLUMN `header_title` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `templates` ADD COLUMN `orientation` text DEFAULT 'portrait' NOT NULL;
--> statement-breakpoint
ALTER TABLE `templates` ADD COLUMN `page_preset` text DEFAULT 'a4-portrait' NOT NULL;
--> statement-breakpoint
ALTER TABLE `templates` ADD COLUMN `custom_width_mm` integer DEFAULT 210 NOT NULL;
--> statement-breakpoint
ALTER TABLE `templates` ADD COLUMN `custom_height_mm` integer DEFAULT 297 NOT NULL;
