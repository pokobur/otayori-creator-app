import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Facility-wide settings. Exactly one row (id = 1) is kept by the actions.
export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  facilityName: text("facility_name").notNull().default(""),
  contactText: text("contact_text").notNull().default(""),
  usePhotos: integer("use_photos").notNull().default(1),
  // AI provider settings. aiApiKey is stored server-side only; actions
  // never return the full key to the client (masked last-4 only).
  aiProvider: text("ai_provider").notNull().default(""),
  aiModel: text("ai_model").notNull().default(""),
  aiApiKey: text("ai_api_key").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One newsletter issue （号） per year-month.
export const issues = sqliteTable("issues", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  year: integer("year").notNull(),
  month: integer("month").notNull(),
  issueLabel: text("issue_label").notNull().default(""),
  publishDate: text("publish_date").notNull().default(""),
  heading: text("heading").notNull().default(""),
  mainText: text("main_text").notNull().default(""),
  noticeText: text("notice_text").notNull().default(""),
  requestText: text("request_text").notNull().default(""),
  messageText: text("message_text").notNull().default(""),
  templateId: integer("template_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Bullet memos accumulated during the month for one issue.
// assignedBlock is the user-saved classification override
// ("main" | "notice" | "request" | "message"); null means no override,
// so the rule-based auto classification is used as the default.
export const memos = sqliteTable("memos", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  issueId: integer("issue_id").notNull(),
  text: text("text").notNull(),
  itemDate: text("item_date").notNull().default(""),
  assignedBlock: text("assigned_block"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Uploaded photos for one issue; bytes live in blob storage under blobKey.
export const photos = sqliteTable("photos", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  issueId: integer("issue_id").notNull(),
  blobKey: text("blob_key").notNull(),
  caption: text("caption").notNull().default(""),
  itemDate: text("item_date").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Schedule entries （予定） belonging to one issue.
export const events = sqliteTable("events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  issueId: integer("issue_id").notNull(),
  date: text("date").notNull(),
  title: text("title").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Birthdays are facility-wide master data; an issue's preview shows the
// children whose birth month matches the issue month.
export const birthdays = sqliteTable("birthdays", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  month: integer("month").notNull(),
  day: integer("day").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// A template is a named, ordered list of blocks plus a theme color.
// blocks is a JSON array: [{ key, type, heading, width }] where type is one
// of "header" | "main" | "photos" | "events" | "birthdays" | "notice" |
// "request" | "message" | "footer", and width is "full" | "half" (missing
// width in older saved templates means "full").
export const templates = sqliteTable("templates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  headerTitle: text("header_title").notNull().default(""),
  theme: text("theme").notNull().default("green"),
  orientation: text("orientation").notNull().default("portrait"),
  pagePreset: text("page_preset").notNull().default("a4-portrait"),
  customWidthMm: integer("custom_width_mm").notNull().default(210),
  customHeightMm: integer("custom_height_mm").notNull().default(297),
  blocks: text("blocks").notNull().default("[]"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
