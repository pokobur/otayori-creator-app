import {
  DEFAULT_BLOCKS,
  MEMO_BLOCKS,
  type CaptionSuggestion,
  type DraftResult,
  type Issue,
  type MemoBlock,
} from "./types";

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

export function effectiveBlock(row: {
  text: string;
  assignedBlock: string | null;
}): {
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

export function formatLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function todayIsoDate(): string {
  return formatLocalIsoDate(new Date());
}

export function resolveItemDate(row: {
  itemDate: string;
  createdAtMs: number;
}): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(row.itemDate)
    ? row.itemDate
    : formatLocalIsoDate(new Date(row.createdAtMs));
}

export function compareByItemDate<
  T extends { id: number; itemDate: string; createdAtMs: number },
>(a: T, b: T): number {
  const da = resolveItemDate(a);
  const db = resolveItemDate(b);
  if (da !== db) return da < db ? -1 : 1;
  return a.id - b.id;
}

export function formatMonthDayLabel(iso: string): string {
  const parts = iso.split("-");
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!m || !d) return iso;
  return `${m}月${d}日`;
}

export function assembleRuleDraft(params: {
  issue: Issue;
  facilityName: string;
  memoRows: {
    id: number;
    text: string;
    itemDate: string;
    createdAtMs: number;
    assignedBlock: string | null;
  }[];
  photoRows: {
    id: number;
    caption: string;
    itemDate: string;
    createdAtMs: number;
  }[];
  templateBlocks?: string[];
}): DraftResult {
  const sortedMemos = [...params.memoRows].sort(compareByItemDate);
  const sortedPhotos = [...params.photoRows].sort(compareByItemDate);
  if (sortedMemos.length === 0 && sortedPhotos.length === 0) {
    throw new Error(
      "素材が0件のため生成できません。先に「素材」タブでメモや写真を追加してください。",
    );
  }
  const memoOrder = new Map(sortedMemos.map((r, idx) => [r.id, idx]));
  const templateBlocks =
    params.templateBlocks && params.templateBlocks.length > 0
      ? params.templateBlocks
      : DEFAULT_BLOCKS.map((b) => b.type);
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
  const classified: Classified[] = sortedMemos.map((r) => {
    const eff = effectiveBlock(r);
    const missing = !hasBlock(eff.block);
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

  const drafts: Record<MemoBlock, string> = {
    main: "",
    notice: "",
    request: "",
    message: "",
  };
  const usedList: DraftResult["usedMemos"] = [];
  const usedCaptions: DraftResult["usedCaptions"] = [];

  const byDraftBlock = (b: MemoBlock) =>
    classified.filter((c) => c.draftBlock === b);

  {
    const paragraphs: string[] = [];
    const facility = params.facilityName.trim();
    const intro = facility
      ? `${params.issue.month}月の${facility}の様子をお届けします。`
      : `${params.issue.month}月のおたよりです。今月の子どもたちの様子をお届けします。`;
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
    const captioned = sortedPhotos.filter((p) => p.caption.trim().length > 0);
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
          block: "photos",
          draftBlock: "main",
        });
      }
    }
    if (group.length > 0 || captioned.length > 0 || sortedPhotos.length > 0) {
      paragraphs.push(
        "来月も、子どもたち一人ひとりの様子を大切にお伝えしていきます。引き続きよろしくお願いいたします。",
      );
      drafts.main = paragraphs.join("\n\n");
    }
  }

  for (const b of ["notice", "request", "message"] as MemoBlock[]) {
    const group = byDraftBlock(b);
    if (group.length === 0) continue;
    if (!hasBlock(b)) continue;
    const paragraphs: string[] = [];
    for (let i = 0; i < group.length; i += 2) {
      const chunk = group.slice(i, i + 2);
      const paragraphNo = paragraphs.length + 1;
      paragraphs.push(chunk.map((m) => sentence(m.text)).join(""));
      for (const m of chunk) usedList.push({ ...m, paragraph: paragraphNo });
    }
    drafts[b] = paragraphs.join("\n\n");
  }

  for (const c of classified) {
    if (!usedList.some((u) => u.id === c.id)) {
      usedList.push({ ...c, paragraph: 0 });
    }
  }
  usedList.sort(
    (a, b) => (memoOrder.get(a.id) ?? 0) - (memoOrder.get(b.id) ?? 0),
  );

  return {
    draft: drafts.main,
    mainDraft: drafts.main,
    noticeDraft: drafts.notice,
    requestDraft: drafts.request,
    messageDraft: drafts.message,
    usedMemos: usedList,
    usedCaptions,
    memoCount: sortedMemos.length,
    photoCount: sortedPhotos.length,
    templateBlocks,
    missingBlocks,
    source: "rule",
    aiProvider: "",
    aiModel: "",
  };
}

export function assembleRuleCaptionSuggestion(params: {
  photo: { id: number; itemDate: string; createdAtMs: number };
  memoRows: {
    id: number;
    text: string;
    itemDate: string;
    createdAtMs: number;
    assignedBlock: string | null;
  }[];
}): CaptionSuggestion {
  const sortedMemos = [...params.memoRows].sort(compareByItemDate);
  const photoDate = resolveItemDate(params.photo);
  const photoDateLabel = formatMonthDayLabel(photoDate);

  const withMeta = sortedMemos.map((m) => ({
    row: m,
    date: resolveItemDate(m),
    block: effectiveBlock(m).block,
  }));
  const photoMs = new Date(`${photoDate}T00:00:00`).getTime();
  const dayDiff = (iso: string) =>
    Math.abs(
      Math.round(
        (new Date(`${iso}T00:00:00`).getTime() - photoMs) / 86_400_000,
      ),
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
      source: "rule",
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
    source: "rule",
    aiProvider: "",
    aiModel: "",
  };
}
