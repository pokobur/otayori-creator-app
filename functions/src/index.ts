import crypto from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { defineSecret } from "firebase-functions/params";
import { logger, setGlobalOptions } from "firebase-functions/v2";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { z } from "zod";
import { requireActiveBilling } from "./billing.js";

initializeApp();
setGlobalOptions({ region: "asia-northeast1" });

const db = getFirestore();
const AI_KEY_ENCRYPTION_SECRET = defineSecret("AI_KEY_ENCRYPTION_SECRET");

const AI_PROVIDERS = ["gemini", "openai"] as const;
type AiProvider = (typeof AI_PROVIDERS)[number];

const AI_DEFAULT_MODELS: Record<AiProvider, string> = {
  gemini: "gemini-3.8-flash",
  openai: "gpt-4o-mini",
};

const MEMO_BLOCKS = ["main", "notice", "request", "message"] as const;
type MemoBlock = (typeof MEMO_BLOCKS)[number];
const memoBlockEnum = z.enum(MEMO_BLOCKS);

const DEFAULT_BLOCK_TYPES = [
  "header",
  "main",
  "notice",
  "photos",
  "events",
  "birthdays",
];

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

function classifyMemo(text: string): {
  block: MemoBlock;
  matched: string[];
  reason: string;
} {
  const req = hits(text, REQUEST_KEYWORDS);
  const notice = hits(text, NOTICE_KEYWORDS);
  const msg = hits(text, MESSAGE_KEYWORDS);
  const episode = hits(text, EPISODE_KEYWORDS);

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
    return {
      block: manual,
      autoBlock: auto.block,
      reason: "手動で変更済み",
      isManual: true,
    };
  }
  return {
    block: auto.block,
    autoBlock: auto.block,
    reason: auto.reason,
    isManual: false,
  };
}

function formatLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function resolveItemDate(row: { itemDate?: string; createdAt?: number }): string {
  if (row.itemDate && /^\d{4}-\d{2}-\d{2}$/.test(row.itemDate)) {
    return row.itemDate;
  }
  return formatLocalIsoDate(new Date(row.createdAt ?? Date.now()));
}

function compareByItemDate(
  a: { id: number; itemDate?: string; createdAt?: number },
  b: { id: number; itemDate?: string; createdAt?: number },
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

function deriveKey(masterSecret: string): Buffer {
  return crypto.createHash("sha256").update(masterSecret, "utf8").digest();
}

function encryptApiKey(plain: string, masterSecret: string): string {
  const key = deriveKey(masterSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plain, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

function decryptApiKey(payload: string, masterSecret: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new HttpsError(
      "failed-precondition",
      "保存されたAPIキーを読み取れませんでした。再保存してください。",
    );
  }
  const iv = Buffer.from(parts[1]!, "base64");
  const tag = Buffer.from(parts[2]!, "base64");
  const ct = Buffer.from(parts[3]!, "base64");
  const key = deriveKey(masterSecret);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(ct), decipher.final()]);
  return dec.toString("utf8");
}

function requireUid(auth?: { uid?: string }): string {
  if (!auth?.uid) {
    throw new HttpsError("unauthenticated", "ログインが必要です。");
  }
  return auth.uid;
}

type AiConfig = {
  provider: AiProvider;
  model: string;
  apiKey: string;
  hasKey: boolean;
  keyMasked: string;
};

async function loadAiConfig(uid: string): Promise<AiConfig> {
  const [settingsSnap, secretSnap] = await Promise.all([
    db.doc(`users/${uid}/settings/main`).get(),
    db.doc(`private_ai_secrets/${uid}`).get(),
  ]);
  const sData = settingsSnap.data() as
    | { aiProvider?: string; aiModel?: string }
    | undefined;
  const secData = secretSnap.data() as
    | { encryptedApiKey?: string; keyLast4?: string; aiProvider?: string; aiModel?: string }
    | undefined;

  const rawProvider = sData?.aiProvider || secData?.aiProvider || "";
  const provider: AiProvider = (AI_PROVIDERS as readonly string[]).includes(
    rawProvider,
  )
    ? (rawProvider as AiProvider)
    : "gemini";
  const model =
    (sData?.aiModel ?? secData?.aiModel ?? "").trim() ||
    AI_DEFAULT_MODELS[provider];

  const enc = secData?.encryptedApiKey ?? "";
  let apiKey = "";
  if (enc) {
    const master = AI_KEY_ENCRYPTION_SECRET.value();
    if (!master) {
      throw new HttpsError(
        "failed-precondition",
        "サーバーの暗号化鍵設定が見つかりません。",
      );
    }
    apiKey = decryptApiKey(enc, master);
  }
  const hasKey = apiKey.length > 0;
  const keyMasked = hasKey
    ? `••••${secData?.keyLast4 || apiKey.slice(-4)}`
    : "";

  return { provider, model, apiKey, hasKey, keyMasked };
}

const TEST_AI_TIMEOUT_MS = 25_000;
const AI_TIMEOUT_MS = 60_000;

type AiCallResult =
  | { ok: true; text: string }
  | { ok: false; status: number | null; apiMessage: string; message: string };

function extractProviderError(
  rawBody: string,
  apiKey: string,
): { safeBody: string; apiMessage: string } {
  const safeBody = apiKey ? rawBody.split(apiKey).join("[REDACTED]") : rawBody;
  let apiMessage = "";
  try {
    const parsed = JSON.parse(safeBody) as { error?: { message?: unknown } };
    if (typeof parsed?.error?.message === "string") {
      apiMessage = parsed.error.message.trim();
    }
  } catch {
    // Non-JSON error body
  }
  if (!apiMessage && safeBody.trim()) {
    apiMessage = safeBody.trim().replace(/\s+/g, " ").slice(0, 300);
  }
  return { safeBody, apiMessage };
}

function extractGeminiText(data: unknown): string {
  const parts = (
    data as {
      candidates?: {
        content?: { parts?: { text?: string; thought?: boolean }[] };
      }[];
    }
  )?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.length === 0) return "";
  const normal = parts
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text ?? "")
    .join("");
  if (normal.trim()) return normal;
  return parts.map((p) => p.text ?? "").join("");
}

async function fetchSafe(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  providerLabel: string,
  model: string,
): Promise<{ ok: true; res: Response } | { ok: false; err: AiCallResult }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    return { ok: true, res };
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      const sec = Math.round(timeoutMs / 1000);
      logger.warn("AI request timed out", {
        provider: providerLabel,
        model,
        timeoutMs,
      });
      return {
        ok: false,
        err: {
          ok: false,
          status: null,
          apiMessage: "",
          message: `${providerLabel}へのリクエストがタイムアウトしました（${sec}秒 / モデル: ${model}）。混雑している可能性があります。少し時間を置いてもう一度お試しください。`,
        },
      };
    }
    const detail = e instanceof Error ? e.message : String(e);
    logger.warn("AI network error", {
      provider: providerLabel,
      model,
      detail: detail.slice(0, 300),
    });
    return {
      ok: false,
      err: {
        ok: false,
        status: null,
        apiMessage: "",
        message: `${providerLabel}サービスへ接続できませんでした。ネットワークの状態を確認してください。`,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function invokeAiProvider(
  cfg: AiConfig,
  prompt: string,
  jsonMode: boolean,
  timeoutMs = AI_TIMEOUT_MS,
): Promise<AiCallResult> {
  if (cfg.provider === "gemini") {
    const normalizedModel = cfg.model.trim().replace(/^models\//i, "");
    const endpointUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(normalizedModel)}:generateContent`;
    const fetched = await fetchSafe(
      endpointUrl,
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
      timeoutMs,
      "Gemini",
      normalizedModel,
    );
    if (!fetched.ok) return fetched.err;
    const { res } = fetched;
    if (!res.ok) {
      const rawBody = await res.text().catch(() => "");
      const { safeBody, apiMessage } = extractProviderError(
        rawBody,
        cfg.apiKey,
      );
      logger.warn("Gemini API HTTP error", {
        model: normalizedModel,
        endpointUrl,
        status: res.status,
        apiMessage,
        responseBody: safeBody.slice(0, 2000),
      });
      return {
        ok: false,
        status: res.status,
        apiMessage,
        message: apiMessage
          ? `Gemini APIエラー（HTTP ${res.status} / モデル: ${normalizedModel}）: ${apiMessage.slice(0, 400)}`
          : `Gemini APIエラー（HTTP ${res.status} / モデル: ${normalizedModel}）。APIキーとモデル名を確認してください。`,
      };
    }
    const data: unknown = await res.json().catch(() => null);
    const text = extractGeminiText(data);
    if (!text) {
      logger.warn("Gemini empty response", { model: normalizedModel });
      return {
        ok: false,
        status: res.status,
        apiMessage: "",
        message: `Geminiから応答テキストが返りませんでした（モデル: ${normalizedModel}）。`,
      };
    }
    return { ok: true, text };
  }

  const normalizedModel = cfg.model.trim();
  const fetched = await fetchSafe(
    "https://api.openai.com/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: normalizedModel,
        messages: [{ role: "user", content: prompt }],
        ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
      }),
    },
    timeoutMs,
    "OpenAI",
    normalizedModel,
  );
  if (!fetched.ok) return fetched.err;
  const { res } = fetched;
  if (!res.ok) {
    const rawBody = await res.text().catch(() => "");
    const { safeBody, apiMessage } = extractProviderError(rawBody, cfg.apiKey);
    logger.warn("OpenAI API HTTP error", {
      model: normalizedModel,
      status: res.status,
      apiMessage,
      responseBody: safeBody.slice(0, 2000),
    });
    return {
      ok: false,
      status: res.status,
      apiMessage,
      message: apiMessage
        ? `OpenAI APIエラー（HTTP ${res.status} / モデル: ${normalizedModel}）: ${apiMessage.slice(0, 400)}`
        : `OpenAI APIエラー（HTTP ${res.status} / モデル: ${normalizedModel}）。APIキーとモデル名を確認してください。`,
    };
  }
  const data: unknown = await res.json().catch(() => null);
  const text = (
    data as { choices?: { message?: { content?: string } }[] } | null
  )?.choices?.[0]?.message?.content;
  if (!text) {
    logger.warn("OpenAI empty response", { model: normalizedModel });
    return {
      ok: false,
      status: res.status,
      apiMessage: "",
      message: `OpenAIから応答テキストが返りませんでした（モデル: ${normalizedModel}）。`,
    };
  }
  return { ok: true, text };
}

export const getAiSettings = onCall(
  { secrets: [AI_KEY_ENCRYPTION_SECRET], cors: true },
  async (request) => {
    const uid = requireUid(request.auth);
    const cfg = await loadAiConfig(uid);
    return {
      provider: cfg.provider,
      model: cfg.model,
      hasKey: cfg.hasKey,
      keyMasked: cfg.keyMasked,
      defaultModels: AI_DEFAULT_MODELS,
    };
  },
);

const updateAiSettingsSchema = z.object({
  provider: z.enum(AI_PROVIDERS),
  model: z.string().trim().min(1).max(100),
  apiKey: z.string().trim().max(500).optional(),
});

export const updateAiSettings = onCall(
  { secrets: [AI_KEY_ENCRYPTION_SECRET], cors: true },
  async (request) => {
    const uid = requireUid(request.auth);
    const parsed = updateAiSettingsSchema.safeParse(request.data ?? {});
    if (!parsed.success) {
      throw new HttpsError("invalid-argument", "入力形式が正しくありません。");
    }
    const args = parsed.data;
    const now = Date.now();

    const settingsRef = db.doc(`users/${uid}/settings/main`);
    const existingSettings = await settingsRef.get();
    if (existingSettings.exists) {
      await settingsRef.update({
        aiProvider: args.provider,
        aiModel: args.model,
        updatedAt: now,
      });
    } else {
      await settingsRef.set({
        facilityName: "",
        contactText: "",
        usePhotos: true,
        aiProvider: args.provider,
        aiModel: args.model,
        updatedAt: now,
      });
    }

    const secretPatch: Record<string, unknown> = {
      aiProvider: args.provider,
      aiModel: args.model,
      updatedAt: now,
    };
    if (args.apiKey) {
      const master = AI_KEY_ENCRYPTION_SECRET.value();
      if (!master) {
        throw new HttpsError(
          "failed-precondition",
          "サーバーの暗号化鍵設定が見つかりません。",
        );
      }
      secretPatch.encryptedApiKey = encryptApiKey(args.apiKey, master);
      secretPatch.keyLast4 = args.apiKey.slice(-4);
    }
    await db
      .doc(`private_ai_secrets/${uid}`)
      .set(secretPatch, { merge: true });

    const cfg = await loadAiConfig(uid);
    return { ok: true as const, hasKey: cfg.hasKey, keyMasked: cfg.keyMasked };
  },
);

export const deleteAiKey = onCall({ cors: true }, async (request) => {
  const uid = requireUid(request.auth);
  await db.doc(`private_ai_secrets/${uid}`).set(
    {
      encryptedApiKey: "",
      keyLast4: "",
      updatedAt: Date.now(),
    },
    { merge: true },
  );
  return { ok: true as const };
});

export const testAiConnection = onCall(
  { secrets: [AI_KEY_ENCRYPTION_SECRET], cors: true, timeoutSeconds: 60 },
  async (request) => {
    const uid = requireUid(request.auth);
    await requireActiveBilling(
      uid,
      typeof request.auth?.token?.email === "string"
        ? request.auth.token.email
        : undefined,
    );
    try {
      const cfg = await loadAiConfig(uid);
      if (!cfg.hasKey) {
        return {
          ok: false,
          status: null,
          message: "APIキーが保存されていません。先にキーを入力して保存してください。",
        };
      }
      const res = await invokeAiProvider(
        cfg,
        "接続テストです。「OK」とだけ返してください。",
        false,
        TEST_AI_TIMEOUT_MS,
      );
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          message: res.message,
        };
      }
      const normalizedModel =
        cfg.provider === "gemini"
          ? cfg.model.trim().replace(/^models\//i, "")
          : cfg.model.trim();
      return {
        ok: true,
        status: 200,
        message: `接続できました（${cfg.provider === "gemini" ? "Gemini" : "OpenAI"}／${normalizedModel}）。`,
      };
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      logger.error("Unexpected testAiConnection failure", { uid, detail });
      return {
        ok: false,
        status: null,
        message:
          detail && detail !== "internal"
            ? `接続テストでエラーが発生しました: ${detail}`
            : "接続テストに失敗しました。時間をおいてもう一度お試しください。",
      };
    }
  },
);

export const suggestPhotoCaptionAi = onCall(
  { secrets: [AI_KEY_ENCRYPTION_SECRET], cors: true, timeoutSeconds: 120 },
  async (request) => {
    const uid = requireUid(request.auth);
    await requireActiveBilling(
      uid,
      typeof request.auth?.token?.email === "string"
        ? request.auth.token.email
        : undefined,
    );
    const parsed = z
      .object({ photoId: z.number().int().positive() })
      .safeParse(request.data ?? {});
    if (!parsed.success) {
      throw new HttpsError("invalid-argument", "photoIdが不正です。");
    }
    const cfg = await loadAiConfig(uid);
    if (!cfg.hasKey) {
      throw new HttpsError(
        "failed-precondition",
        "APIキーが設定されていません。設定画面の「AI設定」でキーを保存してください。",
      );
    }

    const photoSnap = await db
      .doc(`users/${uid}/photos/${parsed.data.photoId}`)
      .get();
    if (!photoSnap.exists) {
      throw new HttpsError("not-found", "写真が見つかりません");
    }
    const photo = photoSnap.data() as {
      id: number;
      issueId: number;
      itemDate?: string;
      createdAt?: number;
    };

    const [issueSnap, settingsSnap, memosSnap] = await Promise.all([
      db.doc(`users/${uid}/issues/${photo.issueId}`).get(),
      db.doc(`users/${uid}/settings/main`).get(),
      db
        .collection(`users/${uid}/memos`)
        .where("issueId", "==", photo.issueId)
        .get(),
    ]);
    if (!issueSnap.exists) {
      throw new HttpsError("not-found", "号が見つかりません");
    }
    const issue = issueSnap.data() as { year: number; month: number };
    const facilityName =
      ((settingsSnap.data() as { facilityName?: string } | undefined)
        ?.facilityName ?? "").trim();

    const rawMemos = memosSnap.docs.map(
      (d) =>
        d.data() as {
          id: number;
          text: string;
          itemDate?: string;
          createdAt?: number;
        },
    );
    const sortedMemos = [...rawMemos].sort(compareByItemDate);
    const photoDate = resolveItemDate(photo);
    const photoDateLabel = formatMonthDayLabel(photoDate);

    const memoLines = sortedMemos.map(
      (m) => `- ${resolveItemDate(m)}: ${m.text}`,
    );
    const prompt = [
      "あなたは学童保育・保育施設の月刊おたより担当です。写真に添える短い一言キャプション案を1つ作ってください。",
      `対象: ${issue.year}年${issue.month}月号${facilityName ? `（施設名: ${facilityName}）` : ""}`,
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

    const aiRes = await invokeAiProvider(cfg, prompt, true, AI_TIMEOUT_MS);
    if (!aiRes.ok) {
      throw new HttpsError("failed-precondition", aiRes.message);
    }
    const raw = aiRes.text;
    const parsedSchema = z.object({
      caption: z.string().trim().min(1),
      reason: z.string().trim().default("AIが日付とメモから提案しました"),
    });
    let result: z.infer<typeof parsedSchema>;
    try {
      const cleaned = raw
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
      result = parsedSchema.parse(JSON.parse(cleaned) as unknown);
    } catch {
      throw new HttpsError(
        "internal",
        "AIの応答を読み取れませんでした。もう一度試すか、ルールベースの案を使ってください。",
      );
    }

    return {
      suggestion: result.caption.slice(0, 200),
      reason: result.reason,
      source: "ai" as const,
      aiProvider: cfg.provider,
      aiModel: cfg.model,
    };
  },
);

export const buildAiDraft = onCall(
  { secrets: [AI_KEY_ENCRYPTION_SECRET], cors: true, timeoutSeconds: 120 },
  async (request) => {
    const uid = requireUid(request.auth);
    await requireActiveBilling(
      uid,
      typeof request.auth?.token?.email === "string"
        ? request.auth.token.email
        : undefined,
    );
    const parsed = z
      .object({ issueId: z.number().int().positive() })
      .safeParse(request.data ?? {});
    if (!parsed.success) {
      throw new HttpsError("invalid-argument", "issueIdが不正です。");
    }

    const cfg = await loadAiConfig(uid);
    if (!cfg.hasKey) {
      throw new HttpsError(
        "failed-precondition",
        "APIキーが設定されていません。設定画面の「AI設定」でキーを保存すると、AIでたたき台を作れます。",
      );
    }

    const issueId = parsed.data.issueId;
    const [issueSnap, settingsSnap, templatesSnap, memosSnap, photosSnap] =
      await Promise.all([
        db.doc(`users/${uid}/issues/${issueId}`).get(),
        db.doc(`users/${uid}/settings/main`).get(),
        db.collection(`users/${uid}/templates`).get(),
        db.collection(`users/${uid}/memos`).where("issueId", "==", issueId).get(),
        db.collection(`users/${uid}/photos`).where("issueId", "==", issueId).get(),
      ]);

    if (!issueSnap.exists) {
      throw new HttpsError("not-found", "号が見つかりません");
    }
    const issue = issueSnap.data() as {
      id: number;
      year: number;
      month: number;
      templateId: number | null;
    };
    const sData = (settingsSnap.data() ?? {}) as {
      facilityName?: string;
      usePhotos?: boolean;
    };
    const facilityName = (sData.facilityName ?? "").trim();
    const usePhotos = sData.usePhotos ?? true;

    const rawMemos = memosSnap.docs.map(
      (d) =>
        d.data() as {
          id: number;
          text: string;
          itemDate?: string;
          createdAt?: number;
          assignedBlock: string | null;
        },
    );
    const rawPhotos = usePhotos
      ? photosSnap.docs.map(
          (d) =>
            d.data() as {
              id: number;
              caption: string;
              itemDate?: string;
              createdAt?: number;
            },
        )
      : [];

    const memoRows = [...rawMemos].sort(compareByItemDate);
    const photoRows = [...rawPhotos].sort(compareByItemDate);

    if (memoRows.length === 0 && photoRows.length === 0) {
      throw new HttpsError(
        "failed-precondition",
        "素材が0件のため生成できません。先に「素材」タブでメモや写真を追加してください。",
      );
    }
    const memoOrder = new Map(memoRows.map((r, idx) => [r.id, idx]));
    const captioned = photoRows.filter((p) => (p.caption ?? "").trim().length > 0);
    if (memoRows.length === 0 && captioned.length === 0) {
      throw new HttpsError(
        "failed-precondition",
        "文章にできる素材（メモ・写真キャプション）がありません。メモまたは写真キャプションを追加してからAIでたたき台を作ってください。",
      );
    }

    const allTemplates = templatesSnap.docs
      .map(
        (d) =>
          d.data() as { id: number; blocks?: { type?: string }[] },
      )
      .sort((a, b) => a.id - b.id);
    const tpl =
      allTemplates.find((t) => t.id === issue.templateId) ?? allTemplates[0];
    const templateBlocks =
      tpl && Array.isArray(tpl.blocks) && tpl.blocks.length > 0
        ? tpl.blocks.map((b) => String(b.type ?? ""))
        : DEFAULT_BLOCK_TYPES;

    const hasBlock = (b: MemoBlock) => templateBlocks.includes(b);
    const available = MEMO_BLOCKS.filter((b) => hasBlock(b));
    const availableList = available.length > 0 ? available : [...MEMO_BLOCKS];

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
      `対象: ${issue.year}年${issue.month}月号${facilityName ? `（施設名: ${facilityName}）` : ""}`,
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

    const aiRes = await invokeAiProvider(cfg, prompt, true, AI_TIMEOUT_MS);
    if (!aiRes.ok) {
      throw new HttpsError("failed-precondition", aiRes.message);
    }
    const raw = aiRes.text;
    const aiShape = z.object({
      assignments: z
        .array(z.object({ memoId: z.number(), block: memoBlockEnum }))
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
      throw new HttpsError(
        "internal",
        "AIの応答を読み取れませんでした。もう一度試すか、ルールベースのたたき台を使ってください。",
      );
    }

    const aiAssign = new Map(ai.assignments.map((a) => [a.memoId, a.block]));
    const classified = memoRows.map((r) => {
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
    usedList.sort(
      (a, b) => (memoOrder.get(a.id) ?? 0) - (memoOrder.get(b.id) ?? 0),
    );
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
);

export const getPhotoBase64 = onCall({ cors: true }, async (request) => {
  const uid = requireUid(request.auth);
  const parsed = z
    .object({ storagePath: z.string().min(1).max(500) })
    .safeParse(request.data ?? {});
  if (!parsed.success) {
    throw new HttpsError("invalid-argument", "storagePathが不正です。");
  }
  const { storagePath } = parsed.data;
  if (
    !storagePath.startsWith(`users/${uid}/photos/`) ||
    storagePath.includes("..")
  ) {
    throw new HttpsError("permission-denied", "この写真にはアクセスできません。");
  }
  const file = getStorage().bucket().file(storagePath);
  const [exists] = await file.exists();
  if (!exists) {
    throw new HttpsError("not-found", "写真データが見つかりませんでした。");
  }
  const [[buf], [meta]] = await Promise.all([
    file.download(),
    file.getMetadata(),
  ]);
  return {
    dataBase64: buf.toString("base64"),
    mimeType: String(meta.contentType || "image/png"),
  };
});

export {
  createBillingPortalSession,
  createCheckoutSession,
  ensureBillingAccount,
  sendTestReminderEmail,
  sendTrialReminderEmails,
  stripeWebhook,
} from "./billing.js";
