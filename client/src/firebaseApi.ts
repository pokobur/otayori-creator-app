import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytes,
} from "firebase/storage";
import { auth, db, functions, storage } from "./firebase";
import { createThumbnailFromBytes } from "./photoAssets";
import { sanitizeIssueInlineStyles, type IssueInlineStyles } from "./richText";
import {
  assembleRuleCaptionSuggestion,
  assembleRuleDraft,
  compareByItemDate,
  effectiveBlock,
  resolveItemDate,
  todayIsoDate,
} from "./ruleDraft";
import {
  AI_DEFAULT_MODELS,
  AI_PROVIDERS,
  DEFAULT_BLOCKS,
  DEFAULT_FISCAL_YEAR,
  MEMO_BLOCKS,
  ORIENTATIONS,
  PAGE_PRESETS,
  THEMES,
  type AiProvider,
  type AiSettingsResult,
  type BackupPayload,
  type BillingPlan,
  type BillingSummary,
  type Birthday,
  type Block,
  type CaptionSuggestion,
  type DraftResult,
  type EventItem,
  type Issue,
  type Memo,
  type MemoBlock,
  type Photo,
  type SettingsData,
  type Template,
  type ThemeKey,
} from "./types";

type CounterKind =
  | "issue"
  | "template"
  | "memo"
  | "photo"
  | "event"
  | "birthday";

type FsSettingsDoc = {
  facilityName?: string;
  contactText?: string;
  usePhotos?: boolean;
  aiProvider?: string;
  aiModel?: string;
  updatedAt?: number;
};

type FsTemplateDoc = {
  id: number;
  name: string;
  headerTitle: string;
  theme: string;
  orientation: string;
  pagePreset: string;
  customWidthMm: number;
  customHeightMm: number;
  blocks: Block[];
  createdAt: number;
  updatedAt: number;
};

type FsIssueDoc = {
  id: number;
  year: number;
  month: number;
  fiscalYear?: string;
  issueLabel: string;
  publishDate: string;
  heading: string;
  mainText: string;
  noticeText: string;
  requestText: string;
  messageText: string;
  inlineStyles?: IssueInlineStyles;
  templateId: number | null;
  createdAt: number;
  updatedAt: number;
};

type FsMemoDoc = {
  id: number;
  issueId: number;
  text: string;
  itemDate: string;
  assignedBlock: string | null;
  createdAt: number;
};

type FsPhotoDoc = {
  id: number;
  issueId: number;
  storagePath: string;
  thumbStoragePath?: string;
  downloadUrl?: string;
  thumbUrl?: string;
  mimeType: string;
  caption: string;
  itemDate: string;
  createdAt: number;
};

type FsEventDoc = {
  id: number;
  issueId: number;
  date: string;
  title: string;
  createdAt: number;
};

type FsBirthdayDoc = {
  id: number;
  name: string;
  month: number;
  day: number;
  createdAt: number;
};

const photoDataUrlCache = new Map<string, string>();
const photoDataUrlInflight = new Map<string, Promise<string>>();
const photoDownloadUrlCache = new Map<string, string>();

export function clearPhotoDataUrlCache(): void {
  photoDataUrlCache.clear();
  photoDataUrlInflight.clear();
  photoDownloadUrlCache.clear();
}

function requireUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error("ログインが必要です。ログインし直してください。");
  }
  return uid;
}

function userCol(uid: string, name: string) {
  return collection(db, "users", uid, name);
}

function userDoc(uid: string, colName: string, id: string | number) {
  return doc(db, "users", uid, colName, String(id));
}

async function allocateId(uid: string, kind: CounterKind): Promise<number> {
  const counterRef = userDoc(uid, "counters", "main");
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(counterRef);
    const data = snap.exists() ? (snap.data() as Record<string, unknown>) : {};
    const prev = typeof data[kind] === "number" ? (data[kind] as number) : 0;
    const next = prev + 1;
    tx.set(counterRef, { [kind]: next }, { merge: true });
    return next;
  });
}

function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function fetchPhotoBase64ViaFn(
  storagePath: string,
): Promise<{ dataBase64: string; mimeType: string }> {
  return callFn<
    { storagePath: string },
    { dataBase64: string; mimeType: string }
  >(
    "getPhotoBase64",
    { storagePath },
    "写真データを取得できませんでした。",
  );
}

async function resolvePhotoDataUrl(storagePath: string): Promise<string> {
  const cached = photoDataUrlCache.get(storagePath);
  if (cached) return cached;
  const existing = photoDataUrlInflight.get(storagePath);
  if (existing) return existing;

  const promise = (async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fetchPhotoBase64ViaFn(storagePath);
        if (res.dataBase64) {
          const dataUrl = `data:${res.mimeType || "image/png"};base64,${res.dataBase64}`;
          photoDataUrlCache.set(storagePath, dataUrl);
          return dataUrl;
        }
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 600));
        }
      }
    }
    throw new Error(
      "書き出し用の写真データを取得できませんでした。通信状態を確認してもう一度お試しください。",
    );
  })().finally(() => {
    photoDataUrlInflight.delete(storagePath);
  });

  photoDataUrlInflight.set(storagePath, promise);
  return promise;
}

async function resolvePhotoCdnUrls(
  uid: string,
  row: FsPhotoDoc,
): Promise<{ url: string; thumbUrl: string }> {
  if (row.downloadUrl) {
    return {
      url: row.downloadUrl,
      thumbUrl: row.thumbUrl || row.downloadUrl,
    };
  }
  let url = photoDownloadUrlCache.get(row.storagePath);
  if (!url) {
    url = await getDownloadURL(ref(storage, row.storagePath));
    photoDownloadUrlCache.set(row.storagePath, url);
    void updateDoc(userDoc(uid, "photos", row.id), {
      downloadUrl: url,
    }).catch(() => undefined);
  }
  let thumbUrl = url;
  if (row.thumbStoragePath) {
    const cachedThumb = photoDownloadUrlCache.get(row.thumbStoragePath);
    if (cachedThumb) {
      thumbUrl = cachedThumb;
    } else {
      thumbUrl = await getDownloadURL(ref(storage, row.thumbStoragePath)).catch(
        () => url!,
      );
      photoDownloadUrlCache.set(row.thumbStoragePath, thumbUrl);
    }
  }
  return { url, thumbUrl };
}

function normalizeTheme(raw: string): ThemeKey {
  return (THEMES as readonly string[]).includes(raw)
    ? (raw as ThemeKey)
    : "green";
}

function normalizeOrientation(raw: string): Template["orientation"] {
  return (ORIENTATIONS as readonly string[]).includes(raw)
    ? (raw as Template["orientation"])
    : "portrait";
}

function normalizePreset(raw: string): Template["pagePreset"] {
  return (PAGE_PRESETS as readonly string[]).includes(raw)
    ? (raw as Template["pagePreset"])
    : "a4-portrait";
}

function sanitizeBlocks(blocks: Block[]): Block[] {
  return blocks.slice(0, 20).map((b) => {
    const clean: Block = {
      key: String(b.key || ""),
      type: b.type,
      heading: typeof b.heading === "string" ? b.heading : "",
      width: b.width === "half" ? "half" : "full",
    };
    if (typeof b.footerText === "string") {
      clean.footerText = b.footerText;
    }
    if (typeof b.fontSize === "number" && Number.isFinite(b.fontSize)) {
      clean.fontSize = Math.round(Math.max(10, Math.min(36, b.fontSize)));
    }
    if (
      typeof b.textColor === "string" &&
      /^#[0-9a-fA-F]{6}$/.test(b.textColor.trim())
    ) {
      clean.textColor = b.textColor.trim().toLowerCase();
    }
    if (typeof b.bold === "boolean") {
      clean.bold = b.bold;
    }
    return clean;
  });
}

function toTemplate(d: FsTemplateDoc): Template {
  return {
    id: d.id,
    name: d.name,
    headerTitle: d.headerTitle ?? "",
    theme: normalizeTheme(d.theme),
    orientation: normalizeOrientation(d.orientation),
    pagePreset: normalizePreset(d.pagePreset),
    customWidthMm: d.customWidthMm || 210,
    customHeightMm: d.customHeightMm || 297,
    blocks: Array.isArray(d.blocks) ? sanitizeBlocks(d.blocks) : [],
  };
}

function toIssue(d: FsIssueDoc): Issue {
  const heading = d.heading ?? "";
  const mainText = d.mainText ?? "";
  const noticeText = d.noticeText ?? "";
  const requestText = d.requestText ?? "";
  const messageText = d.messageText ?? "";
  const inlineStyles = sanitizeIssueInlineStyles(d.inlineStyles, {
    heading,
    mainText,
    noticeText,
    requestText,
    messageText,
  });
  return {
    id: d.id,
    year: d.year,
    month: d.month,
    fiscalYear: d.fiscalYear !== undefined ? d.fiscalYear : DEFAULT_FISCAL_YEAR,
    issueLabel: d.issueLabel ?? "",
    publishDate: d.publishDate ?? "",
    heading,
    mainText,
    noticeText,
    requestText,
    messageText,
    ...(Object.keys(inlineStyles).length > 0 ? { inlineStyles } : {}),
    templateId: d.templateId ?? null,
    createdAt: new Date(d.createdAt || Date.now()).toISOString(),
  };
}

async function readSettingsDoc(uid: string): Promise<FsSettingsDoc> {
  const snap = await getDoc(userDoc(uid, "settings", "main"));
  if (!snap.exists()) {
    const initial: FsSettingsDoc = {
      facilityName: "",
      contactText: "",
      usePhotos: true,
      aiProvider: "",
      aiModel: "",
      updatedAt: Date.now(),
    };
    await setDoc(userDoc(uid, "settings", "main"), initial);
    return initial;
  }
  return snap.data() as FsSettingsDoc;
}

async function ensureDefaultTemplate(uid: string): Promise<number> {
  const snap = await getDocs(userCol(uid, "templates"));
  if (!snap.empty) {
    const rows = snap.docs
      .map((d) => d.data() as FsTemplateDoc)
      .sort((a, b) => b.id - a.id);
    return rows[0]!.id;
  }
  const id = await allocateId(uid, "template");
  const now = Date.now();
  const docData: FsTemplateDoc = {
    id,
    name: "標準テンプレート",
    headerTitle: "",
    theme: "green",
    orientation: "portrait",
    pagePreset: "a4-portrait",
    customWidthMm: 210,
    customHeightMm: 297,
    blocks: DEFAULT_BLOCKS,
    createdAt: now,
    updatedAt: now,
  };
  await setDoc(userDoc(uid, "templates", id), docData);
  return id;
}

function callableErrorMessage(err: unknown, fallback: string): Error {
  if (err && typeof err === "object") {
    const e = err as { code?: string; message?: string };
    if (typeof e.message === "string" && e.message.trim()) {
      const cleaned = e.message.replace(/^FirebaseError:\s*/i, "");
      if (cleaned && cleaned !== "internal") {
        return new Error(cleaned);
      }
    }
  }
  return new Error(fallback);
}

async function callFn<Req, Res>(
  name: string,
  payload: Req,
  fallbackError: string,
): Promise<Res> {
  requireUid();
  try {
    const fn = httpsCallable<Req, Res>(functions, name);
    const res = await fn(payload);
    return res.data;
  } catch (err) {
    throw callableErrorMessage(err, fallbackError);
  }
}

async function callBillingFn<Req, Res>(
  name: string,
  payload: Req,
  genericError: string,
): Promise<Res> {
  try {
    requireUid();
    const fn = httpsCallable<Req, Res>(functions, name);
    const res = await fn(payload);
    return res.data;
  } catch {
    throw new Error(genericError);
  }
}

export const firebaseApi = {
  async getSettings(_args?: Record<string, never>): Promise<SettingsData> {
    const uid = requireUid();
    const s = await readSettingsDoc(uid);
    return {
      facilityName: s.facilityName ?? "",
      contactText: s.contactText ?? "",
      usePhotos: s.usePhotos ?? true,
    };
  },

  async updateSettings(args: {
    facilityName: string;
    contactText?: string;
    usePhotos: boolean;
  }): Promise<{ ok: true }> {
    const uid = requireUid();
    const existing = await readSettingsDoc(uid);
    const next: FsSettingsDoc = {
      facilityName: args.facilityName.trim().slice(0, 60),
      contactText:
        args.contactText !== undefined
          ? args.contactText.trim().slice(0, 300)
          : (existing.contactText ?? ""),
      usePhotos: args.usePhotos,
      aiProvider: existing.aiProvider ?? "",
      aiModel: existing.aiModel ?? "",
      updatedAt: Date.now(),
    };
    await setDoc(userDoc(uid, "settings", "main"), next, { merge: true });
    return { ok: true };
  },

  async listIssues(_args?: Record<string, never>): Promise<{ issues: Issue[] }> {
    const uid = requireUid();
    const snap = await getDocs(userCol(uid, "issues"));
    const rows = snap.docs
      .map((d) => d.data() as FsIssueDoc)
      .sort((a, b) => (b.year !== a.year ? b.year - a.year : b.month - a.month));
    return { issues: rows.map(toIssue) };
  },

  async createIssue(args: {
    year: number;
    month: number;
  }): Promise<{ issue: Issue }> {
    const uid = requireUid();
    const snap = await getDocs(userCol(uid, "issues"));
    const dup = snap.docs.find((d) => {
      const x = d.data() as FsIssueDoc;
      return x.year === args.year && x.month === args.month;
    });
    if (dup) throw new Error("その年月の号はすでにあります");
    const templateId = await ensureDefaultTemplate(uid);
    const id = await allocateId(uid, "issue");
    const now = Date.now();
    const row: FsIssueDoc = {
      id,
      year: args.year,
      month: args.month,
      fiscalYear: DEFAULT_FISCAL_YEAR,
      issueLabel: "",
      publishDate: "",
      heading: "",
      mainText: "",
      noticeText: "",
      requestText: "",
      messageText: "",
      templateId,
      createdAt: now,
      updatedAt: now,
    };
    await setDoc(userDoc(uid, "issues", id), row);
    return { issue: toIssue(row) };
  },

  async updateIssue(args: {
    id: number;
    fiscalYear?: string;
    issueLabel?: string;
    publishDate?: string;
    heading?: string;
    mainText?: string;
    noticeText?: string;
    requestText?: string;
    messageText?: string;
    inlineStyles?: IssueInlineStyles;
    templateId?: number | null;
  }): Promise<{ ok: true }> {
    const uid = requireUid();
    const patch: Partial<FsIssueDoc> = { updatedAt: Date.now() };
    if (args.fiscalYear !== undefined) {
      patch.fiscalYear = args.fiscalYear.trim().slice(0, 40);
    }
    if (args.issueLabel !== undefined) patch.issueLabel = args.issueLabel.trim();
    if (args.publishDate !== undefined) patch.publishDate = args.publishDate.trim();
    if (args.heading !== undefined) patch.heading = args.heading;
    if (args.mainText !== undefined) patch.mainText = args.mainText;
    if (args.noticeText !== undefined) patch.noticeText = args.noticeText;
    if (args.requestText !== undefined) patch.requestText = args.requestText;
    if (args.messageText !== undefined) patch.messageText = args.messageText;
    if (args.inlineStyles !== undefined) {
      patch.inlineStyles = sanitizeIssueInlineStyles(args.inlineStyles, {
        ...(args.heading !== undefined ? { heading: args.heading } : {}),
        ...(args.mainText !== undefined ? { mainText: args.mainText } : {}),
        ...(args.noticeText !== undefined
          ? { noticeText: args.noticeText }
          : {}),
        ...(args.requestText !== undefined
          ? { requestText: args.requestText }
          : {}),
        ...(args.messageText !== undefined
          ? { messageText: args.messageText }
          : {}),
      });
    }
    if (args.templateId !== undefined) patch.templateId = args.templateId;
    await updateDoc(userDoc(uid, "issues", args.id), patch);
    return { ok: true };
  },

  async deleteIssue(args: { id: number }): Promise<{ ok: true }> {
    const uid = requireUid();
    const [photosSnap, memosSnap, eventsSnap] = await Promise.all([
      getDocs(query(userCol(uid, "photos"), where("issueId", "==", args.id))),
      getDocs(query(userCol(uid, "memos"), where("issueId", "==", args.id))),
      getDocs(query(userCol(uid, "events"), where("issueId", "==", args.id))),
    ]);

    for (const d of photosSnap.docs) {
      const p = d.data() as FsPhotoDoc;
      if (p.storagePath) {
        photoDataUrlCache.delete(p.storagePath);
        photoDownloadUrlCache.delete(p.storagePath);
        await deleteObject(ref(storage, p.storagePath)).catch(() => undefined);
      }
      if (p.thumbStoragePath) {
        photoDownloadUrlCache.delete(p.thumbStoragePath);
        await deleteObject(ref(storage, p.thumbStoragePath)).catch(
          () => undefined,
        );
      }
    }

    const batch = writeBatch(db);
    photosSnap.docs.forEach((d) => batch.delete(d.ref));
    memosSnap.docs.forEach((d) => batch.delete(d.ref));
    eventsSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(userDoc(uid, "issues", args.id));
    await batch.commit();
    return { ok: true };
  },

  async listMemos(args: { issueId: number }): Promise<{ memos: Memo[] }> {
    const uid = requireUid();
    const snap = await getDocs(
      query(userCol(uid, "memos"), where("issueId", "==", args.issueId)),
    );
    const rows = snap.docs
      .map((d) => d.data() as FsMemoDoc)
      .map((r) => ({ ...r, createdAtMs: r.createdAt || Date.now() }))
      .sort(compareByItemDate);
    return {
      memos: rows.map((r) => {
        const eff = effectiveBlock(r);
        return {
          id: r.id,
          text: r.text,
          itemDate: resolveItemDate(r),
          createdAt: new Date(r.createdAtMs).toISOString(),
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

  async setMemoBlock(args: {
    id: number;
    block: MemoBlock | null;
  }): Promise<{ ok: true }> {
    const uid = requireUid();
    await updateDoc(userDoc(uid, "memos", args.id), {
      assignedBlock: args.block,
    });
    return { ok: true };
  },

  async addMemo(args: {
    issueId: number;
    text: string;
    itemDate?: string;
  }): Promise<{ id: number }> {
    const uid = requireUid();
    const text = args.text.trim();
    if (!text) throw new Error("メモを入力してください");
    const id = await allocateId(uid, "memo");
    const docData: FsMemoDoc = {
      id,
      issueId: args.issueId,
      text: text.slice(0, 500),
      itemDate: args.itemDate ?? todayIsoDate(),
      assignedBlock: null,
      createdAt: Date.now(),
    };
    await setDoc(userDoc(uid, "memos", id), docData);
    return { id };
  },

  async updateMemo(args: {
    id: number;
    text: string;
    itemDate?: string;
  }): Promise<{ ok: true }> {
    const uid = requireUid();
    const text = args.text.trim();
    if (!text) throw new Error("メモを入力してください");
    const patch: Partial<FsMemoDoc> = { text: text.slice(0, 500) };
    if (args.itemDate !== undefined) patch.itemDate = args.itemDate;
    await updateDoc(userDoc(uid, "memos", args.id), patch);
    return { ok: true };
  },

  async deleteMemo(args: { id: number }): Promise<{ ok: true }> {
    const uid = requireUid();
    await deleteDoc(userDoc(uid, "memos", args.id));
    return { ok: true };
  },

  async listPhotos(args: { issueId: number }): Promise<{ photos: Photo[] }> {
    const uid = requireUid();
    const snap = await getDocs(
      query(userCol(uid, "photos"), where("issueId", "==", args.issueId)),
    );
    const rows = snap.docs
      .map((d) => d.data() as FsPhotoDoc)
      .map((r) => ({ ...r, createdAtMs: r.createdAt || Date.now() }))
      .sort(compareByItemDate);
    const photos = await Promise.all(
      rows.map(async (r) => {
        const { url, thumbUrl } = await resolvePhotoCdnUrls(uid, r);
        return {
          id: r.id,
          url,
          thumbUrl,
          storagePath: r.storagePath,
          caption: r.caption ?? "",
          itemDate: resolveItemDate(r),
          createdAt: new Date(r.createdAtMs).toISOString(),
        };
      }),
    );
    return { photos };
  },

  async resolvePhotosForExport(photos: Photo[]): Promise<Photo[]> {
    requireUid();
    return Promise.all(
      photos.map(async (p) => {
        if (!p.storagePath) return p;
        const dataUrl = await resolvePhotoDataUrl(p.storagePath);
        return { ...p, url: dataUrl };
      }),
    );
  },

  async addPhoto(args: {
    issueId: number;
    dataBase64: string;
    mimeType: string;
    thumbBase64?: string;
    thumbMimeType?: string;
    caption?: string;
    itemDate?: string;
  }): Promise<{ id: number }> {
    const uid = requireUid();
    if (!args.mimeType.startsWith("image/")) {
      throw new Error("画像ファイルを選んでください");
    }
    const baseName = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const storagePath = `users/${uid}/photos/${args.issueId}/${baseName}`;
    const bytes = base64ToUint8Array(args.dataBase64);
    const fullRef = ref(storage, storagePath);

    const hasThumb = Boolean(args.thumbBase64);
    const thumbStoragePath = hasThumb
      ? `users/${uid}/photos/${args.issueId}/${baseName}_thumb`
      : undefined;
    const thumbRef = thumbStoragePath ? ref(storage, thumbStoragePath) : null;

    await Promise.all([
      uploadBytes(fullRef, bytes, { contentType: args.mimeType }),
      ...(hasThumb && thumbRef && args.thumbBase64
        ? [
            uploadBytes(thumbRef, base64ToUint8Array(args.thumbBase64), {
              contentType: args.thumbMimeType || "image/jpeg",
            }),
          ]
        : []),
    ]);

    const [downloadUrl, thumbUrl] = await Promise.all([
      getDownloadURL(fullRef),
      thumbRef ? getDownloadURL(thumbRef) : Promise.resolve(""),
    ]);

    photoDataUrlCache.set(
      storagePath,
      `data:${args.mimeType};base64,${args.dataBase64}`,
    );
    photoDownloadUrlCache.set(storagePath, downloadUrl);
    if (thumbStoragePath && thumbUrl) {
      photoDownloadUrlCache.set(thumbStoragePath, thumbUrl);
    }

    const id = await allocateId(uid, "photo");
    const docData: FsPhotoDoc = {
      id,
      issueId: args.issueId,
      storagePath,
      ...(thumbStoragePath ? { thumbStoragePath } : {}),
      downloadUrl,
      thumbUrl: thumbUrl || downloadUrl,
      mimeType: args.mimeType,
      caption: (args.caption ?? "").trim().slice(0, 200),
      itemDate: args.itemDate ?? todayIsoDate(),
      createdAt: Date.now(),
    };
    await setDoc(userDoc(uid, "photos", id), docData);
    return { id };
  },

  async updatePhotoCaption(args: {
    id: number;
    caption: string;
  }): Promise<{ ok: true }> {
    const uid = requireUid();
    await updateDoc(userDoc(uid, "photos", args.id), {
      caption: args.caption.trim().slice(0, 200),
    });
    return { ok: true };
  },

  async updatePhotoDate(args: {
    id: number;
    itemDate: string;
  }): Promise<{ ok: true }> {
    const uid = requireUid();
    await updateDoc(userDoc(uid, "photos", args.id), {
      itemDate: args.itemDate,
    });
    return { ok: true };
  },

  async suggestPhotoCaption(args: {
    photoId: number;
    mode?: "rule" | "ai";
  }): Promise<CaptionSuggestion> {
    const uid = requireUid();
    const mode = args.mode ?? "rule";
    if (mode === "ai") {
      return callFn<{ photoId: number }, CaptionSuggestion>(
        "suggestPhotoCaptionAi",
        { photoId: args.photoId },
        "AIによるキャプション提案に失敗しました。",
      );
    }

    const photoSnap = await getDoc(userDoc(uid, "photos", args.photoId));
    if (!photoSnap.exists()) throw new Error("写真が見つかりません");
    const photo = photoSnap.data() as FsPhotoDoc;
    const memosSnap = await getDocs(
      query(userCol(uid, "memos"), where("issueId", "==", photo.issueId)),
    );
    const memoRows = memosSnap.docs.map((d) => {
      const m = d.data() as FsMemoDoc;
      return { ...m, createdAtMs: m.createdAt || Date.now() };
    });
    return assembleRuleCaptionSuggestion({
      photo: {
        id: photo.id,
        itemDate: photo.itemDate,
        createdAtMs: photo.createdAt || Date.now(),
      },
      memoRows,
    });
  },

  async deletePhoto(args: { id: number }): Promise<{ ok: true }> {
    const uid = requireUid();
    const snap = await getDoc(userDoc(uid, "photos", args.id));
    if (snap.exists()) {
      const p = snap.data() as FsPhotoDoc;
      if (p.storagePath) {
        photoDataUrlCache.delete(p.storagePath);
        photoDownloadUrlCache.delete(p.storagePath);
        await deleteObject(ref(storage, p.storagePath)).catch(() => undefined);
      }
      if (p.thumbStoragePath) {
        photoDownloadUrlCache.delete(p.thumbStoragePath);
        await deleteObject(ref(storage, p.thumbStoragePath)).catch(
          () => undefined,
        );
      }
      await deleteDoc(snap.ref);
    }
    return { ok: true };
  },

  async listEvents(args: { issueId: number }): Promise<{ events: EventItem[] }> {
    const uid = requireUid();
    const snap = await getDocs(
      query(userCol(uid, "events"), where("issueId", "==", args.issueId)),
    );
    const rows = snap.docs
      .map((d) => d.data() as FsEventDoc)
      .sort((a, b) =>
        a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.id - b.id,
      );
    return {
      events: rows.map((r) => ({ id: r.id, date: r.date, title: r.title })),
    };
  },

  async addEvent(args: {
    issueId: number;
    date: string;
    title: string;
  }): Promise<{ id: number }> {
    const uid = requireUid();
    const id = await allocateId(uid, "event");
    const docData: FsEventDoc = {
      id,
      issueId: args.issueId,
      date: args.date.trim().slice(0, 20),
      title: args.title.trim().slice(0, 120),
      createdAt: Date.now(),
    };
    await setDoc(userDoc(uid, "events", id), docData);
    return { id };
  },

  async updateEvent(args: {
    id: number;
    date: string;
    title: string;
  }): Promise<{ ok: true }> {
    const uid = requireUid();
    await updateDoc(userDoc(uid, "events", args.id), {
      date: args.date.trim().slice(0, 20),
      title: args.title.trim().slice(0, 120),
    });
    return { ok: true };
  },

  async deleteEvent(args: { id: number }): Promise<{ ok: true }> {
    const uid = requireUid();
    await deleteDoc(userDoc(uid, "events", args.id));
    return { ok: true };
  },

  async listBirthdays(
    _args?: Record<string, never>,
  ): Promise<{ birthdays: Birthday[] }> {
    const uid = requireUid();
    const snap = await getDocs(userCol(uid, "birthdays"));
    const rows = snap.docs
      .map((d) => d.data() as FsBirthdayDoc)
      .sort((a, b) =>
        a.month !== b.month ? a.month - b.month : a.day - b.day,
      );
    return {
      birthdays: rows.map((r) => ({
        id: r.id,
        name: r.name,
        month: r.month,
        day: r.day,
      })),
    };
  },

  async addBirthday(args: {
    name: string;
    month: number;
    day: number;
  }): Promise<{ id: number }> {
    const uid = requireUid();
    const id = await allocateId(uid, "birthday");
    const docData: FsBirthdayDoc = {
      id,
      name: args.name.trim().slice(0, 40),
      month: args.month,
      day: args.day,
      createdAt: Date.now(),
    };
    await setDoc(userDoc(uid, "birthdays", id), docData);
    return { id };
  },

  async updateBirthday(args: {
    id: number;
    name: string;
    month: number;
    day: number;
  }): Promise<{ ok: true }> {
    const uid = requireUid();
    await updateDoc(userDoc(uid, "birthdays", args.id), {
      name: args.name.trim().slice(0, 40),
      month: args.month,
      day: args.day,
    });
    return { ok: true };
  },

  async deleteBirthday(args: { id: number }): Promise<{ ok: true }> {
    const uid = requireUid();
    await deleteDoc(userDoc(uid, "birthdays", args.id));
    return { ok: true };
  },

  async listTemplates(
    _args?: Record<string, never>,
  ): Promise<{ templates: Template[] }> {
    const uid = requireUid();
    const snap = await getDocs(userCol(uid, "templates"));
    const rows = snap.docs
      .map((d) => d.data() as FsTemplateDoc)
      .sort((a, b) => a.id - b.id);
    return { templates: rows.map(toTemplate) };
  },

  async createTemplate(args: {
    name: string;
    headerTitle?: string;
    theme: ThemeKey;
    orientation?: Template["orientation"];
    pagePreset?: Template["pagePreset"];
    customWidthMm?: number;
    customHeightMm?: number;
    blocks: Block[];
  }): Promise<{ id: number }> {
    const uid = requireUid();
    const id = await allocateId(uid, "template");
    const now = Date.now();
    const docData: FsTemplateDoc = {
      id,
      name: args.name.trim().slice(0, 60),
      headerTitle: (args.headerTitle ?? "").slice(0, 80),
      theme: args.theme,
      orientation: args.orientation ?? "portrait",
      pagePreset: args.pagePreset ?? "a4-portrait",
      customWidthMm: args.customWidthMm ?? 210,
      customHeightMm: args.customHeightMm ?? 297,
      blocks: sanitizeBlocks(args.blocks),
      createdAt: now,
      updatedAt: now,
    };
    await setDoc(userDoc(uid, "templates", id), docData);
    return { id };
  },

  async updateTemplate(args: {
    id: number;
    name?: string;
    headerTitle?: string;
    theme?: ThemeKey;
    orientation?: Template["orientation"];
    pagePreset?: Template["pagePreset"];
    customWidthMm?: number;
    customHeightMm?: number;
    blocks?: Block[];
  }): Promise<{ ok: true }> {
    const uid = requireUid();
    const patch: Partial<FsTemplateDoc> = { updatedAt: Date.now() };
    if (args.name !== undefined) patch.name = args.name.trim().slice(0, 60);
    if (args.headerTitle !== undefined) patch.headerTitle = args.headerTitle.slice(0, 80);
    if (args.theme !== undefined) patch.theme = args.theme;
    if (args.orientation !== undefined) patch.orientation = args.orientation;
    if (args.pagePreset !== undefined) patch.pagePreset = args.pagePreset;
    if (args.customWidthMm !== undefined) patch.customWidthMm = args.customWidthMm;
    if (args.customHeightMm !== undefined) patch.customHeightMm = args.customHeightMm;
    if (args.blocks !== undefined) patch.blocks = sanitizeBlocks(args.blocks);
    await updateDoc(userDoc(uid, "templates", args.id), patch);
    return { ok: true };
  },

  async deleteTemplate(args: { id: number }): Promise<{ ok: true }> {
    const uid = requireUid();
    const affectedIssues = await getDocs(
      query(userCol(uid, "issues"), where("templateId", "==", args.id)),
    );
    const batch = writeBatch(db);
    affectedIssues.docs.forEach((d) =>
      batch.update(d.ref, { templateId: null, updatedAt: Date.now() }),
    );
    batch.delete(userDoc(uid, "templates", args.id));
    await batch.commit();
    return { ok: true };
  },

  async buildDraft(args: { issueId: number }): Promise<DraftResult> {
    const uid = requireUid();
    const [issueSnap, settingsData, templatesSnap, memosSnap, photosSnap] =
      await Promise.all([
        getDoc(userDoc(uid, "issues", args.issueId)),
        readSettingsDoc(uid),
        getDocs(userCol(uid, "templates")),
        getDocs(query(userCol(uid, "memos"), where("issueId", "==", args.issueId))),
        getDocs(query(userCol(uid, "photos"), where("issueId", "==", args.issueId))),
      ]);
    if (!issueSnap.exists()) throw new Error("号が見つかりません");
    const issue = toIssue(issueSnap.data() as FsIssueDoc);
    const usePhotos = settingsData.usePhotos ?? true;
    const allTemplates = templatesSnap.docs
      .map((d) => toTemplate(d.data() as FsTemplateDoc))
      .sort((a, b) => a.id - b.id);
    const tpl =
      allTemplates.find((t) => t.id === issue.templateId) ?? allTemplates[0];
    const templateBlocks =
      tpl && tpl.blocks.length > 0
        ? tpl.blocks.map((b) => b.type)
        : DEFAULT_BLOCKS.map((b) => b.type);

    const memoRows = memosSnap.docs.map((d) => {
      const m = d.data() as FsMemoDoc;
      return { ...m, createdAtMs: m.createdAt || Date.now() };
    });
    const photoRows = usePhotos
      ? photosSnap.docs.map((d) => {
          const p = d.data() as FsPhotoDoc;
          return { ...p, createdAtMs: p.createdAt || Date.now() };
        })
      : [];

    return assembleRuleDraft({
      issue,
      facilityName: settingsData.facilityName ?? "",
      memoRows,
      photoRows,
      templateBlocks,
    });
  },

  async getAiSettings(
    _args?: Record<string, never>,
  ): Promise<AiSettingsResult> {
    return callFn<Record<string, never>, AiSettingsResult>(
      "getAiSettings",
      {},
      "AI設定を取得できませんでした。",
    );
  },

  async updateAiSettings(args: {
    provider: AiProvider;
    model: string;
    apiKey?: string;
  }): Promise<{ ok: true; hasKey: boolean; keyMasked: string }> {
    return callFn<
      typeof args,
      { ok: true; hasKey: boolean; keyMasked: string }
    >("updateAiSettings", args, "AI設定を保存できませんでした。");
  },

  async deleteAiKey(
    _args?: Record<string, never>,
  ): Promise<{ ok: true }> {
    return callFn<Record<string, never>, { ok: true }>(
      "deleteAiKey",
      {},
      "APIキーを削除できませんでした。",
    );
  },

  async testAiConnection(
    _args?: Record<string, never>,
  ): Promise<{ ok: boolean; message: string }> {
    return callFn<Record<string, never>, { ok: boolean; message: string }>(
      "testAiConnection",
      {},
      "AI接続テストに失敗しました。",
    );
  },

  async buildAiDraft(args: { issueId: number }): Promise<DraftResult> {
    return callFn<{ issueId: number }, DraftResult>(
      "buildAiDraft",
      { issueId: args.issueId },
      "AIによる下書き生成に失敗しました。",
    );
  },

  async exportBackup(
    _args?: Record<string, never>,
  ): Promise<BackupPayload> {
    const uid = requireUid();
    const [
      settingsRow,
      templatesSnap,
      birthdaysSnap,
      issuesSnap,
      memosSnap,
      eventsSnap,
      photosSnap,
    ] = await Promise.all([
      readSettingsDoc(uid),
      getDocs(userCol(uid, "templates")),
      getDocs(userCol(uid, "birthdays")),
      getDocs(userCol(uid, "issues")),
      getDocs(userCol(uid, "memos")),
      getDocs(userCol(uid, "events")),
      getDocs(userCol(uid, "photos")),
    ]);

    const templates = templatesSnap.docs
      .map((d) => toTemplate(d.data() as FsTemplateDoc))
      .sort((a, b) => a.id - b.id);
    const birthdays = birthdaysSnap.docs
      .map((d) => {
        const b = d.data() as FsBirthdayDoc;
        return { id: b.id, name: b.name, month: b.month, day: b.day };
      })
      .sort((a, b) => a.id - b.id);
    const issues = issuesSnap.docs
      .map((d) => toIssue(d.data() as FsIssueDoc))
      .sort((a, b) => a.id - b.id);
    const memos = memosSnap.docs
      .map((d) => {
        const m = d.data() as FsMemoDoc;
        return {
          id: m.id,
          issueId: m.issueId,
          text: m.text,
          itemDate: resolveItemDate({
            itemDate: m.itemDate,
            createdAtMs: m.createdAt || Date.now(),
          }),
          assignedBlock: (MEMO_BLOCKS.includes(m.assignedBlock as MemoBlock)
            ? m.assignedBlock
            : null) as MemoBlock | null,
        };
      })
      .sort((a, b) => a.id - b.id);
    const events = eventsSnap.docs
      .map((d) => {
        const e = d.data() as FsEventDoc;
        return { id: e.id, issueId: e.issueId, date: e.date, title: e.title };
      })
      .sort((a, b) => a.id - b.id);

    const photoDocs = photosSnap.docs
      .map((d) => d.data() as FsPhotoDoc)
      .sort((a, b) => a.id - b.id);
    const photos = await Promise.all(
      photoDocs.map(async (p) => {
        let dataBase64 = "";
        try {
          const dataUrl = await resolvePhotoDataUrl(p.storagePath);
          const commaIdx = dataUrl.indexOf(",");
          dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
        } catch {
          dataBase64 = "";
        }
        return {
          id: p.id,
          issueId: p.issueId,
          caption: p.caption ?? "",
          itemDate: resolveItemDate({
            itemDate: p.itemDate,
            createdAtMs: p.createdAt || Date.now(),
          }),
          mimeType: p.mimeType || "image/png",
          dataBase64,
        };
      }),
    );

    return {
      version: 1,
      app: "otayori-creater",
      exportedAt: new Date().toISOString(),
      data: {
        settings: {
          facilityName: settingsRow.facilityName ?? "",
          contactText: settingsRow.contactText ?? "",
          usePhotos: settingsRow.usePhotos ?? true,
          aiProvider: settingsRow.aiProvider ?? "",
          aiModel: settingsRow.aiModel ?? "",
        },
        templates,
        birthdays,
        issues,
        memos,
        events,
        photos,
      },
    };
  },

  async importBackup(args: {
    backup: {
      version: 1;
      app?: string;
      exportedAt?: string;
      data: {
        settings: {
          facilityName: string;
          contactText: string;
          usePhotos: boolean;
          aiProvider?: string;
          aiModel?: string;
        };
        templates: {
          id: number;
          name: string;
          headerTitle?: string;
          theme?: string;
          orientation?: string;
          pagePreset?: string;
          customWidthMm?: number;
          customHeightMm?: number;
          blocks: Block[];
        }[];
        birthdays: { id: number; name: string; month: number; day: number }[];
        issues: {
          id: number;
          year: number;
          month: number;
          fiscalYear?: string;
          issueLabel?: string;
          publishDate?: string;
          heading?: string;
          mainText?: string;
          noticeText?: string;
          requestText?: string;
          messageText?: string;
          templateId?: number | null;
        }[];
        memos: {
          id: number;
          issueId: number;
          text: string;
          itemDate?: string;
          assignedBlock?: MemoBlock | null;
        }[];
        events: {
          id: number;
          issueId: number;
          date: string;
          title: string;
        }[];
        photos: {
          id: number;
          issueId: number;
          caption?: string;
          itemDate?: string;
          mimeType?: string;
          dataBase64?: string;
        }[];
      };
    };
  }): Promise<{
    ok: true;
    counts: {
      issues: number;
      templates: number;
      memos: number;
      photos: number;
      events: number;
      birthdays: number;
    };
  }> {
    const uid = requireUid();
    const d = args.backup.data;

    // 1. Delete existing Storage objects and Firestore documents for this user.
    const [oldPhotos, oldMemos, oldEvents, oldIssues, oldBirthdays, oldTemplates] =
      await Promise.all([
        getDocs(userCol(uid, "photos")),
        getDocs(userCol(uid, "memos")),
        getDocs(userCol(uid, "events")),
        getDocs(userCol(uid, "issues")),
        getDocs(userCol(uid, "birthdays")),
        getDocs(userCol(uid, "templates")),
      ]);

    for (const snap of oldPhotos.docs) {
      const p = snap.data() as FsPhotoDoc;
      if (p.storagePath) {
        photoDataUrlCache.delete(p.storagePath);
        photoDownloadUrlCache.delete(p.storagePath);
        await deleteObject(ref(storage, p.storagePath)).catch(() => undefined);
      }
      if (p.thumbStoragePath) {
        photoDownloadUrlCache.delete(p.thumbStoragePath);
        await deleteObject(ref(storage, p.thumbStoragePath)).catch(
          () => undefined,
        );
      }
    }

    const delRefs = [
      ...oldPhotos.docs,
      ...oldMemos.docs,
      ...oldEvents.docs,
      ...oldIssues.docs,
      ...oldBirthdays.docs,
      ...oldTemplates.docs,
    ].map((x) => x.ref);

    for (let i = 0; i < delRefs.length; i += 400) {
      const batch = writeBatch(db);
      delRefs.slice(i, i + 400).forEach((r) => batch.delete(r));
      await batch.commit();
    }

    const now = Date.now();
    // 2. Restore settings (encrypted API key lives in private_ai_secrets/{uid} and stays preserved).
    await setDoc(userDoc(uid, "settings", "main"), {
      facilityName: d.settings.facilityName.slice(0, 60),
      contactText: d.settings.contactText.slice(0, 300),
      usePhotos: d.settings.usePhotos,
      aiProvider: (AI_PROVIDERS as readonly string[]).includes(
        d.settings.aiProvider ?? "",
      )
        ? (d.settings.aiProvider ?? "")
        : "",
      aiModel: (d.settings.aiModel ?? "").slice(0, 100),
      updatedAt: now,
    });

    // 3. Stage Firestore writes for restored collections.
    const writes: { ref: ReturnType<typeof userDoc>; data: Record<string, unknown> }[] = [];

    for (const t of d.templates) {
      writes.push({
        ref: userDoc(uid, "templates", t.id),
        data: {
          id: t.id,
          name: t.name.slice(0, 60),
          headerTitle: (t.headerTitle ?? "").slice(0, 80),
          theme: normalizeTheme(t.theme ?? "green"),
          orientation: normalizeOrientation(t.orientation ?? "portrait"),
          pagePreset: normalizePreset(t.pagePreset ?? "a4-portrait"),
          customWidthMm: t.customWidthMm ?? 210,
          customHeightMm: t.customHeightMm ?? 297,
          blocks: sanitizeBlocks(t.blocks ?? []),
          createdAt: now,
          updatedAt: now,
        },
      });
    }

    for (const b of d.birthdays) {
      writes.push({
        ref: userDoc(uid, "birthdays", b.id),
        data: {
          id: b.id,
          name: b.name.slice(0, 40),
          month: b.month,
          day: b.day,
          createdAt: now,
        },
      });
    }

    for (const iss of d.issues) {
      const heading = (iss.heading ?? "").slice(0, 80);
      const mainText = (iss.mainText ?? "").slice(0, 20000);
      const noticeText = (iss.noticeText ?? "").slice(0, 5000);
      const requestText = (iss.requestText ?? "").slice(0, 5000);
      const messageText = (iss.messageText ?? "").slice(0, 2000);
      const inlineStyles = sanitizeIssueInlineStyles(
        (iss as { inlineStyles?: unknown }).inlineStyles,
        { heading, mainText, noticeText, requestText, messageText },
      );
      writes.push({
        ref: userDoc(uid, "issues", iss.id),
        data: {
          id: iss.id,
          year: iss.year,
          month: iss.month,
          fiscalYear: (
            iss.fiscalYear !== undefined ? iss.fiscalYear : DEFAULT_FISCAL_YEAR
          ).slice(0, 40),
          issueLabel: (iss.issueLabel ?? "").slice(0, 40),
          publishDate: (iss.publishDate ?? "").slice(0, 40),
          heading,
          mainText,
          noticeText,
          requestText,
          messageText,
          ...(Object.keys(inlineStyles).length > 0 ? { inlineStyles } : {}),
          templateId: iss.templateId ?? null,
          createdAt: now,
          updatedAt: now,
        },
      });
    }

    for (const m of d.memos) {
      writes.push({
        ref: userDoc(uid, "memos", m.id),
        data: {
          id: m.id,
          issueId: m.issueId,
          text: m.text.slice(0, 500),
          itemDate: (m.itemDate ?? "").slice(0, 20),
          assignedBlock: m.assignedBlock ?? null,
          createdAt: now,
        },
      });
    }

    for (const e of d.events) {
      writes.push({
        ref: userDoc(uid, "events", e.id),
        data: {
          id: e.id,
          issueId: e.issueId,
          date: e.date.slice(0, 20),
          title: e.title.slice(0, 120),
          createdAt: now,
        },
      });
    }

    let restoredPhotos = 0;
    for (const p of d.photos) {
      if (!p.dataBase64) continue;
      const mime = p.mimeType || "image/png";
      const bytes = base64ToUint8Array(p.dataBase64);
      const baseName = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const storagePath = `users/${uid}/photos/${p.issueId}/${baseName}`;
      const fullRef = ref(storage, storagePath);
      const thumb = await createThumbnailFromBytes(bytes, mime);
      const thumbStoragePath = thumb
        ? `users/${uid}/photos/${p.issueId}/${baseName}_thumb`
        : undefined;
      const thumbRef = thumbStoragePath
        ? ref(storage, thumbStoragePath)
        : null;

      await Promise.all([
        uploadBytes(fullRef, bytes, { contentType: mime }),
        ...(thumb && thumbRef
          ? [
              uploadBytes(
                thumbRef,
                base64ToUint8Array(thumb.thumbBase64),
                { contentType: thumb.thumbMimeType },
              ),
            ]
          : []),
      ]);
      const [downloadUrl, thumbUrl] = await Promise.all([
        getDownloadURL(fullRef),
        thumbRef ? getDownloadURL(thumbRef) : Promise.resolve(""),
      ]);

      photoDataUrlCache.set(storagePath, `data:${mime};base64,${p.dataBase64}`);
      photoDownloadUrlCache.set(storagePath, downloadUrl);
      if (thumbStoragePath && thumbUrl) {
        photoDownloadUrlCache.set(thumbStoragePath, thumbUrl);
      }

      writes.push({
        ref: userDoc(uid, "photos", p.id),
        data: {
          id: p.id,
          issueId: p.issueId,
          storagePath,
          ...(thumbStoragePath ? { thumbStoragePath } : {}),
          downloadUrl,
          thumbUrl: thumbUrl || downloadUrl,
          mimeType: mime.slice(0, 100),
          caption: (p.caption ?? "").slice(0, 200),
          itemDate: (p.itemDate ?? "").slice(0, 20),
          createdAt: now,
        },
      });
      restoredPhotos += 1;
    }

    for (let i = 0; i < writes.length; i += 400) {
      const batch = writeBatch(db);
      writes.slice(i, i + 400).forEach((w) => batch.set(w.ref, w.data));
      await batch.commit();
    }

    const maxId = (arr: { id: number }[]) =>
      arr.reduce((mx, item) => Math.max(mx, item.id), 0);
    await setDoc(userDoc(uid, "counters", "main"), {
      issue: maxId(d.issues),
      template: maxId(d.templates),
      memo: maxId(d.memos),
      photo: maxId(d.photos),
      event: maxId(d.events),
      birthday: maxId(d.birthdays),
    });

    return {
      ok: true,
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

  async ensureBillingAccount(): Promise<BillingSummary> {
    return callBillingFn<Record<string, never>, BillingSummary>(
      "ensureBillingAccount",
      {},
      "利用状況を確認できませんでした。時間をおいて再度お試しください。",
    );
  },

  async createCheckoutSession(args: {
    plan: BillingPlan;
    returnOrigin?: string;
  }): Promise<{ url: string }> {
    return callBillingFn<
      { plan: BillingPlan; returnOrigin?: string },
      { url: string }
    >(
      "createCheckoutSession",
      args,
      "お申し込みページを開けませんでした。時間をおいて再度お試しください。",
    );
  },

  async createBillingPortalSession(args?: {
    returnOrigin?: string;
  }): Promise<{ url: string }> {
    return callBillingFn<{ returnOrigin?: string }, { url: string }>(
      "createBillingPortalSession",
      args ?? {},
      "契約管理ページを開けませんでした。時間をおいて再度お試しください。",
    );
  },

  async sendTestReminderEmail(args?: {
    toEmail?: string;
    milestone?: "d30" | "d7" | "d0";
  }): Promise<{ ok: true; messageId: string; milestone: "d30" | "d7" | "d0" }> {
    return callBillingFn<
      { toEmail?: string; milestone?: "d30" | "d7" | "d0" },
      { ok: true; messageId: string; milestone: "d30" | "d7" | "d0" }
    >(
      "sendTestReminderEmail",
      args ?? {},
      "テストメールの送信に失敗しました。時間をおいて再度お試しください。",
    );
  },
};

export function subscribeBillingDoc(
  uid: string,
  onChange: () => void,
): () => void {
  const ref = doc(db, "users", uid, "billing", "status");
  let first = true;
  return onSnapshot(
    ref,
    () => {
      if (first) {
        first = false;
        return;
      }
      onChange();
    },
    () => {
      // Ignore transient listener errors; explicit refresh handles retry.
    },
  );
}

export { AI_DEFAULT_MODELS };
