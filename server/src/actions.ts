import { defineAction, z, type ActionsModule, type Ctx } from "./sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const blockSchema = z.object({
  key: z.string().min(1).max(64),
  type: z.enum([
    "header",
    "main",
    "photos",
    "events",
    "birthdays",
    "notice",
    "request",
    "message",
    "footer",
  ]),
  heading: z.string().max(80).default(""),
  // Optional free-form multi-line text for "footer" blocks; when omitted,
  // falls back to facility contactText in settings.
  footerText: z.string().max(1000).optional(),
  // "full" = one row on its own; "half" = sits side by side with the next
  // half block. Older saved templates have no width and read as "full".
  width: z.enum(["full", "half"]).default("full"),
});

export type Block = z.infer<typeof blockSchema>;

const DEFAULT_BLOCKS: Block[] = [
  { key: "b-header", type: "header", heading: "", width: "full" },
  { key: "b-main", type: "main", heading: "今月の様子", width: "full" },
  { key: "b-notice", type: "notice", heading: "お知らせ", width: "full" },
  { key: "b-photos", type: "photos", heading: "写真", width: "full" },
  { key: "b-events", type: "events", heading: "来月の予定", width: "half" },
  { key: "b-birthdays", type: "birthdays", heading: "お誕生日", width: "half" },
];

const THEMES = ["green", "blue", "orange", "pink"] as const;
const ORIENTATIONS = ["portrait", "landscape"] as const;
const PAGE_PRESETS = [
  "phone-portrait",
  "a4-portrait",
  "b5-portrait",
  "a4-landscape",
  "wide-landscape",
  "b5-landscape",
  "custom",
] as const;

const okResponse = z.object({ ok: z.literal(true) });

// --- Rule-based memo classification (NOT AI) -------------------------------
// Memos are sorted into blocks by keyword / phrasing patterns only.
// This is a rough guide ("目安"); the user can override each memo and the
// override is saved in memos.assigned_block.
export const MEMO_BLOCKS = ["main", "notice", "request", "message"] as const;
export type MemoBlock = (typeof MEMO_BLOCKS)[number];

const REQUEST_KEYWORDS = [
  "持ち物", "持たせ", "持ってき", "持って来", "持参", "水筒", "着替え", "上履き",
  "提出物", "ご用意", "ご準備", "用意して", "準備して", "名前を書", "記名",
  "ハンカチ", "タオル", "帽子", "エプロン", "持たせて", "お持ちください",
  "持ってきてください", "ご持参",
];
const NOTICE_KEYWORDS = [
  "休所", "休館", "お休み", "開所", "閉所", "時間変更", "申込", "申し込み",
  "締切", "締め切り", "期限", "中止", "延期", "変更になり", "実施します",
  "実施いたし", "日程", "引き落とし", "利用時間", "開所時間", "配布",
  "ご案内", "お知らせ", "来月から", "振替", "休園", "休校",
];
const MESSAGE_KEYWORDS = [
  "ありがとう", "感謝", "お礼", "お世話になりました", "寒い日が続",
  "暑い日が続", "体調に気をつけ", "元気に過ごし", "引き続きよろしく",
  "今年もよろしく", "来月もよろしく", "お世話になって",
];
const EPISODE_KEYWORDS = [
  "遊", "作った", "作り", "公園", "笑", "歌", "工作", "絵を", "お絵かき",
  "鬼ごっこ", "ボール", "集め", "見つけ", "挑戦", "練習", "発表", "飾",
];

function hits(text: string, keywords: string[]): string[] {
  return keywords.filter((k) => text.includes(k));
}

export function classifyMemo(text: string): {
  block: MemoBlock;
  matched: string[];
  reason: string;
} {
  const req = hits(text, REQUEST_KEYWORDS);
  const notice = hits(text, NOTICE_KEYWORDS);
  const msg = hits(text, MESSAGE_KEYWORDS);
  const episode = hits(text, EPISODE_KEYWORDS);

  // "お願い" alone is ambiguous: it appears in requests for items and in
  // general notices. Only count it toward request when an item/preparation
  // word is also present; the item words above already cover that case.
  const scores: { block: MemoBlock; matched: string[]; score: number }[] = [
    { block: "request", matched: req, score: req.length },
    { block: "notice", matched: notice, score: notice.length },
    { block: "message", matched: msg, score: msg.length },
  ];
  const best = [...scores].sort((a, b) => b.score - a.score)[0]!;
  if (best.score === 0) {
    return {
      block: "main",
      matched: episode,
      reason: episode.length
        ? "出来事・様子のキーワードから本文と判定"
        : "連絡・持ち物などのキーワードがないため本文（既定）と判定",
    };
  }
  // Weak message signal + a clear episode -> keep in the main text, as
  // specified: don't force a ひとこと out of a single greeting word.
  if (best.block === "message" && best.score === 1 && episode.length >= 1) {
    return {
      block: "main",
      matched: episode,
      reason: "ひとことの判定が弱く、様子の内容が強いため本文と判定",
    };
  }
  return {
    block: best.block,
    matched: best.matched,
    reason: `キーワード「${best.matched.join("」「")}」から判定`,
  };
}

function effectiveBlock(row: { text: string; assignedBlock: string | null }): {
  block: MemoBlock;
  autoBlock: MemoBlock;
  reason: string;
  isManual: boolean;
} {
  const auto = classifyMemo(row.text);
  const manual = MEMO_BLOCKS.includes(row.assignedBlock as MemoBlock)
    ? (row.assignedBlock as MemoBlock)
    : null;
  if (manual) {
    return { block: manual, autoBlock: auto.block, reason: "手動で変更済み", isManual: true };
  }
  return { block: auto.block, autoBlock: auto.block, reason: auto.reason, isManual: false };
}

const memoBlockEnum = z.enum(MEMO_BLOCKS);

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日付はYYYY-MM-DD形式で入力してください");

function formatLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function todayIsoDate(): string {
  return formatLocalIsoDate(new Date());
}

function resolveItemDate(row: { itemDate: string; createdAt: Date }): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(row.itemDate)
    ? row.itemDate
    : formatLocalIsoDate(row.createdAt);
}

function compareByItemDate(
  a: { id: number; itemDate: string; createdAt: Date },
  b: { id: number; itemDate: string; createdAt: Date },
): number {
  const da = resolveItemDate(a);
  const db = resolveItemDate(b);
  if (da !== db) return da < db ? -1 : 1;
  return a.id - b.id;
}

function formatMonthDayLabel(iso: string): string {
  const parts = iso.split("-");
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!m || !d) return iso;
  return `${m}月${d}日`;
}

function parseBlocks(raw: string): Block[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = z.array(blockSchema).safeParse(parsed);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

async function ensureSettings(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.settings);
  if (rows.length === 0) {
    await db.insert(schema.settings).values({ id: 1, facilityName: "", usePhotos: 1 });
    return { facilityName: "", contactText: "", usePhotos: true };
  }
  const row = rows[0]!;
  return {
    facilityName: row.facilityName,
    contactText: row.contactText,
    usePhotos: row.usePhotos === 1,
  };
}

// --- AI provider settings ---------------------------------------------------
// The API key lives only in the settings row on the server. Read actions
// return a mask (last 4 chars) and never the full key, and error messages
// from provider calls never include the key or the raw provider body.
export const AI_PROVIDERS = ["gemini", "openai"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const AI_DEFAULT_MODELS: Record<AiProvider, string> = {
  gemini: "gemini-2.0-flash",
  openai: "gpt-4o-mini",
};

type AiConfig = {
  provider: AiProvider;
  model: string;
  apiKey: string;
  hasKey: boolean;
  keyMasked: string;
};

async function loadAiConfig(ctx: Ctx): Promise<AiConfig> {
  await ensureSettings(ctx);
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.settings);
  const row = rows[0]!;
  const provider: AiProvider = (AI_PROVIDERS as readonly string[]).includes(
    row.aiProvider,
  )
    ? (row.aiProvider as AiProvider)
    : "gemini";
  const model = row.aiModel.trim() || AI_DEFAULT_MODELS[provider];
  const apiKey = row.aiApiKey;
  return {
    provider,
    model,
    apiKey,
    hasKey: apiKey.length > 0,
    keyMasked: apiKey.length > 0 ? `••••${apiKey.slice(-4)}` : "",
  };
}

const AI_TIMEOUT_MS = 60_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error(
        "AIへのリクエストがタイムアウトしました（60秒）。時間をおいてもう一度お試しください。",
      );
    }
    throw new Error(
      "AIサービスへ接続できませんでした。ネットワークの状態を確認してください。",
    );
  } finally {
    clearTimeout(timer);
  }
}

// Sends one prompt to the configured provider and returns its raw text
// reply. Throws Errors whose messages never contain the API key.
async function callAiProvider(
  cfg: AiConfig,
  prompt: string,
  jsonMode: boolean,
): Promise<string> {
  if (cfg.provider === "gemini") {
    const res = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": cfg.apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          ...(jsonMode
            ? { generationConfig: { responseMimeType: "application/json" } }
            : {}),
        }),
      },
    );
    if (!res.ok) {
      throw new Error(
        `Gemini APIがエラーを返しました（HTTP ${res.status}）。APIキーとモデル名を確認してください。`,
      );
    }
    const data: unknown = await res.json();
    const text = (
      data as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
      }
    )?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("");
    if (!text) throw new Error("Geminiから応答が返りませんでした。");
    return text;
  }
  const res = await fetchWithTimeout(
    "https://api.openai.com/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: "user", content: prompt }],
        ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
      }),
    },
  );
  if (!res.ok) {
    throw new Error(
      `OpenAI APIがエラーを返しました（HTTP ${res.status}）。APIキーとモデル名を確認してください。`,
    );
  }
  const data: unknown = await res.json();
  const text = (
    data as { choices?: { message?: { content?: string } }[] }
  )?.choices?.[0]?.message?.content;
  if (!text) throw new Error("OpenAIから応答が返りませんでした。");
  return text;
}

// Resolves which block types an issue's template has, mirroring the
// preview fallback: the issue's template, else the first template, else
// the default block set.
async function resolveTemplateBlocks(
  ctx: Ctx,
  issue: IssueRow,
): Promise<string[]> {
  const db = ctx.db<typeof schema>();
  let templateBlocks: string[] = DEFAULT_BLOCKS.map((b) => b.type);
  const allTemplates = await db
    .select()
    .from(schema.templates)
    .orderBy(asc(schema.templates.id));
  const tpl =
    allTemplates.find((t) => t.id === issue.templateId) ?? allTemplates[0];
  if (tpl) {
    const parsed = parseBlocks(tpl.blocks);
    if (parsed.length > 0) templateBlocks = parsed.map((b) => b.type);
  }
  return templateBlocks;
}

const draftUsedMemo = z.object({
  id: z.number(),
  text: z.string(),
  paragraph: z.number(),
  block: memoBlockEnum,
  draftBlock: memoBlockEnum,
  templateMissing: z.boolean(),
  reason: z.string(),
  isManual: z.boolean(),
});

const draftResponse = z.object({
  draft: z.string(),
  mainDraft: z.string(),
  noticeDraft: z.string(),
  requestDraft: z.string(),
  messageDraft: z.string(),
  usedMemos: z.array(draftUsedMemo),
  usedCaptions: z.array(
    z.object({
      id: z.number(),
      caption: z.string(),
      paragraph: z.number(),
      block: z.literal("photos"),
      draftBlock: memoBlockEnum,
    }),
  ),
  memoCount: z.number(),
  photoCount: z.number(),
  templateBlocks: z.array(z.string()),
  missingBlocks: z.array(memoBlockEnum),
  source: z.enum(["rule", "ai"]),
  aiProvider: z.string(),
  aiModel: z.string(),
});

async function ensureDefaultTemplate(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.templates)
    .orderBy(desc(schema.templates.id))
    .limit(1);
  if (rows.length > 0) return rows[0]!.id;
  const inserted = await db
    .insert(schema.templates)
    .values({
      name: "標準テンプレート",
      headerTitle: "",
      theme: "green",
      orientation: "portrait",
      pagePreset: "a4-portrait",
      customWidthMm: 210,
      customHeightMm: 297,
      blocks: JSON.stringify(DEFAULT_BLOCKS),
    })
    .returning({ id: schema.templates.id });
  return inserted[0]!.id;
}

const issueShape = z.object({
  id: z.number(),
  year: z.number(),
  month: z.number(),
  issueLabel: z.string(),
  publishDate: z.string(),
  heading: z.string(),
  mainText: z.string(),
  noticeText: z.string(),
  requestText: z.string(),
  messageText: z.string(),
  templateId: z.number().nullable(),
  createdAt: z.string(),
});

type IssueRow = typeof schema.issues.$inferSelect;

function toIssue(row: IssueRow): z.infer<typeof issueShape> {
  return {
    id: row.id,
    year: row.year,
    month: row.month,
    issueLabel: row.issueLabel,
    publishDate: row.publishDate,
    heading: row.heading,
    mainText: row.mainText,
    noticeText: row.noticeText,
    requestText: row.requestText,
    messageText: row.messageText,
    templateId: row.templateId,
    createdAt: row.createdAt.toISOString(),
  };
}

export const Actions = {
  getSettings: defineAction({
    description: "Returns the facility settings: facility name, footer contact text, and whether photos are enabled.",
    request: z.object({}),
    response: z.object({
      facilityName: z.string(),
      contactText: z.string(),
      usePhotos: z.boolean(),
    }),
    async handler(ctx) {
      return ensureSettings(ctx);
    },
  }),

  updateSettings: defineAction({
    description: "Updates the facility name, the footer contact text, and the photos on/off setting.",
    request: z.object({
      facilityName: z.string().trim().max(60),
      contactText: z.string().trim().max(300).optional(),
      usePhotos: z.boolean(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      await ensureSettings(ctx);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.settings)
        .set({
          facilityName: args.facilityName,
          ...(args.contactText !== undefined
            ? { contactText: args.contactText }
            : {}),
          usePhotos: args.usePhotos ? 1 : 0,
          updatedAt: new Date(),
        })
        .where(eq(schema.settings.id, 1));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listIssues: defineAction({
    description: "Lists all newsletter issues, newest month first.",
    request: z.object({}),
    response: z.object({ issues: z.array(issueShape) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.issues)
        .orderBy(desc(schema.issues.year), desc(schema.issues.month));
      return { issues: rows.map(toIssue) };
    },
  }),

  createIssue: defineAction({
    description: "Creates a new issue for the given year and month and returns it.",
    request: z.object({
      year: z.number().int().min(2020).max(2100),
      month: z.number().int().min(1).max(12),
    }),
    response: z.object({ issue: issueShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.issues);
      const dup = existing.find((r) => r.year === args.year && r.month === args.month);
      if (dup) throw new Error("その年月の号はすでにあります");
      const templateId = await ensureDefaultTemplate(ctx);
      const inserted = await db
        .insert(schema.issues)
        .values({ year: args.year, month: args.month, templateId })
        .returning();
      ctx.invalidateQueries();
      return { issue: toIssue(inserted[0]!) };
    },
  }),

  updateIssue: defineAction({
    description: "Updates an issue's label, publish date, heading, main text, notice/request/message texts, or template.",
    request: z.object({
      id: z.number().int().positive(),
      issueLabel: z.string().trim().max(40).optional(),
      publishDate: z.string().trim().max(40).optional(),
      heading: z.string().max(80).optional(),
      mainText: z.string().max(20000).optional(),
      noticeText: z.string().max(5000).optional(),
      requestText: z.string().max(5000).optional(),
      messageText: z.string().max(2000).optional(),
      templateId: z.number().int().positive().nullable().optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const patch: Partial<IssueRow> = { updatedAt: new Date() };
      if (args.issueLabel !== undefined) patch.issueLabel = args.issueLabel;
      if (args.publishDate !== undefined) patch.publishDate = args.publishDate;
      if (args.heading !== undefined) patch.heading = args.heading;
      if (args.mainText !== undefined) patch.mainText = args.mainText;
      if (args.noticeText !== undefined) patch.noticeText = args.noticeText;
      if (args.requestText !== undefined) patch.requestText = args.requestText;
      if (args.messageText !== undefined) patch.messageText = args.messageText;
      if (args.templateId !== undefined) patch.templateId = args.templateId;
      await db.update(schema.issues).set(patch).where(eq(schema.issues.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteIssue: defineAction({
    description: "Deletes an issue together with its memos, photos, and events.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const photoRows = await db
        .select()
        .from(schema.photos)
        .where(eq(schema.photos.issueId, args.id));
      for (const p of photoRows) {
        await ctx.blobs.delete(p.blobKey).catch(() => undefined);
      }
      await db.delete(schema.photos).where(eq(schema.photos.issueId, args.id));
      await db.delete(schema.memos).where(eq(schema.memos.issueId, args.id));
      await db.delete(schema.events).where(eq(schema.events.issueId, args.id));
      await db.delete(schema.issues).where(eq(schema.issues.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listMemos: defineAction({
    description:
      "Lists the memos accumulated for one issue, ordered chronologically by itemDate (then id), each with its saved block assignment (null = auto) and the rule-based auto classification.",
    request: z.object({ issueId: z.number().int().positive() }),
    response: z.object({
      memos: z.array(
        z.object({
          id: z.number(),
          text: z.string(),
          itemDate: z.string(),
          createdAt: z.string(),
          assignedBlock: memoBlockEnum.nullable(),
          autoBlock: memoBlockEnum,
          effectiveBlock: memoBlockEnum,
          classifyReason: z.string(),
          isManual: z.boolean(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.memos)
        .where(eq(schema.memos.issueId, args.issueId))
        .orderBy(asc(schema.memos.id));
      const sorted = [...rows].sort(compareByItemDate);
      return {
        memos: sorted.map((r) => {
          const eff = effectiveBlock(r);
          return {
            id: r.id,
            text: r.text,
            itemDate: resolveItemDate(r),
            createdAt: r.createdAt.toISOString(),
            assignedBlock: (MEMO_BLOCKS.includes(r.assignedBlock as MemoBlock)
              ? r.assignedBlock
              : null) as MemoBlock | null,
            autoBlock: eff.autoBlock,
            effectiveBlock: eff.block,
            classifyReason: eff.reason,
            isManual: eff.isManual,
          };
        }),
      };
    },
  }),

  setMemoBlock: defineAction({
    description:
      "Saves the user's block assignment for one memo (main/notice/request/message), or clears it back to the rule-based auto classification when block is null.",
    request: z.object({
      id: z.number().int().positive(),
      block: memoBlockEnum.nullable(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.memos)
        .set({ assignedBlock: args.block })
        .where(eq(schema.memos.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  addMemo: defineAction({
    description: "Adds one bullet memo to an issue.",
    request: z.object({
      issueId: z.number().int().positive(),
      text: z.string().trim().min(1).max(500),
      itemDate: isoDateSchema.optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.memos)
        .values({
          issueId: args.issueId,
          text: args.text,
          itemDate: args.itemDate ?? todayIsoDate(),
        })
        .returning({ id: schema.memos.id });
      ctx.invalidateQueries();
      return { id: inserted[0]!.id };
    },
  }),

  updateMemo: defineAction({
    description: "Edits the text and/or date of one memo.",
    request: z.object({
      id: z.number().int().positive(),
      text: z.string().trim().min(1).max(500),
      itemDate: isoDateSchema.optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.memos.$inferSelect> = {
        text: args.text,
      };
      if (args.itemDate !== undefined) patch.itemDate = args.itemDate;
      await db
        .update(schema.memos)
        .set(patch)
        .where(eq(schema.memos.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteMemo: defineAction({
    description: "Deletes one memo.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.memos).where(eq(schema.memos.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listPhotos: defineAction({
    description: "Lists the photos of one issue ordered chronologically by itemDate (then id) with display URLs and captions.",
    request: z.object({ issueId: z.number().int().positive() }),
    response: z.object({
      photos: z.array(
        z.object({
          id: z.number(),
          url: z.string(),
          caption: z.string(),
          itemDate: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.photos)
        .where(eq(schema.photos.issueId, args.issueId))
        .orderBy(asc(schema.photos.id));
      const sorted = [...rows].sort(compareByItemDate);
      const photos = await Promise.all(
        sorted.map(async (r) => ({
          id: r.id,
          url: await ctx.blobs.getUrl(r.blobKey),
          caption: r.caption,
          itemDate: resolveItemDate(r),
          createdAt: r.createdAt.toISOString(),
        })),
      );
      return { photos };
    },
  }),

  addPhoto: defineAction({
    description: "Stores one uploaded photo (base64) for an issue with an optional caption and date.",
    request: z.object({
      issueId: z.number().int().positive(),
      dataBase64: z.string().min(1).max(14_000_000),
      mimeType: z.string().min(1).max(100),
      caption: z.string().trim().max(200).default(""),
      itemDate: isoDateSchema.optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      if (!args.mimeType.startsWith("image/")) {
        throw new Error("画像ファイルを選んでください");
      }
      const bytes = Buffer.from(args.dataBase64, "base64");
      const key = `photos/${args.issueId}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mimeType });
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.photos)
        .values({
          issueId: args.issueId,
          blobKey: key,
          caption: args.caption,
          itemDate: args.itemDate ?? todayIsoDate(),
        })
        .returning({ id: schema.photos.id });
      ctx.invalidateQueries();
      return { id: inserted[0]!.id };
    },
  }),

  updatePhotoCaption: defineAction({
    description: "Edits the one-line caption of one photo.",
    request: z.object({
      id: z.number().int().positive(),
      caption: z.string().trim().max(200),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.photos)
        .set({ caption: args.caption })
        .where(eq(schema.photos.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  updatePhotoDate: defineAction({
    description: "Edits the material date (YYYY-MM-DD) of one photo.",
    request: z.object({
      id: z.number().int().positive(),
      itemDate: isoDateSchema,
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.photos)
        .set({ itemDate: args.itemDate })
        .where(eq(schema.photos.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  suggestPhotoCaption: defineAction({
    description:
      "Generates a one-line caption suggestion for a photo without modifying the saved caption. Uses rule-based assembly from same-issue memos and the photo date, or AI when mode is 'ai' and a key is configured.",
    request: z.object({
      photoId: z.number().int().positive(),
      mode: z.enum(["rule", "ai"]).default("rule"),
    }),
    response: z.object({
      suggestion: z.string(),
      reason: z.string(),
      source: z.enum(["rule", "ai"]),
      aiProvider: z.string(),
      aiModel: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const photoRows = await db
        .select()
        .from(schema.photos)
        .where(eq(schema.photos.id, args.photoId));
      const photo = photoRows[0];
      if (!photo) throw new Error("写真が見つかりません");
      const issueRows = await db
        .select()
        .from(schema.issues)
        .where(eq(schema.issues.id, photo.issueId));
      const issue = issueRows[0];
      if (!issue) throw new Error("号が見つかりません");
      const settingsRow = await ensureSettings(ctx);
      const rawMemos = await db
        .select()
        .from(schema.memos)
        .where(eq(schema.memos.issueId, photo.issueId))
        .orderBy(asc(schema.memos.id));
      const sortedMemos = [...rawMemos].sort(compareByItemDate);
      const photoDate = resolveItemDate(photo);
      const photoDateLabel = formatMonthDayLabel(photoDate);

      if (args.mode === "ai") {
        const cfg = await loadAiConfig(ctx);
        if (!cfg.hasKey) {
          throw new Error(
            "APIキーが設定されていません。設定画面の「AI設定」でキーを保存してください。",
          );
        }
        const memoLines = sortedMemos.map(
          (m) => `- ${resolveItemDate(m)}: ${m.text}`,
        );
        const prompt = [
          "あなたは学童保育・保育施設の月刊おたより担当です。写真に添える短い一言キャプション案を1つ作ってください。",
          `対象: ${issue.year}年${issue.month}月号${settingsRow.facilityName.trim() ? `（施設名: ${settingsRow.facilityName.trim()}）` : ""}`,
          `写真の日付: ${photoDate}（${photoDateLabel}）`,
          "",
          "【同じ号の素材メモ（日付順）】",
          ...(memoLines.length > 0 ? memoLines : ["（なし）"]),
          "",
          "【条件】",
          "- キャプション案は20〜35文字程度の自然な日本語1フレーズにすること（句点なしでもよい）。",
          "- 写真の日付と近いメモがあればそれを参考にすること。メモに無い事実は創作しないこと。",
          "- reasonには「どの日付・メモを参考にしたか」を1文で短く書くこと。",
          '- JSONのみを返すこと: {"caption":"キャプション案","reason":"根拠"}',
        ].join("\n");
        const raw = await callAiProvider(cfg, prompt, true);
        const parsedSchema = z.object({
          caption: z.string().trim().min(1),
          reason: z.string().trim().default("AIが日付とメモから提案しました"),
        });
        let parsed: z.infer<typeof parsedSchema>;
        try {
          const cleaned = raw
            .trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/, "");
          parsed = parsedSchema.parse(JSON.parse(cleaned) as unknown);
        } catch {
          throw new Error(
            "AIの応答を読み取れませんでした。もう一度試すか、ルールベースの案を使ってください。",
          );
        }
        return {
          suggestion: parsed.caption.slice(0, 200),
          reason: parsed.reason,
          source: "ai" as const,
          aiProvider: cfg.provider,
          aiModel: cfg.model,
        };
      }

      const withMeta = sortedMemos.map((m) => ({
        row: m,
        date: resolveItemDate(m),
        block: effectiveBlock(m).block,
      }));
      const photoMs = new Date(`${photoDate}T00:00:00`).getTime();
      const dayDiff = (iso: string) =>
        Math.abs(
          Math.round((new Date(`${iso}T00:00:00`).getTime() - photoMs) / 86_400_000),
        );

      const sameDay = withMeta.filter((m) => m.date === photoDate);
      const nearDay = withMeta.filter((m) => dayDiff(m.date) <= 3);
      const pickPreferred = (list: typeof withMeta) =>
        list.find((m) => m.block === "main") ?? list[0] ?? null;

      let chosen = pickPreferred(sameDay);
      let matchKind: "same" | "near" | "issue" | "none" = "same";
      if (!chosen) {
        const sortedNear = [...nearDay].sort(
          (a, b) => dayDiff(a.date) - dayDiff(b.date),
        );
        chosen = pickPreferred(sortedNear);
        matchKind = chosen ? "near" : "issue";
      }
      if (!chosen) {
        chosen = pickPreferred(withMeta);
        matchKind = chosen ? "issue" : "none";
      }

      if (!chosen) {
        return {
          suggestion: `${photoDateLabel}の活動のようす`,
          reason: `同じ号にメモが無いため、写真の日付（${photoDateLabel}）から組み立てました`,
          source: "rule" as const,
          aiProvider: "",
          aiModel: "",
        };
      }

      const cleanedMemo = chosen.row.text
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[。！？]+$/, "");
      const maxBodyLen = 28;
      const body =
        cleanedMemo.length > maxBodyLen
          ? `${cleanedMemo.slice(0, maxBodyLen)}…`
          : cleanedMemo;
      const suggestion = `${photoDateLabel}・${body}`;
      const chosenDateLabel = formatMonthDayLabel(chosen.date);
      const reason =
        matchKind === "same"
          ? `同じ日付（${chosenDateLabel}）のメモ「${cleanedMemo.slice(0, 24)}」から組み立てました`
          : matchKind === "near"
            ? `近い日付（${chosenDateLabel}）のメモ「${cleanedMemo.slice(0, 24)}」から組み立てました`
            : `同じ号のメモ（${chosenDateLabel}）「${cleanedMemo.slice(0, 24)}」から組み立てました`;

      return {
        suggestion,
        reason,
        source: "rule" as const,
        aiProvider: "",
        aiModel: "",
      };
    },
  }),

  deletePhoto: defineAction({
    description: "Deletes one photo and its stored image data.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.photos)
        .where(eq(schema.photos.id, args.id));
      const row = rows[0];
      if (row) await ctx.blobs.delete(row.blobKey).catch(() => undefined);
      await db.delete(schema.photos).where(eq(schema.photos.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listEvents: defineAction({
    description: "Lists the schedule entries of one issue, sorted by date.",
    request: z.object({ issueId: z.number().int().positive() }),
    response: z.object({
      events: z.array(
        z.object({ id: z.number(), date: z.string(), title: z.string() }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.events)
        .where(eq(schema.events.issueId, args.issueId))
        .orderBy(asc(schema.events.date), asc(schema.events.id));
      return {
        events: rows.map((r) => ({ id: r.id, date: r.date, title: r.title })),
      };
    },
  }),

  addEvent: defineAction({
    description: "Adds one schedule entry (date plus description) to an issue.",
    request: z.object({
      issueId: z.number().int().positive(),
      date: z.string().trim().min(1).max(20),
      title: z.string().trim().min(1).max(120),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.events)
        .values({ issueId: args.issueId, date: args.date, title: args.title })
        .returning({ id: schema.events.id });
      ctx.invalidateQueries();
      return { id: inserted[0]!.id };
    },
  }),

  updateEvent: defineAction({
    description: "Edits one schedule entry's date or description.",
    request: z.object({
      id: z.number().int().positive(),
      date: z.string().trim().min(1).max(20),
      title: z.string().trim().min(1).max(120),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.events)
        .set({ date: args.date, title: args.title })
        .where(eq(schema.events.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteEvent: defineAction({
    description: "Deletes one schedule entry.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.events).where(eq(schema.events.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listBirthdays: defineAction({
    description: "Lists all registered birthdays (facility-wide), sorted by month and day.",
    request: z.object({}),
    response: z.object({
      birthdays: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          month: z.number(),
          day: z.number(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.birthdays)
        .orderBy(asc(schema.birthdays.month), asc(schema.birthdays.day));
      return {
        birthdays: rows.map((r) => ({
          id: r.id,
          name: r.name,
          month: r.month,
          day: r.day,
        })),
      };
    },
  }),

  addBirthday: defineAction({
    description: "Registers one child's birthday (name plus month and day).",
    request: z.object({
      name: z.string().trim().min(1).max(40),
      month: z.number().int().min(1).max(12),
      day: z.number().int().min(1).max(31),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.birthdays)
        .values({ name: args.name, month: args.month, day: args.day })
        .returning({ id: schema.birthdays.id });
      ctx.invalidateQueries();
      return { id: inserted[0]!.id };
    },
  }),

  updateBirthday: defineAction({
    description: "Edits one registered birthday.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(40),
      month: z.number().int().min(1).max(12),
      day: z.number().int().min(1).max(31),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.birthdays)
        .set({ name: args.name, month: args.month, day: args.day })
        .where(eq(schema.birthdays.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteBirthday: defineAction({
    description: "Deletes one registered birthday.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.birthdays).where(eq(schema.birthdays.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listTemplates: defineAction({
    description: "Lists all saved templates with their header title, page orientation/size, blocks, and theme colors.",
    request: z.object({}),
    response: z.object({
      templates: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          headerTitle: z.string(),
          theme: z.string(),
          orientation: z.enum(ORIENTATIONS),
          pagePreset: z.enum(PAGE_PRESETS),
          customWidthMm: z.number(),
          customHeightMm: z.number(),
          blocks: z.array(blockSchema),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.templates)
        .orderBy(asc(schema.templates.id));
      return {
        templates: rows.map((r) => ({
          id: r.id,
          name: r.name,
          headerTitle: r.headerTitle,
          theme: r.theme,
          orientation: (ORIENTATIONS as readonly string[]).includes(r.orientation)
            ? (r.orientation as (typeof ORIENTATIONS)[number])
            : "portrait",
          pagePreset: (PAGE_PRESETS as readonly string[]).includes(r.pagePreset)
            ? (r.pagePreset as (typeof PAGE_PRESETS)[number])
            : "a4-portrait",
          customWidthMm: r.customWidthMm || 210,
          customHeightMm: r.customHeightMm || 297,
          blocks: parseBlocks(r.blocks),
        })),
      };
    },
  }),

  createTemplate: defineAction({
    description: "Creates a new template from a name, header title, theme color, page orientation/size, and ordered blocks.",
    request: z.object({
      name: z.string().trim().min(1).max(60),
      headerTitle: z.string().max(80).default(""),
      theme: z.enum(THEMES),
      orientation: z.enum(ORIENTATIONS).default("portrait"),
      pagePreset: z.enum(PAGE_PRESETS).default("a4-portrait"),
      customWidthMm: z.number().int().min(80).max(420).default(210),
      customHeightMm: z.number().int().min(80).max(420).default(297),
      blocks: z.array(blockSchema).max(20),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.templates)
        .values({
          name: args.name,
          headerTitle: args.headerTitle,
          theme: args.theme,
          orientation: args.orientation,
          pagePreset: args.pagePreset,
          customWidthMm: args.customWidthMm,
          customHeightMm: args.customHeightMm,
          blocks: JSON.stringify(args.blocks),
        })
        .returning({ id: schema.templates.id });
      ctx.invalidateQueries();
      return { id: inserted[0]!.id };
    },
  }),

  updateTemplate: defineAction({
    description: "Updates a template's name, header title, theme color, page orientation/size, or block layout.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(60).optional(),
      headerTitle: z.string().max(80).optional(),
      theme: z.enum(THEMES).optional(),
      orientation: z.enum(ORIENTATIONS).optional(),
      pagePreset: z.enum(PAGE_PRESETS).optional(),
      customWidthMm: z.number().int().min(80).max(420).optional(),
      customHeightMm: z.number().int().min(80).max(420).optional(),
      blocks: z.array(blockSchema).max(20).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.templates.$inferSelect> = {
        updatedAt: new Date(),
      };
      if (args.name !== undefined) patch.name = args.name;
      if (args.headerTitle !== undefined) patch.headerTitle = args.headerTitle;
      if (args.theme !== undefined) patch.theme = args.theme;
      if (args.orientation !== undefined) patch.orientation = args.orientation;
      if (args.pagePreset !== undefined) patch.pagePreset = args.pagePreset;
      if (args.customWidthMm !== undefined) patch.customWidthMm = args.customWidthMm;
      if (args.customHeightMm !== undefined) patch.customHeightMm = args.customHeightMm;
      if (args.blocks !== undefined) patch.blocks = JSON.stringify(args.blocks);
      await db
        .update(schema.templates)
        .set(patch)
        .where(eq(schema.templates.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteTemplate: defineAction({
    description: "Deletes a template. Issues that used it fall back to no template.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.issues)
        .set({ templateId: null })
        .where(eq(schema.issues.templateId, args.id));
      await db.delete(schema.templates).where(eq(schema.templates.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  buildDraft: defineAction({
    description:
      "Classifies an issue's memos by rule-based keyword patterns (not AI) into main/notice/request/message blocks, respecting saved user assignments, and assembles a draft per block. Blocks missing from the issue's template are not output as that block's draft; their memos are folded into the main draft and flagged. Never overwrites saved texts.",
    request: z.object({ issueId: z.number().int().positive() }),
    response: draftResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const issueRows = await db
        .select()
        .from(schema.issues)
        .where(eq(schema.issues.id, args.issueId));
      const issue = issueRows[0];
      if (!issue) throw new Error("号が見つかりません");
      const settingsRow = await ensureSettings(ctx);
      const rawMemoRows = await db
        .select()
        .from(schema.memos)
        .where(eq(schema.memos.issueId, args.issueId))
        .orderBy(asc(schema.memos.id));
      const rawPhotoRows = settingsRow.usePhotos
        ? await db
            .select()
            .from(schema.photos)
            .where(eq(schema.photos.issueId, args.issueId))
            .orderBy(asc(schema.photos.id))
        : [];
      const memoRows = [...rawMemoRows].sort(compareByItemDate);
      const photoRows = [...rawPhotoRows].sort(compareByItemDate);
      if (memoRows.length === 0 && photoRows.length === 0) {
        throw new Error(
          "素材が0件のため生成できません。先に「素材」タブでメモや写真を追加してください。",
        );
      }
      const memoOrder = new Map(memoRows.map((r, idx) => [r.id, idx]));

      // Which block types does this issue's template actually have?
      const templateBlocks = await resolveTemplateBlocks(ctx, issue);
      const hasBlock = (b: MemoBlock) => templateBlocks.includes(b);

      const sentence = (t: string) => {
        const s = t.trim();
        return /[。！？]$/.test(s) ? s : `${s}。`;
      };

      type Classified = {
        id: number;
        text: string;
        block: MemoBlock;
        draftBlock: MemoBlock;
        templateMissing: boolean;
        reason: string;
        isManual: boolean;
      };
      const classified: Classified[] = memoRows.map((r) => {
        const eff = effectiveBlock(r);
        const missing = !hasBlock(eff.block);
        // Fold into main when the target block is not in the template
        // (and main itself exists); never silently drop a memo.
        const draftBlock: MemoBlock =
          missing && eff.block !== "main" && hasBlock("main") ? "main" : eff.block;
        return {
          id: r.id,
          text: r.text,
          block: eff.block,
          draftBlock,
          templateMissing: missing,
          reason: eff.reason,
          isManual: eff.isManual,
        };
      });

      const missingBlocks = Array.from(
        new Set(classified.filter((c) => c.templateMissing).map((c) => c.block)),
      ) as MemoBlock[];

      // Build paragraphs per draft block, tracking paragraph numbers
      // per block (each block's draft is numbered from 1).
      const drafts: Record<MemoBlock, string> = {
        main: "",
        notice: "",
        request: "",
        message: "",
      };
      const usedList: {
        id: number;
        text: string;
        paragraph: number;
        block: MemoBlock;
        draftBlock: MemoBlock;
        templateMissing: boolean;
        reason: string;
        isManual: boolean;
      }[] = [];
      const usedCaptions: {
        id: number;
        caption: string;
        paragraph: number;
        block: "photos";
        draftBlock: MemoBlock;
      }[] = [];

      const byDraftBlock = (b: MemoBlock) =>
        classified.filter((c) => c.draftBlock === b);

      // --- main: intro + memo groups + caption paragraph + closing ---
      {
        const paragraphs: string[] = [];
        const facility = settingsRow.facilityName.trim();
        const intro = facility
          ? `${issue.month}月の${facility}の様子をお届けします。`
          : `${issue.month}月のおたよりです。今月の子どもたちの様子をお届けします。`;
        paragraphs.push(intro);
        const group = byDraftBlock("main");
        for (let i = 0; i < group.length; i += 3) {
          const chunk = group.slice(i, i + 3);
          const paragraphNo = paragraphs.length + 1;
          paragraphs.push(chunk.map((m) => sentence(m.text)).join(""));
          for (const m of chunk) {
            usedList.push({ ...m, paragraph: paragraphNo });
          }
        }
        const captioned = photoRows.filter((p) => p.caption.trim().length > 0);
        if (captioned.length > 0 && hasBlock("main")) {
          const paragraphNo = paragraphs.length + 1;
          const lines = captioned.map((p) => `「${p.caption.trim()}」`);
          paragraphs.push(
            `写真では、${lines.join("、")}の様子が写っています。子どもたちのにぎやかな声が聞こえてきそうな、今月らしい一場面です。`,
          );
          for (const p of captioned) {
            usedCaptions.push({
              id: p.id,
              caption: p.caption,
              paragraph: paragraphNo,
              block: "photos" as const,
              draftBlock: "main" as MemoBlock,
            });
          }
        }
        if (group.length > 0 || captioned.length > 0 || photoRows.length > 0) {
          paragraphs.push(
            `来月も、子どもたち一人ひとりの様子を大切にお伝えしていきます。引き続きよろしくお願いいたします。`,
          );
          drafts.main = paragraphs.join("\n\n");
        }
      }

      // --- other blocks: plain grouped sentences, no intro/closing ---
      for (const b of ["notice", "request", "message"] as MemoBlock[]) {
        const group = byDraftBlock(b);
        if (group.length === 0) continue;
        if (!hasBlock(b)) continue; // folded into main above; not output here
        const paragraphs: string[] = [];
        for (let i = 0; i < group.length; i += 2) {
          const chunk = group.slice(i, i + 2);
          const paragraphNo = paragraphs.length + 1;
          paragraphs.push(chunk.map((m) => sentence(m.text)).join(""));
          for (const m of chunk) usedList.push({ ...m, paragraph: paragraphNo });
        }
        drafts[b] = paragraphs.join("\n\n");
      }
      // Memos whose draftBlock had no template block and could not be
      // folded (main also missing) still need a trace entry.
      for (const c of classified) {
        if (!usedList.some((u) => u.id === c.id)) {
          usedList.push({ ...c, paragraph: 0 });
        }
      }
      usedList.sort((a, b) => (memoOrder.get(a.id) ?? 0) - (memoOrder.get(b.id) ?? 0));

      return {
        draft: drafts.main,
        mainDraft: drafts.main,
        noticeDraft: drafts.notice,
        requestDraft: drafts.request,
        messageDraft: drafts.message,
        usedMemos: usedList,
        usedCaptions,
        memoCount: memoRows.length,
        photoCount: photoRows.length,
        templateBlocks,
        missingBlocks,
        source: "rule" as const,
        aiProvider: "",
        aiModel: "",
      };
    },
  }),

  getAiSettings: defineAction({
    description:
      "Returns the AI provider settings: provider, model name, whether a key is saved, and the key masked to its last 4 characters. Never returns the full key.",
    request: z.object({}),
    response: z.object({
      provider: z.enum(AI_PROVIDERS),
      model: z.string(),
      hasKey: z.boolean(),
      keyMasked: z.string(),
      defaultModels: z.object({
        gemini: z.string(),
        openai: z.string(),
      }),
    }),
    async handler(ctx) {
      const cfg = await loadAiConfig(ctx);
      return {
        provider: cfg.provider,
        model: cfg.model,
        hasKey: cfg.hasKey,
        keyMasked: cfg.keyMasked,
        defaultModels: AI_DEFAULT_MODELS,
      };
    },
  }),

  updateAiSettings: defineAction({
    description:
      "Saves the AI provider and model name, and replaces the stored API key only when a new apiKey is provided (omit it to keep the current key).",
    request: z.object({
      provider: z.enum(AI_PROVIDERS),
      model: z.string().trim().min(1).max(100),
      apiKey: z.string().trim().max(500).optional(),
    }),
    response: z.object({
      ok: z.literal(true),
      hasKey: z.boolean(),
      keyMasked: z.string(),
    }),
    async handler(ctx, args) {
      await ensureSettings(ctx);
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.settings.$inferSelect> = {
        aiProvider: args.provider,
        aiModel: args.model,
        updatedAt: new Date(),
      };
      if (args.apiKey) patch.aiApiKey = args.apiKey;
      await db
        .update(schema.settings)
        .set(patch)
        .where(eq(schema.settings.id, 1));
      ctx.invalidateQueries();
      const cfg = await loadAiConfig(ctx);
      return { ok: true as const, hasKey: cfg.hasKey, keyMasked: cfg.keyMasked };
    },
  }),

  deleteAiKey: defineAction({
    description: "Deletes the stored AI API key (provider and model name are kept).",
    request: z.object({}),
    response: okResponse,
    async handler(ctx): Promise<z.infer<typeof okResponse>> {
      await ensureSettings(ctx);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.settings)
        .set({ aiApiKey: "", updatedAt: new Date() })
        .where(eq(schema.settings.id, 1));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  testAiConnection: defineAction({
    description:
      "Tests the saved AI API key with one minimal request to the selected provider and reports success or a sanitized failure reason (never includes the key).",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
    }),
    async handler(ctx) {
      const cfg = await loadAiConfig(ctx);
      if (!cfg.hasKey) {
        return {
          ok: false,
          message: "APIキーが保存されていません。先にキーを入力して保存してください。",
        };
      }
      try {
        await callAiProvider(
          cfg,
          "接続テストです。「OK」とだけ返してください。",
          false,
        );
        return {
          ok: true,
          message: `接続できました（${cfg.provider === "gemini" ? "Gemini" : "OpenAI"}／${cfg.model}）。`,
        };
      } catch (e) {
        return {
          ok: false,
          message:
            e instanceof Error
              ? e.message
              : "接続テストに失敗しました。時間をおいてもう一度お試しください。",
        };
      }
    },
  }),

  buildAiDraft: defineAction({
    description:
      "Sends only the issue's memos and photo captions to the configured AI provider and receives (a) a per-memo block classification and (b) polished per-block draft paragraphs with the memo/caption ids each paragraph is based on. Manually assigned blocks are never overridden. Returns the same shape as buildDraft with source 'ai'. Errors carry a user-safe reason so the client can offer the rule-based fallback.",
    request: z.object({ issueId: z.number().int().positive() }),
    response: draftResponse,
    async handler(ctx, args) {
      const cfg = await loadAiConfig(ctx);
      if (!cfg.hasKey) {
        throw new Error(
          "APIキーが設定されていません。設定画面の「AI設定」でキーを保存すると、AIでたたき台を作れます。",
        );
      }
      const db = ctx.db<typeof schema>();
      const issueRows = await db
        .select()
        .from(schema.issues)
        .where(eq(schema.issues.id, args.issueId));
      const issue = issueRows[0];
      if (!issue) throw new Error("号が見つかりません");
      const settingsRow = await ensureSettings(ctx);
      const rawMemoRows = await db
        .select()
        .from(schema.memos)
        .where(eq(schema.memos.issueId, args.issueId))
        .orderBy(asc(schema.memos.id));
      const rawPhotoRows = settingsRow.usePhotos
        ? await db
            .select()
            .from(schema.photos)
            .where(eq(schema.photos.issueId, args.issueId))
            .orderBy(asc(schema.photos.id))
        : [];
      const memoRows = [...rawMemoRows].sort(compareByItemDate);
      const photoRows = [...rawPhotoRows].sort(compareByItemDate);
      if (memoRows.length === 0 && photoRows.length === 0) {
        throw new Error(
          "素材が0件のため生成できません。先に「素材」タブでメモや写真を追加してください。",
        );
      }
      const memoOrder = new Map(memoRows.map((r, idx) => [r.id, idx]));
      const captioned = photoRows.filter((p) => p.caption.trim().length > 0);
      if (memoRows.length === 0 && captioned.length === 0) {
        throw new Error(
          "文章にできる素材（メモ・写真キャプション）がありません。メモまたは写真キャプションを追加してからAIでたたき台を作ってください。",
        );
      }
      const templateBlocks = await resolveTemplateBlocks(ctx, issue);
      const hasBlock = (b: MemoBlock) => templateBlocks.includes(b);
      const available = MEMO_BLOCKS.filter((b) => hasBlock(b));
      const availableList =
        available.length > 0 ? available : [...MEMO_BLOCKS];

      const blockJa: Record<MemoBlock, string> = {
        main: "本文（子どもたちの様子）",
        notice: "お知らせ（休所・日程・申込・変更などの連絡）",
        request: "お願い・持ち物（持ち物・提出物・準備のお願い）",
        message: "ひとこと（季節のあいさつ・感謝・体調への気づかい）",
      };
      const memoLines = memoRows.map((r) => {
        const eff = effectiveBlock(r);
        const fixed = eff.isManual
          ? `（振り分けは「${eff.block}」で固定。変更しないこと）`
          : "";
        return `- id=${r.id}（${resolveItemDate(r)}）: ${r.text}${fixed}`;
      });
      const captionLines = captioned.map(
        (p) => `- id=${p.id}（${resolveItemDate(p)}）: ${p.caption.trim()}`,
      );
      const prompt = [
        "あなたは学童保育・保育施設の月刊おたより編集者です。施設のスタッフが書き溜めた素材メモをもとに、おたよりの下書きを作ります。",
        "",
        `対象: ${issue.year}年${issue.month}月号${settingsRow.facilityName.trim() ? `（施設名: ${settingsRow.facilityName.trim()}）` : ""}`,
        "",
        "【素材メモ（日付順）】",
        ...(memoLines.length > 0 ? memoLines : ["（なし）"]),
        "",
        "【写真キャプション（日付順）】（写真そのものではなく、写真に付けた一言です）",
        ...(captionLines.length > 0 ? captionLines : ["（なし）"]),
        "",
        "【作業1: 振り分け】各メモを次のブロックのいずれか1つに振り分けてください。",
        ...availableList.map((b) => `- ${b}: ${blockJa[b]}`),
        "「固定」と書かれたメモは、その振り分けをそのまま assignments に入れてください。",
        "",
        "【作業2: 下書き】ブロックごとに、保護者が読みやすい自然な日本語の下書きを段落の配列で書いてください。",
        "- メモやキャプションは日付順（時系列）の流れを尊重して構成すること。",
        "- メモの内容を言い換え・整文してよいが、メモに無い事実（日時・人数・行事名など）を創作しないこと。",
        "- 各段落には、その段落のもとになったメモの id を memoIds に、写真キャプションを使った場合はその id を captionIds に入れること。",
        "- キャプションは本文（main）の段落で紹介してよい。キャプション自体は書き換えない前提で、文章の中では紹介として触れること。",
        "- 本文（main）がある場合は、冒頭のあいさつ段落と締めの段落を入れてもよい（その場合 memoIds は空配列でよい）。",
        "- 素材の無いブロックは空配列にすること。",
        "",
        "【出力形式】次のJSONだけを返してください。説明文やコードフェンスは付けないこと。",
        '{"assignments":[{"memoId":1,"block":"main"}],"blocks":{"main":[{"text":"段落の文章","memoIds":[1],"captionIds":[]}],"notice":[],"request":[],"message":[]}}',
      ].join("\n");

      const raw = await callAiProvider(cfg, prompt, true);
      const aiShape = z.object({
        assignments: z
          .array(
            z.object({ memoId: z.number(), block: memoBlockEnum }),
          )
          .default([]),
        blocks: z
          .object({
            main: z
              .array(
                z.object({
                  text: z.string(),
                  memoIds: z.array(z.number()).default([]),
                  captionIds: z.array(z.number()).default([]),
                }),
              )
              .default([]),
            notice: z
              .array(
                z.object({
                  text: z.string(),
                  memoIds: z.array(z.number()).default([]),
                  captionIds: z.array(z.number()).default([]),
                }),
              )
              .default([]),
            request: z
              .array(
                z.object({
                  text: z.string(),
                  memoIds: z.array(z.number()).default([]),
                  captionIds: z.array(z.number()).default([]),
                }),
              )
              .default([]),
            message: z
              .array(
                z.object({
                  text: z.string(),
                  memoIds: z.array(z.number()).default([]),
                  captionIds: z.array(z.number()).default([]),
                }),
              )
              .default([]),
          })
          .default({ main: [], notice: [], request: [], message: [] }),
      });
      let ai: z.infer<typeof aiShape>;
      try {
        const cleaned = raw
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/, "");
        ai = aiShape.parse(JSON.parse(cleaned) as unknown);
      } catch {
        throw new Error(
          "AIの応答を読み取れませんでした。もう一度試すか、ルールベースのたたき台を使ってください。",
        );
      }

      // Classification: AI result, but manual assignments always win.
      const aiAssign = new Map(ai.assignments.map((a) => [a.memoId, a.block]));
      type Classified = {
        id: number;
        text: string;
        block: MemoBlock;
        draftBlock: MemoBlock;
        templateMissing: boolean;
        reason: string;
        isManual: boolean;
      };
      const classified: Classified[] = memoRows.map((r) => {
        const eff = effectiveBlock(r);
        const block: MemoBlock = eff.isManual
          ? eff.block
          : (aiAssign.get(r.id) ?? eff.autoBlock);
        const missing = !hasBlock(block);
        const draftBlock: MemoBlock =
          missing && block !== "main" && hasBlock("main") ? "main" : block;
        return {
          id: r.id,
          text: r.text,
          block,
          draftBlock,
          templateMissing: missing,
          reason: eff.isManual
            ? "手動で変更済み（AIでは変更しません）"
            : aiAssign.has(r.id)
              ? "AIが内容から判定"
              : eff.reason,
          isManual: eff.isManual,
        };
      });
      const missingBlocks = Array.from(
        new Set(classified.filter((c) => c.templateMissing).map((c) => c.block)),
      ) as MemoBlock[];

      // Paragraphs per output block. Paragraphs written for a block that
      // is missing from the template are folded into main, mirroring the
      // rule-based draft, so no memo's content is silently dropped.
      type Para = { text: string; memoIds: number[]; captionIds: number[] };
      const outParas: Record<MemoBlock, Para[]> = {
        main: [],
        notice: [],
        request: [],
        message: [],
      };
      for (const b of MEMO_BLOCKS) {
        const paras = ai.blocks[b].filter((p) => p.text.trim().length > 0);
        if (paras.length === 0) continue;
        if (hasBlock(b) || b === "main") outParas[b].push(...paras);
        else if (hasBlock("main")) outParas.main.push(...paras);
      }
      const memoPara = new Map<number, { block: MemoBlock; paragraph: number }>();
      const captionPara = new Map<number, number>();
      (Object.keys(outParas) as MemoBlock[]).forEach((b) => {
        outParas[b].forEach((p, i) => {
          for (const id of p.memoIds) {
            if (!memoPara.has(id)) memoPara.set(id, { block: b, paragraph: i + 1 });
          }
          if (b === "main") {
            for (const id of p.captionIds) {
              if (!captionPara.has(id)) captionPara.set(id, i + 1);
            }
          }
        });
      });

      const drafts: Record<MemoBlock, string> = {
        main: outParas.main.map((p) => p.text.trim()).join("\n\n"),
        notice: outParas.notice.map((p) => p.text.trim()).join("\n\n"),
        request: outParas.request.map((p) => p.text.trim()).join("\n\n"),
        message: outParas.message.map((p) => p.text.trim()).join("\n\n"),
      };
      const usedList = classified.map((c) => {
        const found = memoPara.get(c.id);
        return { ...c, paragraph: found ? found.paragraph : 0 };
      });
      usedList.sort((a, b) => (memoOrder.get(a.id) ?? 0) - (memoOrder.get(b.id) ?? 0));
      const usedCaptions = captioned
        .filter((p) => captionPara.has(p.id))
        .map((p) => ({
          id: p.id,
          caption: p.caption,
          paragraph: captionPara.get(p.id) ?? 0,
          block: "photos" as const,
          draftBlock: "main" as MemoBlock,
        }));

      return {
        draft: drafts.main,
        mainDraft: drafts.main,
        noticeDraft: drafts.notice,
        requestDraft: drafts.request,
        messageDraft: drafts.message,
        usedMemos: usedList,
        usedCaptions,
        memoCount: memoRows.length,
        photoCount: photoRows.length,
        templateBlocks,
        missingBlocks,
        source: "ai" as const,
        aiProvider: cfg.provider,
        aiModel: cfg.model,
      };
    },
  }),

  exportBackup: defineAction({
    description:
      "Exports a full backup JSON of settings (excluding aiApiKey), templates, birthdays, issues, memos, events, and photos (base64).",
    request: z.object({}),
    response: z.object({
      version: z.literal(1),
      app: z.string(),
      exportedAt: z.string(),
      data: z.object({
        settings: z.object({
          facilityName: z.string(),
          contactText: z.string(),
          usePhotos: z.boolean(),
          aiProvider: z.string(),
          aiModel: z.string(),
        }),
        templates: z.array(
          z.object({
            id: z.number(),
            name: z.string(),
            headerTitle: z.string(),
            theme: z.enum(THEMES),
            orientation: z.enum(ORIENTATIONS),
            pagePreset: z.enum(PAGE_PRESETS),
            customWidthMm: z.number(),
            customHeightMm: z.number(),
            blocks: z.array(blockSchema),
          }),
        ),
        birthdays: z.array(
          z.object({
            id: z.number(),
            name: z.string(),
            month: z.number(),
            day: z.number(),
          }),
        ),
        issues: z.array(issueShape),
        memos: z.array(
          z.object({
            id: z.number(),
            issueId: z.number(),
            text: z.string(),
            itemDate: z.string(),
            assignedBlock: memoBlockEnum.nullable(),
          }),
        ),
        events: z.array(
          z.object({
            id: z.number(),
            issueId: z.number(),
            date: z.string(),
            title: z.string(),
          }),
        ),
        photos: z.array(
          z.object({
            id: z.number(),
            issueId: z.number(),
            caption: z.string(),
            itemDate: z.string(),
            mimeType: z.string(),
            dataBase64: z.string(),
          }),
        ),
      }),
    }),
    async handler(ctx) {
      await ensureSettings(ctx);
      const db = ctx.db<typeof schema>();
      const settingsRow = (await db.select().from(schema.settings))[0]!;
      const templateRows = await db
        .select()
        .from(schema.templates)
        .orderBy(asc(schema.templates.id));
      const birthdayRows = await db
        .select()
        .from(schema.birthdays)
        .orderBy(asc(schema.birthdays.id));
      const issueRows = await db
        .select()
        .from(schema.issues)
        .orderBy(asc(schema.issues.id));
      const memoRows = await db
        .select()
        .from(schema.memos)
        .orderBy(asc(schema.memos.id));
      const eventRows = await db
        .select()
        .from(schema.events)
        .orderBy(asc(schema.events.id));
      const photoRows = await db
        .select()
        .from(schema.photos)
        .orderBy(asc(schema.photos.id));

      const photos = await Promise.all(
        photoRows.map(async (p) => {
          const blob = await ctx.blobs.get(p.blobKey);
          return {
            id: p.id,
            issueId: p.issueId,
            caption: p.caption,
            itemDate: resolveItemDate(p),
            mimeType: blob?.contentType ?? "image/png",
            dataBase64: blob ? blob.data.toString("base64") : "",
          };
        }),
      );

      return {
        version: 1 as const,
        app: "otayori-creater",
        exportedAt: new Date().toISOString(),
        data: {
          settings: {
            facilityName: settingsRow.facilityName,
            contactText: settingsRow.contactText,
            usePhotos: settingsRow.usePhotos === 1,
            aiProvider: settingsRow.aiProvider,
            aiModel: settingsRow.aiModel,
          },
          templates: templateRows.map((t) => ({
            id: t.id,
            name: t.name,
            headerTitle: t.headerTitle,
            theme: (THEMES as readonly string[]).includes(t.theme)
              ? (t.theme as (typeof THEMES)[number])
              : "green",
            orientation: (ORIENTATIONS as readonly string[]).includes(t.orientation)
              ? (t.orientation as (typeof ORIENTATIONS)[number])
              : "portrait",
            pagePreset: (PAGE_PRESETS as readonly string[]).includes(t.pagePreset)
              ? (t.pagePreset as (typeof PAGE_PRESETS)[number])
              : "a4-portrait",
            customWidthMm: t.customWidthMm || 210,
            customHeightMm: t.customHeightMm || 297,
            blocks: parseBlocks(t.blocks),
          })),
          birthdays: birthdayRows.map((b) => ({
            id: b.id,
            name: b.name,
            month: b.month,
            day: b.day,
          })),
          issues: issueRows.map(toIssue),
          memos: memoRows.map((m) => ({
            id: m.id,
            issueId: m.issueId,
            text: m.text,
            itemDate: resolveItemDate(m),
            assignedBlock: (MEMO_BLOCKS.includes(m.assignedBlock as MemoBlock)
              ? m.assignedBlock
              : null) as MemoBlock | null,
          })),
          events: eventRows.map((e) => ({
            id: e.id,
            issueId: e.issueId,
            date: e.date,
            title: e.title,
          })),
          photos,
        },
      };
    },
  }),

  importBackup: defineAction({
    description:
      "Restores app data from a backup JSON, overwriting existing data while preserving any locally saved aiApiKey.",
    request: z.object({
      backup: z.object({
        version: z.literal(1),
        app: z.string().optional(),
        exportedAt: z.string().optional(),
        data: z.object({
          settings: z.object({
            facilityName: z.string().max(60),
            contactText: z.string().max(300),
            usePhotos: z.boolean(),
            aiProvider: z.string().max(40).default(""),
            aiModel: z.string().max(100).default(""),
          }),
          templates: z.array(
            z.object({
              id: z.number().int().positive(),
              name: z.string().max(60),
              headerTitle: z.string().max(80).default(""),
              theme: z.enum(THEMES).default("green"),
              orientation: z.enum(ORIENTATIONS).default("portrait"),
              pagePreset: z.enum(PAGE_PRESETS).default("a4-portrait"),
              customWidthMm: z.number().int().min(80).max(420).default(210),
              customHeightMm: z.number().int().min(80).max(420).default(297),
              blocks: z.array(blockSchema).max(20),
            }),
          ),
          birthdays: z.array(
            z.object({
              id: z.number().int().positive(),
              name: z.string().max(40),
              month: z.number().int().min(1).max(12),
              day: z.number().int().min(1).max(31),
            }),
          ),
          issues: z.array(
            z.object({
              id: z.number().int().positive(),
              year: z.number().int().min(2020).max(2100),
              month: z.number().int().min(1).max(12),
              issueLabel: z.string().max(40).default(""),
              publishDate: z.string().max(40).default(""),
              heading: z.string().max(80).default(""),
              mainText: z.string().max(20000).default(""),
              noticeText: z.string().max(5000).default(""),
              requestText: z.string().max(5000).default(""),
              messageText: z.string().max(2000).default(""),
              templateId: z.number().int().positive().nullable().default(null),
            }),
          ),
          memos: z.array(
            z.object({
              id: z.number().int().positive(),
              issueId: z.number().int().positive(),
              text: z.string().max(500),
              itemDate: z.string().max(20).default(""),
              assignedBlock: memoBlockEnum.nullable().default(null),
            }),
          ),
          events: z.array(
            z.object({
              id: z.number().int().positive(),
              issueId: z.number().int().positive(),
              date: z.string().max(20),
              title: z.string().max(120),
            }),
          ),
          photos: z.array(
            z.object({
              id: z.number().int().positive(),
              issueId: z.number().int().positive(),
              caption: z.string().max(200).default(""),
              itemDate: z.string().max(20).default(""),
              mimeType: z.string().max(100).default("image/png"),
              dataBase64: z.string().max(14_000_000).default(""),
            }),
          ),
        }),
      }),
    }),
    response: z.object({
      ok: z.literal(true),
      counts: z.object({
        issues: z.number(),
        templates: z.number(),
        memos: z.number(),
        photos: z.number(),
        events: z.number(),
        birthdays: z.number(),
      }),
    }),
    async handler(ctx, args) {
      await ensureSettings(ctx);
      const db = ctx.db<typeof schema>();
      const existingSettings = (await db.select().from(schema.settings))[0];
      const preservedApiKey = existingSettings?.aiApiKey ?? "";

      const existingPhotos = await db.select().from(schema.photos);
      for (const p of existingPhotos) {
        await ctx.blobs.delete(p.blobKey).catch(() => undefined);
      }

      await db.delete(schema.photos);
      await db.delete(schema.memos);
      await db.delete(schema.events);
      await db.delete(schema.issues);
      await db.delete(schema.birthdays);
      await db.delete(schema.templates);

      const d = args.backup.data;
      await db
        .update(schema.settings)
        .set({
          facilityName: d.settings.facilityName,
          contactText: d.settings.contactText,
          usePhotos: d.settings.usePhotos ? 1 : 0,
          aiProvider: d.settings.aiProvider,
          aiModel: d.settings.aiModel,
          aiApiKey: preservedApiKey,
          updatedAt: new Date(),
        })
        .where(eq(schema.settings.id, 1));

      if (d.templates.length > 0) {
        await db.insert(schema.templates).values(
          d.templates.map((t) => ({
            id: t.id,
            name: t.name,
            headerTitle: t.headerTitle,
            theme: t.theme,
            orientation: t.orientation,
            pagePreset: t.pagePreset,
            customWidthMm: t.customWidthMm,
            customHeightMm: t.customHeightMm,
            blocks: JSON.stringify(t.blocks),
          })),
        );
      }

      if (d.birthdays.length > 0) {
        await db.insert(schema.birthdays).values(
          d.birthdays.map((b) => ({
            id: b.id,
            name: b.name,
            month: b.month,
            day: b.day,
          })),
        );
      }

      if (d.issues.length > 0) {
        await db.insert(schema.issues).values(
          d.issues.map((i) => ({
            id: i.id,
            year: i.year,
            month: i.month,
            issueLabel: i.issueLabel,
            publishDate: i.publishDate,
            heading: i.heading,
            mainText: i.mainText,
            noticeText: i.noticeText,
            requestText: i.requestText,
            messageText: i.messageText,
            templateId: i.templateId,
          })),
        );
      }

      if (d.memos.length > 0) {
        await db.insert(schema.memos).values(
          d.memos.map((m) => ({
            id: m.id,
            issueId: m.issueId,
            text: m.text,
            itemDate: m.itemDate,
            assignedBlock: m.assignedBlock,
          })),
        );
      }

      if (d.events.length > 0) {
        await db.insert(schema.events).values(
          d.events.map((e) => ({
            id: e.id,
            issueId: e.issueId,
            date: e.date,
            title: e.title,
          })),
        );
      }

      let restoredPhotos = 0;
      for (const p of d.photos) {
        if (!p.dataBase64) continue;
        const bytes = Buffer.from(p.dataBase64, "base64");
        const key = `photos/${p.issueId}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        await ctx.blobs.put(key, bytes, { contentType: p.mimeType || "image/png" });
        await db.insert(schema.photos).values({
          id: p.id,
          issueId: p.issueId,
          blobKey: key,
          caption: p.caption,
          itemDate: p.itemDate,
        });
        restoredPhotos += 1;
      }

      ctx.invalidateQueries();
      return {
        ok: true as const,
        counts: {
          issues: d.issues.length,
          templates: d.templates.length,
          memos: d.memos.length,
          photos: restoredPhotos,
          events: d.events.length,
          birthdays: d.birthdays.length,
        },
      };
    },
  }),
} satisfies ActionsModule;
