import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, actionFields } from "./sdk";
import { preparePhotoAssets } from "./photoAssets";
import { validateNewIssueInput } from "./issueFormUtils";
import {
ArrowDown,
ArrowLeft,
ArrowUp,
Bold,
Cake,
CalendarDays,
CheckCircle2,
ChevronRight,
Circle,
Download,
Eye,
FileText,
FolderUp,
GripVertical,
Home,
ImagePlus,
LayoutGrid,
LayoutTemplate,
LogOut,
Newspaper,
NotebookPen,
Pencil,
Plus,
Printer,
RotateCcw,
Search,
Settings,
Sparkles,
Star,
Trash2,
Type,
X,
} from "lucide-react";
import { api } from "./api";
import {
  BillingBanner,
  BillingSettingsSection,
  type BillingActions,
} from "./BillingGate";
import { RichTextEditor } from "./RichTextEditor";
import {
  buildRichRuns,
  hasAnyInlineStyles,
  hasFieldInlineStyles,
  splitRichParagraphs,
  type InlineStyleSpan,
  type IssueInlineStyles,
  type RichRun,
  type RichTextFieldKey,
} from "./richText";
import {
  downloadNewsletterPdf,
  downloadNewsletterPng,
  PAGE_PRESET_OPTIONS,
  resolvePageSpec,
  waitForImages,
  type ExportDownloadResult,
  type Orientation,
  type PagePreset,
} from "./exportSheet";
import type {
  BackupPayload,
  BillingSummary,
  Birthday,
  Block,
  CaptionSuggestion,
  DraftResult,
  EventItem,
  Issue,
  Memo,
  Photo,
  Template,
} from "./types";

const FIELDS = actionFields();
type TemplateDraft = {
  templateId: number;
  name: string;
  headerTitle: string;
  theme: "green" | "blue" | "orange" | "pink";
  orientation: Orientation;
  pagePreset: PagePreset;
  customWidthMm: number;
  customHeightMm: number;
  blocks: Block[];
};

const THEMES: Record<string, { main: string; soft: string; label: string }> = {
  green: { main: "#2e7d4f", soft: "#e3f0e7", label: "みどり" },
  blue: { main: "#2f6fb2", soft: "#e2edf8", label: "あお" },
  orange: { main: "#d96f1e", soft: "#fbeadb", label: "オレンジ" },
  pink: { main: "#cf5f86", soft: "#fae6ee", label: "ピンク" },
};

const BLOCK_LABELS: Record<Block["type"], string> = {
  header: "ヘッダー",
  main: "見出し＋メイン文章",
  photos: "写真＋キャプション",
  events: "予定",
  birthdays: "お誕生日",
  notice: "お知らせ",
  request: "お願い・持ち物",
  message: "ひとこと",
  footer: "連絡先フッター",
};

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

function formatIssueName(issue: Issue): string {
  return `${issue.year}年${issue.month}月号${issue.issueLabel ? `（${issue.issueLabel}）` : ""}`;
}

function formatEventDate(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）`;
}

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

type AutoSaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

function SaveStatusBadge({ status }: { status: AutoSaveStatus }) {
  if (status === "idle") return null;
  if (status === "pending") {
    return (
      <span className="text-xs font-bold text-[var(--dim)]" role="status">
        変更あり（まもなく自動保存…）
      </span>
    );
  }
  if (status === "saving") {
    return (
      <span className="text-xs font-bold text-[var(--accent)]" role="status">
        保存中…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent)]" role="status">
        <CheckCircle2 size={14} /> 自動保存済み
      </span>
    );
  }
  return (
    <span className="text-xs font-bold text-[var(--warn)]" role="status">
      保存に失敗しました
    </span>
  );
}

function reorderList<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return items;
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return items;
  next.splice(toIndex, 0, moved);
  return next;
}

function SectionTitle({ children }: { children: string }) {
  return (
    <h2 className="font-display text-base font-bold text-[var(--accent-strong)]">{children}</h2>
  );
}

function EmptyNote({ children }: { children: string }) {
  return (
    <p className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-3 text-sm text-[var(--dim)]">
      {children}
    </p>
  );
}

function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-sm font-medium text-[var(--warn)]">
      {message}
    </p>
  );
}

/* ---------------- Issue creation ---------------- */

function NewIssueForm({
  issues,
  onCreated,
  onOpenExisting,
}: {
  issues: Issue[];
  onCreated: (id: number) => void;
  onOpenExisting: (id: number) => void;
}) {
  const queryClient = useQueryClient();
  const now = new Date();
  const [yearInput, setYearInput] = useState(String(now.getFullYear()));
  const [monthInput, setMonthInput] = useState(String(now.getMonth() + 1));
  const [error, setError] = useState<string | null>(null);
  const [duplicateIssue, setDuplicateIssue] = useState<Issue | null>(null);
  const create = useMutation({
    mutationFn: async (vars: { year: number; month: number }) =>
      api.createIssue(vars),
    onSuccess: async (res) => {
      await queryClient.invalidateQueries({ queryKey: ["issues"] });
      onCreated(res.issue.id);
    },
    onError: (e, vars) => {
      const msg = e instanceof Error ? e.message : "作成できませんでした";
      setError(msg);
      const matched =
        issues.find((i) => i.year === vars.year && i.month === vars.month) ??
        null;
      setDuplicateIssue(matched);
    },
  });
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        setError(null);
        setDuplicateIssue(null);
        const validation = validateNewIssueInput(yearInput, monthInput, issues);
        if (!validation.ok) {
          setError(validation.message);
          setDuplicateIssue(validation.duplicateIssue);
          return;
        }
        create.mutate({ year: validation.year, month: validation.month });
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
          年
          <input
            {...FIELDS.createIssue.year}
            type="number"
            aria-label="年"
            placeholder="例：2026"
            value={yearInput}
            onChange={(e) => {
              setYearInput(e.target.value);
              setError(null);
              setDuplicateIssue(null);
            }}
            className="w-24 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[var(--text)]"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
          月
          <select
            aria-label="月"
            value={monthInput}
            onChange={(e) => {
              setMonthInput(e.target.value);
              setError(null);
              setDuplicateIssue(null);
            }}
            className="w-24 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[var(--text)]"
          >
            <option value="">月を選ぶ</option>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <option key={m} value={String(m)}>
                {m}月
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={create.isPending}
          className="inline-flex items-center gap-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
        >
          <Plus size={16} /> 号を作る
        </button>
      </div>
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]"
        >
          <p className="font-bold leading-relaxed">{error}</p>
          {duplicateIssue && (
            <button
              type="button"
              onClick={() => onOpenExisting(duplicateIssue.id)}
              className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:opacity-95"
            >
              {formatIssueName(duplicateIssue)}を開く <ChevronRight size={14} />
            </button>
          )}
        </div>
      )}
    </form>
  );
}

/* ---------------- Materials: memos & photos ---------------- */

function MemoRow({
  memo,
  onDeleted,
}: {
  memo: Memo;
  onDeleted?: () => void;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(memo.text);
  const [itemDate, setItemDate] = useState(memo.itemDate);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!editing) {
      setText(memo.text);
      setItemDate(memo.itemDate);
    }
  }, [memo.text, memo.itemDate, editing]);
  const update = useMutation({
    mutationFn: async () => api.updateMemo({ id: memo.id, text, itemDate }),
    onSuccess: () => {
      setEditing(false);
      queryClient.invalidateQueries({ queryKey: ["memos"] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : "保存できませんでした"),
  });
  const remove = useMutation({
    mutationFn: async () => api.deleteMemo({ id: memo.id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["memos"] });
      onDeleted?.();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "削除できませんでした"),
  });
  if (editing) {
    return (
      <li className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs font-bold text-[var(--dim)]">
            日付
            <input
              type="date"
              aria-label="メモの日付"
              value={itemDate}
              onChange={(e) => setItemDate(e.target.value)}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]"
            />
          </label>
        </div>
        <textarea
          {...FIELDS.updateMemo.text}
          aria-label="メモの内容"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]"
        />
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            disabled={update.isPending}
            onClick={() => {
              if (!text.trim()) {
                setError("メモが空です。内容を書いてください。");
                return;
              }
              if (!/^\d{4}-\d{2}-\d{2}$/.test(itemDate)) {
                setError("日付を正しく入力してください。");
                return;
              }
              setError(null);
              update.mutate();
            }}
            className="rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-bold text-white disabled:opacity-50"
          >
            保存
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(false);
              setText(memo.text);
              setItemDate(memo.itemDate);
              setError(null);
            }}
            className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]"
          >
            やめる
          </button>
        </div>
        <ErrorNote message={error} />
      </li>
    );
  }
  return (
    <li className="flex items-start gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <span className="mt-0.5 text-[var(--accent)]">・</span>
      <div className="min-w-0 flex-1">
        <span className="mb-1 inline-block rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-bold text-[var(--dim)]">
          {formatEventDate(memo.itemDate)}
        </span>
        <p className="whitespace-pre-wrap text-sm text-[var(--text)]">{memo.text}</p>
      </div>
      <div className="flex shrink-0 gap-1">
        <button
          type="button"
          aria-label="メモを編集"
          onClick={() => setEditing(true)}
          className="rounded-full p-2 text-[var(--dim)]"
        >
          <Pencil size={16} />
        </button>
        {confirmDelete ? (
          <button
            type="button"
            aria-label="メモの削除を確定"
            onClick={() => remove.mutate()}
            className="rounded-full px-2 py-1 text-xs font-bold text-[var(--warn)]"
          >
            削除する
          </button>
        ) : (
          <button
            type="button"
            aria-label="メモを削除"
            onClick={() => setConfirmDelete(true)}
            className="rounded-full p-2 text-[var(--dim)]"
          >
            <Trash2 size={16} />
          </button>
        )}
      </div>
      <ErrorNote message={error} />
    </li>
  );
}

function PhotoCard({
  photo,
  aiReady,
  onDeleted,
}: {
  photo: Photo;
  aiReady: boolean;
  onDeleted?: () => void;
}) {
  const queryClient = useQueryClient();
  const [caption, setCaption] = useState(photo.caption);
  const [itemDate, setItemDate] = useState(photo.itemDate);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<CaptionSuggestion | null>(null);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [editingSuggestion, setEditingSuggestion] = useState(false);
  const [editedSuggestion, setEditedSuggestion] = useState("");
  const [captionSaveStatus, setCaptionSaveStatus] = useState<AutoSaveStatus>("idle");
  const captionTimerRef = useRef<number | null>(null);
  const latestCaptionRef = useRef({ caption: photo.caption, saved: photo.caption });

  useEffect(() => {
    setCaption(photo.caption);
    latestCaptionRef.current = { caption: photo.caption, saved: photo.caption };
    if (photo.caption.trim()) {
      setSuggestion(null);
      setEditingSuggestion(false);
    }
  }, [photo.id, photo.caption]);

  useEffect(() => {
    setItemDate(photo.itemDate);
  }, [photo.itemDate]);

  const save = useMutation({
    mutationFn: async (nextCaption: string) =>
      api.updatePhotoCaption({ id: photo.id, caption: nextCaption }),
    onMutate: () => setCaptionSaveStatus("saving"),
    onSuccess: (_res, nextCaption) => {
      latestCaptionRef.current.saved = nextCaption;
      setCaptionSaveStatus("saved");
      setSuggestion(null);
      setEditingSuggestion(false);
      setSuggestError(null);
      queryClient.invalidateQueries({ queryKey: ["photos"] });
    },
    onError: (e) => {
      setCaptionSaveStatus("error");
      setError(e instanceof Error ? e.message : "保存できませんでした");
    },
  });

  const flushCaption = useCallback(() => {
    if (captionTimerRef.current !== null) {
      window.clearTimeout(captionTimerRef.current);
      captionTimerRef.current = null;
    }
    const { caption: cur, saved } = latestCaptionRef.current;
    if (cur !== saved) {
      latestCaptionRef.current.saved = cur;
      void api
        .updatePhotoCaption({ id: photo.id, caption: cur })
        .then(() => queryClient.invalidateQueries({ queryKey: ["photos"] }))
        .catch(() => undefined);
    }
  }, [photo.id, queryClient]);

  useEffect(() => () => flushCaption(), [flushCaption]);
  const saveDate = useMutation({
    mutationFn: async (nextDate: string) =>
      api.updatePhotoDate({ id: photo.id, itemDate: nextDate }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["photos"] }),
    onError: (e) => setError(e instanceof Error ? e.message : "日付を保存できませんでした"),
  });
  const suggest = useMutation({
    mutationFn: async (mode: "rule" | "ai") =>
      api.suggestPhotoCaption({ photoId: photo.id, mode }),
    onSuccess: (res) => {
      setSuggestion(res);
      setEditedSuggestion(res.suggestion);
      setEditingSuggestion(false);
      setSuggestError(null);
    },
    onError: (e) =>
      setSuggestError(
        e instanceof Error ? e.message : "キャプション案を作れませんでした",
      ),
  });
  const remove = useMutation({
    mutationFn: async () => api.deletePhoto({ id: photo.id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["photos"] });
      onDeleted?.();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "削除できませんでした"),
  });

  const acceptCaption = (value: string) => {
    if (captionTimerRef.current !== null) {
      window.clearTimeout(captionTimerRef.current);
      captionTimerRef.current = null;
    }
    setError(null);
    setCaption(value);
    latestCaptionRef.current.caption = value;
    save.mutate(value);
  };

  const canSuggest = !photo.caption.trim() && !caption.trim();

  return (
    <figure className="overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
      <img
        src={photo.thumbUrl || photo.url}
        alt={photo.caption || "おたより用の写真"}
        loading="lazy"
        decoding="async"
        className="aspect-[4/3] w-full object-cover"
      />
      <figcaption className="flex flex-col gap-2 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-bold text-[var(--dim)]">
            <span className="shrink-0">日付</span>
            <input
              type="date"
              aria-label="写真の日付"
              value={itemDate}
              disabled={saveDate.isPending}
              onChange={(e) => {
                const next = e.target.value;
                setItemDate(next);
                if (/^\d{4}-\d{2}-\d{2}$/.test(next)) {
                  setError(null);
                  saveDate.mutate(next);
                }
              }}
              className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-1 text-xs font-normal text-[var(--text)]"
            />
          </label>
          <span className="shrink-0 text-[11px] text-[var(--dim)]">
            {formatEventDate(itemDate)}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <input
            {...FIELDS.updatePhotoCaption.caption}
            aria-label="写真の一言キャプション"
            value={caption}
            onChange={(e) => {
              const nextVal = e.target.value;
              setCaption(nextVal);
              latestCaptionRef.current.caption = nextVal;
              if (captionTimerRef.current !== null) {
                window.clearTimeout(captionTimerRef.current);
              }
              setCaptionSaveStatus("pending");
              captionTimerRef.current = window.setTimeout(() => {
                captionTimerRef.current = null;
                if (latestCaptionRef.current.caption !== latestCaptionRef.current.saved) {
                  setError(null);
                  save.mutate(latestCaptionRef.current.caption);
                } else {
                  setCaptionSaveStatus("saved");
                }
              }, 700);
            }}
            onBlur={() => {
              if (captionTimerRef.current !== null) {
                window.clearTimeout(captionTimerRef.current);
                captionTimerRef.current = null;
              }
              if (caption !== latestCaptionRef.current.saved) {
                setError(null);
                save.mutate(caption);
              }
            }}
            placeholder="一言キャプション"
            className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]"
          />
          {confirmDelete ? (
            <button
              type="button"
              aria-label="写真の削除を確定"
              onClick={() => remove.mutate()}
              className="shrink-0 px-2 py-1 text-xs font-bold text-[var(--warn)]"
            >
              削除する
            </button>
          ) : (
            <button
              type="button"
              aria-label="写真を削除"
              onClick={() => setConfirmDelete(true)}
              className="shrink-0 rounded-full p-2 text-[var(--dim)]"
            >
              <Trash2 size={16} />
            </button>
          )}
        </div>
        {canSuggest && (
          <div className="flex flex-col gap-2 rounded-[var(--radius)] bg-[var(--surface-alt)] p-2">
            {!suggestion ? (
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={suggest.isPending}
                  onClick={() => {
                    setSuggestError(null);
                    suggest.mutate("rule");
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)] bg-[var(--surface)] px-2.5 py-1 text-xs font-bold text-[var(--accent)] disabled:opacity-50"
                >
                  <Sparkles size={13} />
                  {suggest.isPending ? "作成中…" : "キャプション案を見る"}
                </button>
                {aiReady && (
                  <button
                    type="button"
                    disabled={suggest.isPending}
                    onClick={() => {
                      setSuggestError(null);
                      suggest.mutate("ai");
                    }}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-1 text-xs font-bold text-white disabled:opacity-50"
                  >
                    <Sparkles size={13} /> AIで案を見る
                  </button>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="text-[11px] font-bold text-[var(--accent)]">
                  {suggestion.source === "ai"
                    ? `AIのキャプション案（${suggestion.aiProvider === "openai" ? "OpenAI" : "Gemini"}）`
                    : "ルールベースのキャプション案"}
                </p>
                {editingSuggestion ? (
                  <div className="flex flex-col gap-1.5">
                    <input
                      {...FIELDS.updatePhotoCaption.caption}
                      aria-label="キャプション案を編集"
                      value={editedSuggestion}
                      onChange={(e) => setEditedSuggestion(e.target.value)}
                      className="w-full rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)]"
                    />
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={save.isPending}
                        onClick={() => acceptCaption(editedSuggestion)}
                        className="rounded-full bg-[var(--accent)] px-2.5 py-1 text-xs font-bold text-white disabled:opacity-50"
                      >
                        この内容で採用
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingSuggestion(false)}
                        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text)]"
                      >
                        やめる
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="rounded bg-[var(--surface)] px-2 py-1.5 text-xs font-bold text-[var(--text)]">
                      {suggestion.suggestion}
                    </p>
                    <p className="text-[11px] leading-relaxed text-[var(--dim)]">
                      根拠：{suggestion.reason}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={save.isPending}
                        onClick={() => acceptCaption(suggestion.suggestion)}
                        className="rounded-full bg-[var(--accent)] px-2.5 py-1 text-xs font-bold text-white disabled:opacity-50"
                      >
                        採用
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditedSuggestion(suggestion.suggestion);
                          setEditingSuggestion(true);
                        }}
                        className="rounded-full border border-[var(--accent)] bg-[var(--surface)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]"
                      >
                        編集して採用
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSuggestion(null);
                          setEditingSuggestion(false);
                          setSuggestError(null);
                        }}
                        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--dim)]"
                      >
                        不採用
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {suggestError && (
              <div className="flex flex-col gap-1">
                <p role="alert" className="text-xs font-medium text-[var(--warn)]">
                  {suggestError}
                </p>
                <button
                  type="button"
                  disabled={suggest.isPending}
                  onClick={() => {
                    setSuggestError(null);
                    suggest.mutate("rule");
                  }}
                  className="self-start rounded-full border border-[var(--accent)] bg-[var(--surface)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]"
                >
                  ルールベースで案を見る
                </button>
              </div>
            )}
          </div>
        )}
        {captionSaveStatus !== "idle" && (
          <div className="flex justify-end">
            <SaveStatusBadge status={captionSaveStatus} />
          </div>
        )}
        <ErrorNote message={error} />
      </figcaption>
    </figure>
  );
}

function MaterialsTab({
  issue,
  usePhotos,
  onGoDraft,
}: {
  issue: Issue;
  usePhotos: boolean;
  onGoDraft?: () => void;
}) {
  const queryClient = useQueryClient();
  const [memoText, setMemoText] = useState("");
  const [memoDate, setMemoDate] = useState(todayIsoDate);
  const [memoError, setMemoError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [deletedNotice, setDeletedNotice] = useState<{
    kind: "memo" | "photo";
    seq: number;
  } | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDeletedNotice(null);
  }, [issue.id]);

  const memos = useQuery({
    queryKey: ["memos", issue.id],
    queryFn: () => api.listMemos({ issueId: issue.id }),
  });
  const photos = useQuery({
    queryKey: ["photos", issue.id],
    queryFn: () => api.listPhotos({ issueId: issue.id }),
    enabled: usePhotos,
  });
  const aiSettings = useQuery({
    queryKey: ["aiSettings"],
    queryFn: () => api.getAiSettings({}),
    enabled: usePhotos,
  });
  const aiReady = aiSettings.data?.hasKey ?? false;

  const addMemo = useMutation({
    mutationFn: async () =>
      api.addMemo({ issueId: issue.id, text: memoText, itemDate: memoDate }),
    onSuccess: () => {
      setMemoText("");
      setMemoDate(todayIsoDate());
      queryClient.invalidateQueries({ queryKey: ["memos", issue.id] });
    },
    onError: (e) => setMemoError(e instanceof Error ? e.message : "追加できませんでした"),
  });

  const uploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setPhotoError(null);
    try {
      const date = todayIsoDate();
      for (const file of Array.from(files)) {
        const prepared = await preparePhotoAssets(file);
        await api.addPhoto({
          issueId: issue.id,
          dataBase64: prepared.dataBase64,
          mimeType: prepared.mimeType,
          ...(prepared.thumbBase64
            ? {
                thumbBase64: prepared.thumbBase64,
                thumbMimeType: prepared.thumbMimeType,
              }
            : {}),
          caption: "",
          itemDate: date,
        });
      }
      queryClient.invalidateQueries({ queryKey: ["photos", issue.id] });
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : "写真を追加できませんでした");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <SectionTitle>出来事メモ</SectionTitle>
        <form
          className="flex flex-col gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!memoText.trim()) {
              setMemoError("メモが空です。出来事を一言書いてください。");
              return;
            }
            if (!/^\d{4}-\d{2}-\d{2}$/.test(memoDate)) {
              setMemoError("日付を正しく入力してください。");
              return;
            }
            setMemoError(null);
            addMemo.mutate();
          }}
        >
          <textarea
            {...FIELDS.addMemo.text}
            aria-label="新しいメモ"
            value={memoText}
            onChange={(e) => setMemoText(e.target.value)}
            rows={2}
            placeholder="例：公園で落ち葉を集めて、大きな山を作った"
            className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs font-bold text-[var(--dim)]">
              日付
              <input
                type="date"
                aria-label="新しいメモの日付"
                value={memoDate}
                onChange={(e) => setMemoDate(e.target.value)}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm font-normal text-[var(--text)]"
              />
            </label>
            <button
              type="submit"
              disabled={addMemo.isPending}
              className="inline-flex items-center gap-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
            >
              <Plus size={16} /> メモを追加
            </button>
          </div>
          <ErrorNote message={memoError} />
        </form>
        {deletedNotice?.kind === "memo" && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warn)]/40 bg-[var(--apricot-soft)] px-3.5 py-2.5 text-xs text-[var(--text)]"
          >
            <p className="leading-relaxed">
              <span className="font-bold">メモを削除しました。</span>
              保存済みの本文には、削除した素材の内容が残っている可能性があります。本文を確認してください。
            </p>
            <div className="flex items-center gap-2">
              {onGoDraft && (
                <button
                  type="button"
                  onClick={onGoDraft}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3 py-1 font-bold text-white"
                >
                  本文を確認する <ChevronRight size={13} />
                </button>
              )}
              <button
                type="button"
                aria-label="案内を閉じる"
                onClick={() => setDeletedNotice(null)}
                className="rounded-full p-1 text-[var(--dim)] hover:bg-black/5"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}
        {memos.isPending ? (
          <p className="text-sm text-[var(--dim)]">読み込み中…</p>
        ) : memos.data && memos.data.memos.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {memos.data.memos.map((m) => (
              <MemoRow
                key={m.id}
                memo={m}
                onDeleted={() =>
                  setDeletedNotice((prev) => ({
                    kind: "memo",
                    seq: (prev?.seq ?? 0) + 1,
                  }))
                }
              />
            ))}
          </ul>
        ) : (
          <EmptyNote>
            まだメモがありません。月の間の出来事を、思いついたときに一言ずつ放り込んでおくと、月末の下書き作りが楽になります。
          </EmptyNote>
        )}
      </section>

      {usePhotos && (
        <section className="flex flex-col gap-3">
          <SectionTitle>写真</SectionTitle>
          <div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              aria-label="写真を選ぶ"
              className="hidden"
              onChange={(e) => void uploadFiles(e.target.files)}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-[var(--radius)] border border-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
            >
              <ImagePlus size={16} /> {uploading ? "追加中…" : "写真を追加"}
            </button>
          </div>
          <ErrorNote message={photoError} />
          {deletedNotice?.kind === "photo" && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warn)]/40 bg-[var(--apricot-soft)] px-3.5 py-2.5 text-xs text-[var(--text)]"
            >
              <p className="leading-relaxed">
                <span className="font-bold">写真を削除しました。</span>
                保存済みの本文には、削除した素材の内容が残っている可能性があります。本文を確認してください。
              </p>
              <div className="flex items-center gap-2">
                {onGoDraft && (
                  <button
                    type="button"
                    onClick={onGoDraft}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3 py-1 font-bold text-white"
                  >
                    本文を確認する <ChevronRight size={13} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="案内を閉じる"
                  onClick={() => setDeletedNotice(null)}
                  className="rounded-full p-1 text-[var(--dim)] hover:bg-black/5"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}
          {photos.isPending ? (
            <p className="text-sm text-[var(--dim)]">読み込み中…</p>
          ) : photos.data && photos.data.photos.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 min-[520px]:grid-cols-2 sm:grid-cols-3">
              {photos.data.photos.map((p) => (
                <PhotoCard
                  key={p.id}
                  photo={p}
                  aiReady={aiReady}
                  onDeleted={() =>
                    setDeletedNotice((prev) => ({
                      kind: "photo",
                      seq: (prev?.seq ?? 0) + 1,
                    }))
                  }
                />
              ))}
            </div>
          ) : (
            <EmptyNote>
              まだ写真がありません。活動の様子の写真に一言キャプションを付けておくと、そのままおたよりに載ります。
            </EmptyNote>
          )}
        </section>
      )}
    </div>
  );
}

/* ---------------- Draft / main text ---------------- */

const MEMO_BLOCK_LABELS: Record<"main" | "notice" | "request" | "message", string> = {
  main: "本文",
  notice: "お知らせ",
  request: "お願い・持ち物",
  message: "ひとこと",
};
type MemoBlockKey = keyof typeof MEMO_BLOCK_LABELS;
const MEMO_BLOCK_KEYS = Object.keys(MEMO_BLOCK_LABELS) as MemoBlockKey[];

function DraftTab({
  issue,
  templates,
  usePhotos,
  onGoMaterials,
}: {
  issue: Issue;
  templates: Template[];
  usePhotos: boolean;
  onGoMaterials: () => void;
}) {
  const queryClient = useQueryClient();
  const [heading, setHeading] = useState(issue.heading);
  const [mainText, setMainText] = useState(issue.mainText);
  const [noticeText, setNoticeText] = useState(issue.noticeText);
  const [requestText, setRequestText] = useState(issue.requestText);
  const [messageText, setMessageText] = useState(issue.messageText);
  const [inlineStyles, setInlineStyles] = useState<IssueInlineStyles>(
    issue.inlineStyles ?? {},
  );
  const [draft, setDraft] = useState<DraftResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [confirmBlock, setConfirmBlock] = useState<MemoBlockKey | null>(null);
  const [blockError, setBlockError] = useState<string | null>(null);
  const [draftSaveStatus, setDraftSaveStatus] = useState<AutoSaveStatus>("idle");
  const draftDirtyRef = useRef(false);
  const draftTimerRef = useRef<number | null>(null);
  const draftMountedRef = useRef(true);
  const draftSaveSeqRef = useRef(0);
  const latestDraftRef = useRef({
    issueId: issue.id,
    heading: issue.heading,
    mainText: issue.mainText,
    noticeText: issue.noticeText,
    requestText: issue.requestText,
    messageText: issue.messageText,
    inlineStyles: issue.inlineStyles ?? ({} as IssueInlineStyles),
  });

  useEffect(() => {
    draftMountedRef.current = true;
    return () => {
      draftMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    setHeading(issue.heading);
    setMainText(issue.mainText);
    setNoticeText(issue.noticeText);
    setRequestText(issue.requestText);
    setMessageText(issue.messageText);
    setInlineStyles(issue.inlineStyles ?? {});
    latestDraftRef.current = {
      issueId: issue.id,
      heading: issue.heading,
      mainText: issue.mainText,
      noticeText: issue.noticeText,
      requestText: issue.requestText,
      messageText: issue.messageText,
      inlineStyles: issue.inlineStyles ?? {},
    };
    draftDirtyRef.current = false;
    setDraftSaveStatus("idle");
    setDraft(null);
    setSavedNote(null);
    setConfirmBlock(null);
    setAiError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issue.id]);

  const template =
    templates.find((t) => t.id === issue.templateId) ?? templates[0] ?? null;
  const templateTypes: string[] = template
    ? template.blocks.map((b) => b.type)
    : ["header", "main", "notice", "photos", "events", "birthdays", "request", "message", "footer"];
  const inTemplate = (b: MemoBlockKey) => templateTypes.includes(b);

  const memos = useQuery({
    queryKey: ["memos", issue.id],
    queryFn: () => api.listMemos({ issueId: issue.id }),
  });
  const photos = useQuery({
    queryKey: ["photos", issue.id],
    queryFn: () => api.listPhotos({ issueId: issue.id }),
    enabled: usePhotos,
  });
  const materialsLoading = memos.isPending || (usePhotos && photos.isPending);
  const memoCount = memos.data?.memos.length ?? 0;
  const photoCount = usePhotos ? (photos.data?.photos.length ?? 0) : 0;
  const hasNoMaterials = !materialsLoading && memoCount === 0 && photoCount === 0;
  useEffect(() => {
    if (hasNoMaterials) setDraft(null);
  }, [hasNoMaterials]);
  const setBlock = useMutation({
    mutationFn: async (v: { id: number; block: MemoBlockKey | null }) =>
      api.setMemoBlock({ id: v.id, block: v.block }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["memos", issue.id] });
      setDraft(null);
    },
    onError: (e) =>
      setBlockError(e instanceof Error ? e.message : "振り分けを保存できませんでした"),
  });

  const build = useMutation({
    mutationFn: async () => api.buildDraft({ issueId: issue.id }),
    onSuccess: (res) => {
      setDraft(res);
      setConfirmBlock(null);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "下書きを作れませんでした"),
  });
  const aiSettings = useQuery({
    queryKey: ["aiSettings"],
    queryFn: () => api.getAiSettings({}),
  });
  const aiReady = aiSettings.data?.hasKey ?? false;
  const [aiError, setAiError] = useState<string | null>(null);
  const buildAi = useMutation({
    mutationFn: async () => api.buildAiDraft({ issueId: issue.id }),
    onSuccess: (res) => {
      setDraft(res);
      setConfirmBlock(null);
      setAiError(null);
    },
    onError: (e) =>
      setAiError(e instanceof Error ? e.message : "AIで下書きを作れませんでした"),
  });
  const save = useMutation({
    mutationFn: async (snap: typeof latestDraftRef.current) =>
      api.updateIssue({
        id: snap.issueId,
        heading: snap.heading,
        mainText: snap.mainText,
        noticeText: snap.noticeText,
        requestText: snap.requestText,
        messageText: snap.messageText,
        inlineStyles: snap.inlineStyles,
      }),
    onMutate: () => {
      if (draftMountedRef.current) setDraftSaveStatus("saving");
    },
    onSuccess: (_res, snap) => {
      queryClient.invalidateQueries({ queryKey: ["issues"] });
      if (!draftMountedRef.current) return;
      const cur = latestDraftRef.current;
      const unchangedSinceSnap =
        cur.issueId === snap.issueId &&
        cur.heading === snap.heading &&
        cur.mainText === snap.mainText &&
        cur.noticeText === snap.noticeText &&
        cur.requestText === snap.requestText &&
        cur.messageText === snap.messageText &&
        JSON.stringify(cur.inlineStyles) === JSON.stringify(snap.inlineStyles);
      if (unchangedSinceSnap) {
        draftDirtyRef.current = false;
        setDraftSaveStatus("saved");
        setSavedNote("保存しました。完成形タブで確認できます。");
      }
    },
    onError: (e) => {
      if (!draftMountedRef.current) return;
      setDraftSaveStatus("error");
      setError(e instanceof Error ? e.message : "保存できませんでした");
    },
  });

  const flushDraftSave = useCallback(() => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (!draftDirtyRef.current) return;
    const snap = { ...latestDraftRef.current };
    draftDirtyRef.current = false;
    void api
      .updateIssue({
        id: snap.issueId,
        heading: snap.heading,
        mainText: snap.mainText,
        noticeText: snap.noticeText,
        requestText: snap.requestText,
        messageText: snap.messageText,
        inlineStyles: snap.inlineStyles,
      })
      .then(() => queryClient.invalidateQueries({ queryKey: ["issues"] }))
      .catch(() => undefined);
  }, [queryClient]);

  useEffect(() => () => flushDraftSave(), [flushDraftSave]);

  const scheduleDraftSave = (immediate = false) => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    draftDirtyRef.current = true;
    draftSaveSeqRef.current += 1;
    setSavedNote(null);
    setError(null);
    if (immediate) {
      save.mutate({ ...latestDraftRef.current });
      return;
    }
    setDraftSaveStatus("pending");
    draftTimerRef.current = window.setTimeout(() => {
      draftTimerRef.current = null;
      if (draftDirtyRef.current) {
        save.mutate({ ...latestDraftRef.current });
      }
    }, 800);
  };

  const blockKeyToField = (b: MemoBlockKey): RichTextFieldKey =>
    b === "main"
      ? "mainText"
      : b === "notice"
        ? "noticeText"
        : b === "request"
          ? "requestText"
          : "messageText";

  const fieldOf = (b: MemoBlockKey): string =>
    b === "main" ? mainText : b === "notice" ? noticeText : b === "request" ? requestText : messageText;

  const updateFieldWithSpans = (
    fieldKey: RichTextFieldKey,
    nextText: string,
    nextSpans: InlineStyleSpan[],
    immediate = false,
  ) => {
    if (fieldKey === "heading") {
      setHeading(nextText);
      latestDraftRef.current.heading = nextText;
    } else if (fieldKey === "mainText") {
      setMainText(nextText);
      latestDraftRef.current.mainText = nextText;
    } else if (fieldKey === "noticeText") {
      setNoticeText(nextText);
      latestDraftRef.current.noticeText = nextText;
    } else if (fieldKey === "requestText") {
      setRequestText(nextText);
      latestDraftRef.current.requestText = nextText;
    } else {
      setMessageText(nextText);
      latestDraftRef.current.messageText = nextText;
    }
    const nextStyles: IssueInlineStyles = {
      ...latestDraftRef.current.inlineStyles,
    };
    if (nextSpans.length > 0) {
      nextStyles[fieldKey] = nextSpans;
    } else {
      delete nextStyles[fieldKey];
    }
    setInlineStyles(nextStyles);
    latestDraftRef.current.inlineStyles = nextStyles;
    scheduleDraftSave(immediate);
  };

  const draftOf = (b: MemoBlockKey): string => {
    if (!draft) return "";
    return b === "main"
      ? draft.mainDraft
      : b === "notice"
        ? draft.noticeDraft
        : b === "request"
          ? draft.requestDraft
          : draft.messageDraft;
  };
  const applyDraft = (b: MemoBlockKey, mode: "replace" | "append") => {
    const text = draftOf(b);
    if (!text) return;
    const fk = blockKeyToField(b);
    const cur = fieldOf(b);
    if (mode === "append" && cur.trim()) {
      updateFieldWithSpans(
        fk,
        `${cur.trimEnd()}\n\n${text}`,
        latestDraftRef.current.inlineStyles[fk] ?? [],
        true,
      );
    } else {
      updateFieldWithSpans(fk, text, [], true);
    }
    setConfirmBlock(null);
  };
  const onApplyClick = (b: MemoBlockKey) => {
    if (fieldOf(b).trim() || hasFieldInlineStyles(inlineStyles, blockKeyToField(b))) {
      setConfirmBlock(b);
    } else {
      applyDraft(b, "replace");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <SectionTitle>素材の振り分け（自動振り分け・目安）</SectionTitle>
        <p className="text-sm leading-relaxed text-[var(--dim)]">
          溜めたメモを、キーワードと文面パターンによるルールで「本文／お知らせ／お願い・持ち物／ひとこと」に振り分ける目安です。判定が違うときはプルダウンで変えてください。変更は保存され、次回のたたき台にも反映されます（手動で変えた振り分けは、AIでたたき台を作るときも上書きされません）。写真のキャプションは、そのまま写真のキャプションとして残ります（本文のたたき台でも紹介されます）。
        </p>
        <ErrorNote message={blockError} />
        {memos.isPending ? (
          <p className="text-sm text-[var(--dim)]">読み込み中…</p>
        ) : memos.data && memos.data.memos.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {memos.data.memos.map((m) => {
              const eff = m.effectiveBlock as MemoBlockKey;
              const missing = !inTemplate(eff);
              return (
                <li
                  key={m.id}
                  className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3"
                >
                  <span className="inline-block self-start rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-bold text-[var(--dim)]">
                    {formatEventDate(m.itemDate)}
                  </span>
                  <p className="whitespace-pre-wrap text-sm text-[var(--text)]">・{m.text}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1 text-xs font-bold text-[var(--dim)]">
                      振り分け先
                      <select
                        aria-label={`メモ「${m.text}」の振り分け先`}
                        value={eff}
                        disabled={setBlock.isPending}
                        onChange={(e) => {
                          setBlockError(null);
                          const v = e.target.value;
                          if (v === "auto") {
                            setBlock.mutate({ id: m.id, block: null });
                          } else {
                            const chosen = v as MemoBlockKey;
                            setBlock.mutate({
                              id: m.id,
                              block: chosen === (m.autoBlock as MemoBlockKey) ? null : chosen,
                            });
                          }
                        }}
                        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm font-bold text-[var(--text)]"
                      >
                        {MEMO_BLOCK_KEYS.map((k) => (
                          <option key={k} value={k}>
                            {MEMO_BLOCK_LABELS[k]}
                            {k === (m.autoBlock as MemoBlockKey) && !m.isManual ? "（自動）" : ""}
                          </option>
                        ))}
                        {m.isManual && <option value="auto">自動判定に戻す</option>}
                      </select>
                    </label>
                    {m.isManual ? (
                      <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">
                        手動で変更済み
                      </span>
                    ) : (
                      <span className="text-xs text-[var(--dim)]">{m.classifyReason}</span>
                    )}
                  </div>
                  {missing && (
                    <p className="rounded bg-[var(--surface-alt)] px-2 py-1.5 text-xs font-bold text-[var(--warn)]">
                      テンプレートにこのブロック（{MEMO_BLOCK_LABELS[eff]}）がありません。たたき台では本文へ寄せます。
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyNote>
            まだメモがありません。「素材」タブで出来事や連絡事項を一言ずつ溜めておくと、ここで振り分けを確認できます。
          </EmptyNote>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle>ブロックごとのたたき台</SectionTitle>
        <p className="text-sm text-[var(--dim)]">
          振り分けに沿って、ブロックごとの下書きを一括で作ります。自動では確定しません。各ブロックの下書きを下の文章欄に反映して、直してから保存してください。欄に文章がすでにある場合は、黙って上書きせず「追記／置き換え」を選べます。
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {aiReady && (
            <button
              type="button"
              disabled={buildAi.isPending || build.isPending || hasNoMaterials}
              onClick={() => {
                setError(null);
                setAiError(null);
                buildAi.mutate();
              }}
              className="inline-flex items-center gap-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
            >
              <Sparkles size={16} /> {buildAi.isPending ? "AIで生成中…" : "AIでたたき台を作る"}
            </button>
          )}
          <button
            type="button"
            disabled={build.isPending || buildAi.isPending || hasNoMaterials}
            onClick={() => {
              setError(null);
              build.mutate();
            }}
            className={
              aiReady
                ? "inline-flex items-center gap-1 rounded-[var(--radius)] border border-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
                : "inline-flex items-center gap-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
            }
          >
            <Sparkles size={16} /> {build.isPending ? "組み立て中…" : aiReady ? "ルールで作る" : "たたき台を作る"}
          </button>
        </div>
        {hasNoMaterials && (
          <div
            role="status"
            className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--warn)] bg-[var(--surface-alt)] px-3 py-3"
          >
            <p className="text-sm font-bold text-[var(--warn)]">
              素材が0件のため生成できません。先に「素材」タブでメモや写真を追加してください。
            </p>
            <div>
              <button
                type="button"
                onClick={onGoMaterials}
                className="inline-flex items-center gap-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white"
              >
                <NotebookPen size={16} /> 「素材」タブへ進む
              </button>
            </div>
          </div>
        )}
        {aiReady ? (
          <p className="text-sm text-[var(--dim)]">
            「AIでたたき台を作る」では、この号の素材メモと写真キャプションだけを、設定中のAIサービス（{aiSettings.data?.provider === "openai" ? "OpenAI" : "Gemini"}／{aiSettings.data?.model}）へ送り、振り分けと文章の言い換え・整文をしてもらいます。誕生日名簿などの固定データや、写真の画像そのものは送りません。
          </p>
        ) : (
          <p className="text-sm text-[var(--dim)]">
            いまはルールベース（組み立て）で作ります。AIに振り分けと文章の言い換え・整文をしてもらうには、「設定」画面の「AI設定」でAPIキーを保存してください。
          </p>
        )}
        {aiError && (
          <div role="alert" className="flex flex-col gap-2 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-3">
            <p className="text-sm font-bold text-[var(--warn)]">AIでたたき台を作れませんでした：{aiError}</p>
            <div>
              <button
                type="button"
                disabled={build.isPending}
                onClick={() => {
                  setError(null);
                  build.mutate();
                }}
                className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
              >
                ルールベースでたたき台を作る
              </button>
            </div>
          </div>
        )}
        {draft && (
          <p className="text-sm font-bold text-[var(--text)]">
            {draft.source === "ai"
              ? `この下書きはAIで生成しました（${draft.aiProvider === "openai" ? "OpenAI" : "Gemini"}／${draft.aiModel}）`
              : "この下書きはルールベース（組み立て）で生成しました"}
          </p>
        )}
        {hasAnyInlineStyles(inlineStyles) && (
          <p
            role="note"
            className="rounded-[var(--radius)] border border-[var(--warn)]/40 bg-[var(--surface-alt)] px-3 py-2 text-xs font-bold leading-relaxed text-[var(--warn)]"
          >
            本文等に部分装飾が設定されています。下書きを「置き換える」で反映すると、その欄の文章と一緒に既存の部分装飾も消えます（「追記する」を選べば既存の装飾は保持されます）。
          </p>
        )}
        {draft && draft.missingBlocks.length > 0 && (
          <p role="alert" className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2 text-sm font-bold text-[var(--warn)]">
            テンプレートに無いブロック（{draft.missingBlocks.map((b) => MEMO_BLOCK_LABELS[b as MemoBlockKey]).join("・")}）向けのメモは、そのブロックの下書きとしては出さず、本文のたたき台へ寄せました。テンプレートにブロックを追加すると、その枠向けに作れます。
          </p>
        )}
        {draft &&
          MEMO_BLOCK_KEYS.map((b) => {
            const text = draftOf(b);
            const used = draft.usedMemos.filter((u) => u.draftBlock === b);
            const captions = b === "main" ? draft.usedCaptions : [];
            const missingTemplate = !inTemplate(b);
            return (
              <div
                key={b}
                className="flex flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3"
              >
                <p className="font-display text-sm font-bold text-[var(--text)]">
                  {MEMO_BLOCK_LABELS[b]}の下書き
                  {missingTemplate && (
                    <span className="ml-2 text-xs font-bold text-[var(--warn)]">
                      テンプレートにこのブロックがありません
                    </span>
                  )}
                </p>
                {text ? (
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--text)]">{text}</p>
                ) : (
                  <p className="text-sm text-[var(--dim)]">
                    {missingTemplate
                      ? "テンプレートに無いため、このブロック向けの下書きは作っていません。"
                      : "このブロック向けの素材はありませんでした。"}
                  </p>
                )}
                {(used.length > 0 || captions.length > 0) && (
                  <div className="rounded-[var(--radius)] bg-[var(--surface-alt)] p-3 text-sm text-[var(--dim)]">
                    <p className="mb-1 font-bold text-[var(--text)]">使われた素材（根拠）</p>
                    <ul className="flex flex-col gap-1">
                      {used.map((u) => (
                        <li key={`memo-${u.id}`}>
                          メモ「{u.text}」→ {MEMO_BLOCK_LABELS[b]} {u.paragraph > 0 ? `${u.paragraph}段落目` : ""}
                          {u.block !== u.draftBlock
                            ? `（元の振り分け：${MEMO_BLOCK_LABELS[u.block as MemoBlockKey]}／テンプレートに無いため本文へ）`
                            : ""}
                          <span className="block text-xs">判定：{u.reason}</span>
                        </li>
                      ))}
                      {captions.map((c) => (
                        <li key={`cap-${c.id}`}>
                          キャプション「{c.caption}」→ 本文 {c.paragraph}段落目（写真キャプションとして保持）
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {text && !missingTemplate && (
                  <div className="flex flex-col gap-2">
                    {confirmBlock === b ? (
                      <div className="rounded-[var(--radius)] border border-[var(--warn)] p-3">
                        <p className="text-sm font-bold text-[var(--text)]">
                          {MEMO_BLOCK_LABELS[b]}欄にはすでに文章があります。どう反映しますか？
                        </p>
                        {hasFieldInlineStyles(inlineStyles, blockKeyToField(b)) && (
                          <p className="mt-1 text-xs font-bold text-[var(--warn)]">
                            ※この欄には部分装飾が設定されています。「置き換える」を選ぶと既存の部分装飾も消えます（「追記する」を選ぶと既存装飾は残ります）。
                          </p>
                        )}
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => applyDraft(b, "append")}
                            className="rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-bold text-white"
                          >
                            追記する
                          </button>
                          <button
                            type="button"
                            onClick={() => applyDraft(b, "replace")}
                            className="rounded-[var(--radius)] border border-[var(--warn)] px-3 py-1.5 text-sm font-bold text-[var(--warn)]"
                          >
                            {hasFieldInlineStyles(inlineStyles, blockKeyToField(b))
                              ? "置き換える（文章と装飾が消えます）"
                              : "置き換える（今の文章は消えます）"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmBlock(null)}
                            className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]"
                          >
                            やめる
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <button
                          type="button"
                          onClick={() => onApplyClick(b)}
                          className="rounded-[var(--radius)] border border-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--accent)]"
                        >
                          この下書きを{MEMO_BLOCK_LABELS[b]}欄に入れる
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        {draft && (
          <p className="text-sm text-[var(--dim)]">
            素材：メモ{draft.memoCount}件・写真{draft.photoCount}枚
          </p>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <SectionTitle>見出しと本文（範囲選択で部分装飾）</SectionTitle>
        <RichTextEditor
          label="メイン文章の見出し"
          ariaLabel="メイン文章の見出し"
          placeholder="例：1月の保育について"
          value={heading}
          spans={inlineStyles.heading ?? []}
          multiline={false}
          maxLength={FIELDS.updateIssue.heading.maxLength ?? 80}
          onChange={(nextText, nextSpans) =>
            updateFieldWithSpans("heading", nextText, nextSpans)
          }
        />
        <RichTextEditor
          label="本文"
          ariaLabel="本文"
          placeholder="ここにメイン文章を書きます。上のたたき台を入れるところから始めるのがおすすめです。"
          value={mainText}
          spans={inlineStyles.mainText ?? []}
          multiline
          minRows={10}
          maxLength={FIELDS.updateIssue.mainText.maxLength ?? 20000}
          alwaysShowToolbar
          onChange={(nextText, nextSpans) =>
            updateFieldWithSpans("mainText", nextText, nextSpans)
          }
        />
        <p className="text-sm text-[var(--dim)]">
          テンプレートに「お知らせ」「お願い・持ち物」「ひとこと」ブロックを置くと、ここで書いた文章や部分装飾がそれぞれの枠に入ります。
        </p>
        <RichTextEditor
          label="お知らせ文（目立つ枠で表示されます）"
          ariaLabel="お知らせ文"
          placeholder="例：来月から利用時間が変わります。詳しくは配布プリントをご覧ください。"
          value={noticeText}
          spans={inlineStyles.noticeText ?? []}
          multiline
          minRows={3}
          maxLength={FIELDS.updateIssue.noticeText.maxLength ?? 5000}
          onChange={(nextText, nextSpans) =>
            updateFieldWithSpans("noticeText", nextText, nextSpans)
          }
        />
        <RichTextEditor
          label="お願い・持ち物"
          ariaLabel="お願い・持ち物の文"
          placeholder="例：水筒と着替えを毎日持たせてください。申込書の締切は15日です。"
          value={requestText}
          spans={inlineStyles.requestText ?? []}
          multiline
          minRows={3}
          maxLength={FIELDS.updateIssue.requestText.maxLength ?? 5000}
          onChange={(nextText, nextSpans) =>
            updateFieldWithSpans("requestText", nextText, nextSpans)
          }
        />
        <RichTextEditor
          label="ひとこと（施設からの一言）"
          ariaLabel="ひとことメッセージ"
          placeholder="例：寒い日が続きます。体調に気をつけて、元気に過ごしましょう。"
          value={messageText}
          spans={inlineStyles.messageText ?? []}
          multiline
          minRows={2}
          maxLength={FIELDS.updateIssue.messageText.maxLength ?? 2000}
          onChange={(nextText, nextSpans) =>
            updateFieldWithSpans("messageText", nextText, nextSpans)
          }
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => {
              setError(null);
              setSavedNote(null);
              scheduleDraftSave(true);
            }}
            className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
          >
            本文を保存
          </button>
          <SaveStatusBadge status={draftSaveStatus} />
          {savedNote && draftSaveStatus !== "saved" && (
            <p className="text-sm text-[var(--accent)]">{savedNote}</p>
          )}
        </div>
        <ErrorNote message={error} />
      </section>
    </div>
  );
}

/* ---------------- Fixed data: settings, issue meta, events, birthdays ---------------- */

function EventRow({ event }: { event: EventItem }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState(event.date);
  const [title, setTitle] = useState(event.title);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["events"] });
  const update = useMutation({
    mutationFn: async () => api.updateEvent({ id: event.id, date, title }),
    onSuccess: () => {
      setEditing(false);
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "保存できませんでした"),
  });
  const remove = useMutation({
    mutationFn: async () => api.deleteEvent({ id: event.id }),
    onSuccess: invalidate,
    onError: (e) => setError(e instanceof Error ? e.message : "削除できませんでした"),
  });
  if (editing) {
    return (
      <li className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
        <input
          type="date"
          aria-label="予定の日付"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]"
        />
        <input
          {...FIELDS.updateEvent.title}
          aria-label="予定の内容"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]"
        />
        <button
          type="button"
          disabled={update.isPending}
          onClick={() => {
            if (!date || !title.trim()) {
              setError("日付と内容の両方を入れてください。");
              return;
            }
            setError(null);
            update.mutate();
          }}
          className="rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-bold text-white disabled:opacity-50"
        >
          保存
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]"
        >
          やめる
        </button>
        <ErrorNote message={error} />
      </li>
    );
  }
  return (
    <li className="flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <span className="shrink-0 text-sm font-bold text-[var(--accent)]">
        {formatEventDate(event.date)}
      </span>
      <span className="flex-1 text-sm text-[var(--text)]">{event.title}</span>
      <button
        type="button"
        aria-label="予定を編集"
        onClick={() => setEditing(true)}
        className="rounded-full p-2 text-[var(--dim)]"
      >
        <Pencil size={16} />
      </button>
      {confirmDelete ? (
        <button
          type="button"
          aria-label="予定の削除を確定"
          onClick={() => remove.mutate()}
          className="px-2 py-1 text-xs font-bold text-[var(--warn)]"
        >
          削除する
        </button>
      ) : (
        <button
          type="button"
          aria-label="予定を削除"
          onClick={() => setConfirmDelete(true)}
          className="rounded-full p-2 text-[var(--dim)]"
        >
          <Trash2 size={16} />
        </button>
      )}
      <ErrorNote message={error} />
    </li>
  );
}

function BirthdayRow({ birthday }: { birthday: Birthday }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(birthday.name);
  const [month, setMonth] = useState(birthday.month);
  const [day, setDay] = useState(birthday.day);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["birthdays"] });
  const update = useMutation({
    mutationFn: async () => api.updateBirthday({ id: birthday.id, name, month, day }),
    onSuccess: () => {
      setEditing(false);
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "保存できませんでした"),
  });
  const remove = useMutation({
    mutationFn: async () => api.deleteBirthday({ id: birthday.id }),
    onSuccess: invalidate,
    onError: (e) => setError(e instanceof Error ? e.message : "削除できませんでした"),
  });
  if (editing) {
    return (
      <li className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
        <input
          {...FIELDS.updateBirthday.name}
          aria-label="名前"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-32 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]"
        />
        <select
          aria-label="誕生月"
          value={month}
          onChange={(e) => setMonth(Number(e.target.value))}
          className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]"
        >
          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
            <option key={m} value={m}>
              {m}月
            </option>
          ))}
        </select>
        <select
          aria-label="誕生日"
          value={day}
          onChange={(e) => setDay(Number(e.target.value))}
          className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]"
        >
          {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
            <option key={d} value={d}>
              {d}日
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={update.isPending}
          onClick={() => {
            if (!name.trim()) {
              setError("名前を入れてください。");
              return;
            }
            setError(null);
            update.mutate();
          }}
          className="rounded-[var(--radius)] bg-[var(--accent)] px-3 py-1.5 text-sm font-bold text-white disabled:opacity-50"
        >
          保存
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]"
        >
          やめる
        </button>
        <ErrorNote message={error} />
      </li>
    );
  }
  return (
    <li className="flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <Cake size={16} className="shrink-0 text-[var(--accent)]" />
      <span className="shrink-0 text-sm font-bold text-[var(--text)]">
        {birthday.month}月{birthday.day}日
      </span>
      <span className="flex-1 text-sm text-[var(--text)]">{birthday.name}</span>
      <button
        type="button"
        aria-label="誕生日を編集"
        onClick={() => setEditing(true)}
        className="rounded-full p-2 text-[var(--dim)]"
      >
        <Pencil size={16} />
      </button>
      {confirmDelete ? (
        <button
          type="button"
          aria-label="誕生日の削除を確定"
          onClick={() => remove.mutate()}
          className="px-2 py-1 text-xs font-bold text-[var(--warn)]"
        >
          削除する
        </button>
      ) : (
        <button
          type="button"
          aria-label="誕生日を削除"
          onClick={() => setConfirmDelete(true)}
          className="rounded-full p-2 text-[var(--dim)]"
        >
          <Trash2 size={16} />
        </button>
      )}
      <ErrorNote message={error} />
    </li>
  );
}

/* ---------------- AI settings ---------------- */

function AiSettingsSection() {
  const queryClient = useQueryClient();
  const ai = useQuery({
    queryKey: ["aiSettings"],
    queryFn: () => api.getAiSettings({}),
  });
  const [provider, setProvider] = useState<"gemini" | "openai">("gemini");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState(false);

  useEffect(() => {
    if (ai.data) {
      setProvider(ai.data.provider);
      setModel(ai.data.model);
    }
  }, [ai.data]);

  const save = useMutation({
    mutationFn: async () =>
      api.updateAiSettings({
        provider,
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }),
    onSuccess: (res) => {
      setApiKey("");
      setNote(
        res.hasKey
          ? `保存しました。キー（${res.keyMasked}）が使われます。`
          : "保存しました（キーはまだ未設定です）。",
      );
      setTestResult(null);
      queryClient.invalidateQueries({ queryKey: ["aiSettings"] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : "保存できませんでした"),
  });
  const removeKey = useMutation({
    mutationFn: async () => api.deleteAiKey({}),
    onSuccess: () => {
      setConfirmDeleteKey(false);
      setNote("APIキーを削除しました。AIは使えなくなり、たたき台はルールベースになります。");
      setTestResult(null);
      queryClient.invalidateQueries({ queryKey: ["aiSettings"] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : "削除できませんでした"),
  });
  const test = useMutation({
    mutationFn: async () => api.testAiConnection({}),
    onSuccess: (res) => setTestResult(res),
    onError: (e) =>
      setTestResult({
        ok: false,
        message: e instanceof Error ? e.message : "接続テストに失敗しました",
      }),
  });

  const defaults = ai.data?.defaultModels ?? { gemini: "gemini-3.8-flash", openai: "gpt-4o-mini" };

  return (
    <section className="flex flex-col gap-3">
      <SectionTitle>AI設定</SectionTitle>
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        APIキーを保存すると、「本文」タブのたたき台をAIで作れるようになります（素材メモの振り分けと、文章の言い換え・整文）。キーが無い間は、これまで通りルールベース（組み立て）で作ります。
      </p>
      {ai.isPending ? (
        <p className="text-sm text-[var(--dim)]">読み込み中…</p>
      ) : (
        <>
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            プロバイダ
            <select
              aria-label="AIプロバイダ"
              value={provider}
              onChange={(e) => {
                const next = e.target.value as "gemini" | "openai";
                setProvider(next);
                // If the model field still holds the other provider's
                // default, swap it to the new provider's default.
                if (model === defaults.gemini || model === defaults.openai || !model) {
                  setModel(defaults[next]);
                }
                setTestResult(null);
              }}
              className="w-56 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            >
              <option value="gemini">Gemini（Google AI Studio）</option>
              <option value="openai">OpenAI</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            モデル名
            <input
              {...FIELDS.updateAiSettings.model}
              aria-label="AIモデル名"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={defaults[provider]}
              className="w-72 max-w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            APIキー{ai.data?.hasKey ? `（保存済み：${ai.data.keyMasked}）` : "（未設定）"}
            <input
              {...FIELDS.updateAiSettings.apiKey}
              type="password"
              autoComplete="off"
              aria-label="APIキー"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={ai.data?.hasKey ? "変更するときだけ新しいキーを入力" : "APIキーを入力"}
              className="w-96 max-w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </label>
          <p className="text-xs leading-relaxed text-[var(--dim)]">
            キーは空欄のまま保存すると、保存済みのキーをそのまま使います。保存後はキーの全文は表示されません（末尾4文字だけ表示します）。
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={save.isPending || !model.trim()}
              onClick={() => {
                setError(null);
                setNote(null);
                save.mutate();
              }}
              className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
            >
              AI設定を保存
            </button>
            <button
              type="button"
              disabled={test.isPending || !ai.data?.hasKey}
              onClick={() => {
                setTestResult(null);
                test.mutate();
              }}
              className="rounded-[var(--radius)] border border-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
            >
              {test.isPending ? "接続テスト中…" : "接続テスト"}
            </button>
            {ai.data?.hasKey &&
              (confirmDeleteKey ? (
                <>
                  <button
                    type="button"
                    disabled={removeKey.isPending}
                    onClick={() => removeKey.mutate()}
                    className="rounded-[var(--radius)] border border-[var(--warn)] px-4 py-2 text-sm font-bold text-[var(--warn)] disabled:opacity-50"
                  >
                    本当にキーを削除する
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteKey(false)}
                    className="rounded-[var(--radius)] border border-[var(--border)] px-4 py-2 text-sm text-[var(--text)]"
                  >
                    やめる
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteKey(true)}
                  className="rounded-[var(--radius)] border border-[var(--border)] px-4 py-2 text-sm font-bold text-[var(--warn)]"
                >
                  キーを削除
                </button>
              ))}
          </div>
          {testResult && (
            <p
              role="status"
              className={`text-sm font-bold ${testResult.ok ? "text-[var(--accent)]" : "text-[var(--warn)]"}`}
            >
              {testResult.ok ? "接続テスト成功：" : "接続テスト失敗："}
              {testResult.message}
            </p>
          )}
          {note && <p className="text-sm text-[var(--accent)]">{note}</p>}
          <ErrorNote message={error} />
          <div className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-3 text-sm leading-relaxed text-[var(--dim)]">
            <p className="mb-1 font-bold text-[var(--text)]">キーとデータの扱いについて</p>
            <ul className="list-disc pl-5">
              <li>APIキーはCloud Functions側の暗号化領域（Secret Manager管理の鍵で保護）に安全に保存され、ブラウザやソースファイルには含まれません。画面には末尾4文字だけが表示されます。</li>
              <li>共有で使う端末では、利用後にログアウトしてください。</li>
              <li>AIでたたき台を作るときに送るのは、対象の号の素材メモと写真キャプションだけです。誕生日名簿などの固定データや、写真の画像そのものは送りません。利用料金は各プロバイダの契約に従って発生します。</li>
            </ul>
          </div>
        </>
      )}
    </section>
  );
}

/* ---------------- Settings (facility, AI, backup) ---------------- */

function BackupSection() {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [pendingBackup, setPendingBackup] = useState<{
    fileName: string;
    payload: BackupPayload;
  } | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreNote, setRestoreNote] = useState<string | null>(null);

  const exportMut = useMutation({
    mutationFn: async () => api.exportBackup({}),
    onSuccess: (data) => {
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `おたよりバックアップ_${todayIsoDate()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setExportNote("バックアップファイルをダウンロードしました（APIキーは含まれません）。");
    },
    onError: (e) =>
      setExportError(
        e instanceof Error ? e.message : "バックアップを作成できませんでした",
      ),
  });

  const restoreMut = useMutation({
    mutationFn: async (payload: BackupPayload) =>
      api.importBackup({ backup: payload }),
    onSuccess: (res) => {
      setPendingBackup(null);
      if (fileRef.current) fileRef.current.value = "";
      queryClient.invalidateQueries();
      setRestoreNote(
        `復元しました（号 ${res.counts.issues}件・テンプレート ${res.counts.templates}件・メモ ${res.counts.memos}件・写真 ${res.counts.photos}枚・予定 ${res.counts.events}件・誕生日 ${res.counts.birthdays}人）。`,
      );
    },
    onError: (e) =>
      setRestoreError(
        e instanceof Error ? e.message : "バックアップを復元できませんでした",
      ),
  });

  const handleSelectFile = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setRestoreError(null);
    setRestoreNote(null);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as unknown;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        (parsed as { version?: unknown }).version !== 1 ||
        !(parsed as { data?: unknown }).data ||
        typeof (parsed as { data?: unknown }).data !== "object"
      ) {
        throw new Error("おたよりアプリのバックアップファイル（version 1）ではありません。");
      }
      const d = (parsed as { data: Record<string, unknown> }).data;
      if (
        !d.settings ||
        !Array.isArray(d.templates) ||
        !Array.isArray(d.birthdays) ||
        !Array.isArray(d.issues) ||
        !Array.isArray(d.memos) ||
        !Array.isArray(d.events) ||
        !Array.isArray(d.photos)
      ) {
        throw new Error("バックアップファイルの形式が正しくありません。");
      }
      setPendingBackup({
        fileName: file.name,
        payload: parsed as BackupPayload,
      });
    } catch (e) {
      setPendingBackup(null);
      setRestoreError(
        e instanceof Error ? e.message : "バックアップファイルを読み込めませんでした",
      );
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <section className="flex flex-col gap-3 border-t border-[var(--border)] pt-5">
      <SectionTitle>データのバックアップと復元</SectionTitle>
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        テンプレート・固定データ・施設設定・各号・メモ・写真を1つのファイルとして保存し、別の端末やあとから復元できます。セキュリティのため、AIのAPIキーはバックアップファイルに含まれません。
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={exportMut.isPending}
          onClick={() => {
            setExportError(null);
            setExportNote(null);
            exportMut.mutate();
          }}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
        >
          <Download size={16} />
          {exportMut.isPending ? "作成中…" : "バックアップをダウンロード"}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          aria-label="バックアップファイルを選ぶ"
          className="hidden"
          onChange={(e) => void handleSelectFile(e.target.files)}
        />
        <button
          type="button"
          disabled={restoreMut.isPending}
          onClick={() => {
            setRestoreError(null);
            setRestoreNote(null);
            fileRef.current?.click();
          }}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--surface)] px-4 py-2 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
        >
          <FolderUp size={16} /> バックアップから復元
        </button>
      </div>
      {exportNote && <p className="text-sm text-[var(--accent)]">{exportNote}</p>}
      <ErrorNote message={exportError} />
      {restoreNote && <p className="text-sm font-bold text-[var(--accent)]">{restoreNote}</p>}
      <ErrorNote message={restoreError} />

      {pendingBackup && (
        <div
          role="alertdialog"
          aria-label="バックアップ復元の確認"
          className="flex flex-col gap-3 rounded-[var(--radius)] border border-[var(--warn)] bg-[var(--surface-alt)] p-4"
        >
          <p className="text-sm font-bold text-[var(--warn)]">
            現在のデータを上書きして復元しますか？
          </p>
          <p className="text-sm leading-relaxed text-[var(--text)]">
            ファイル「{pendingBackup.fileName}」を読み込みます。現在保存されている号・素材・テンプレート・固定データ・施設設定はすべてこのバックアップの内容で上書きされます（保存済みのAPIキーはそのまま維持されます）。
          </p>
          <p className="text-xs text-[var(--dim)]">
            含まれるデータ：号 {pendingBackup.payload.data.issues.length}件 ・ テンプレート{" "}
            {pendingBackup.payload.data.templates.length}件 ・ メモ{" "}
            {pendingBackup.payload.data.memos.length}件 ・ 写真{" "}
            {pendingBackup.payload.data.photos.length}枚 ・ 予定{" "}
            {pendingBackup.payload.data.events.length}件 ・ 誕生日{" "}
            {pendingBackup.payload.data.birthdays.length}人
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={restoreMut.isPending}
              onClick={() => {
                setRestoreError(null);
                restoreMut.mutate(pendingBackup.payload);
              }}
              className="rounded-[var(--radius)] bg-[var(--warn)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
            >
              {restoreMut.isPending ? "復元中…" : "現在のデータを上書きして復元する"}
            </button>
            <button
              type="button"
              disabled={restoreMut.isPending}
              onClick={() => setPendingBackup(null)}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm text-[var(--text)]"
            >
              やめる
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function SettingsTab({
  facilityName,
  contactText,
  usePhotos,
  userEmail,
  onLogout,
  billing,
  billingActions,
}: {
  facilityName: string;
  contactText: string;
  usePhotos: boolean;
  userEmail?: string;
  onLogout?: () => Promise<void> | void;
  billing?: BillingSummary;
  billingActions?: BillingActions;
}) {
  const queryClient = useQueryClient();
  const [facility, setFacility] = useState(facilityName);
  const [contact, setContact] = useState(contactText);
  const [photosOn, setPhotosOn] = useState(usePhotos);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsSaveStatus, setSettingsSaveStatus] = useState<AutoSaveStatus>("idle");
  const settingsDirtyRef = useRef(false);
  const settingsTimerRef = useRef<number | null>(null);
  const settingsMountedRef = useRef(true);
  const latestSettingsRef = useRef({
    facilityName,
    contactText,
    usePhotos,
  });

  useEffect(() => {
    settingsMountedRef.current = true;
    return () => {
      settingsMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (settingsDirtyRef.current) return;
    setFacility(facilityName);
    setContact(contactText);
    setPhotosOn(usePhotos);
    latestSettingsRef.current = { facilityName, contactText, usePhotos };
  }, [facilityName, contactText, usePhotos]);

  const saveSettings = useMutation({
    mutationFn: async (snap: typeof latestSettingsRef.current) =>
      api.updateSettings({
        facilityName: snap.facilityName,
        contactText: snap.contactText,
        usePhotos: snap.usePhotos,
      }),
    onMutate: () => {
      if (settingsMountedRef.current) setSettingsSaveStatus("saving");
    },
    onSuccess: (_res, snap) => {
      queryClient.invalidateQueries({ queryKey: ["settings"] });
      if (!settingsMountedRef.current) return;
      const cur = latestSettingsRef.current;
      if (
        cur.facilityName === snap.facilityName &&
        cur.contactText === snap.contactText &&
        cur.usePhotos === snap.usePhotos
      ) {
        settingsDirtyRef.current = false;
        setSettingsSaveStatus("saved");
      }
    },
    onError: (e) => {
      if (!settingsMountedRef.current) return;
      setSettingsSaveStatus("error");
      setSettingsError(e instanceof Error ? e.message : "保存できませんでした");
    },
  });

  const flushSettingsSave = useCallback(() => {
    if (settingsTimerRef.current !== null) {
      window.clearTimeout(settingsTimerRef.current);
      settingsTimerRef.current = null;
    }
    if (!settingsDirtyRef.current) return;
    const snap = { ...latestSettingsRef.current };
    settingsDirtyRef.current = false;
    void api
      .updateSettings(snap)
      .then(() => queryClient.invalidateQueries({ queryKey: ["settings"] }))
      .catch(() => undefined);
  }, [queryClient]);

  useEffect(() => () => flushSettingsSave(), [flushSettingsSave]);

  const scheduleSettingsSave = (immediate = false) => {
    if (settingsTimerRef.current !== null) {
      window.clearTimeout(settingsTimerRef.current);
      settingsTimerRef.current = null;
    }
    settingsDirtyRef.current = true;
    setSettingsError(null);
    if (immediate) {
      saveSettings.mutate({ ...latestSettingsRef.current });
      return;
    }
    setSettingsSaveStatus("pending");
    settingsTimerRef.current = window.setTimeout(() => {
      settingsTimerRef.current = null;
      if (settingsDirtyRef.current) {
        saveSettings.mutate({ ...latestSettingsRef.current });
      }
    }, 700);
  };

  return (
    <div className="flex flex-col gap-6">
      {(userEmail || onLogout) && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="min-w-0">
            <p className="text-xs font-bold text-[var(--dim)]">ログイン中のアカウント</p>
            <p className="mt-0.5 truncate text-sm font-bold text-[var(--text)]">
              {userEmail || "ログイン済み"}
            </p>
          </div>
          {onLogout && (
            <button
              type="button"
              onClick={() => void onLogout()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-alt)] px-4 py-2 text-sm font-bold text-[var(--text)] transition hover:border-[var(--danger-border)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
            >
              <LogOut size={15} /> ログアウト
            </button>
          )}
        </section>
      )}
      <section className="flex flex-col gap-3">
        <SectionTitle>施設設定</SectionTitle>
        <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
          施設名（おたよりの連絡先フッターに出ます）
          <input
            {...FIELDS.updateSettings.facilityName}
            aria-label="施設名"
            value={facility}
            onChange={(e) => {
              const v = e.target.value;
              setFacility(v);
              latestSettingsRef.current.facilityName = v;
              scheduleSettingsSave();
            }}
            placeholder="例：KIRACCO美原"
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
          連絡先（テンプレートの「連絡先フッター」の初期値として使われます）
          <textarea
            {...FIELDS.updateSettings.contactText}
            aria-label="連絡先"
            value={contact}
            onChange={(e) => {
              const v = e.target.value;
              setContact(v);
              latestSettingsRef.current.contactText = v;
              scheduleSettingsSave();
            }}
            rows={2}
            placeholder="例：電話 042-000-0000／メール example@example.jp"
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
          />
        </label>
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
          <input
            type="checkbox"
            checked={photosOn}
            onChange={(e) => {
              const v = e.target.checked;
              setPhotosOn(v);
              latestSettingsRef.current.usePhotos = v;
              scheduleSettingsSave(true);
            }}
            className="h-5 w-5"
          />
          写真を使う（オフにすると写真の追加・表示のUIがすべて隠れます）
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={saveSettings.isPending}
            onClick={() => scheduleSettingsSave(true)}
            className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
          >
            施設設定を保存
          </button>
          <SaveStatusBadge status={settingsSaveStatus} />
        </div>
        <ErrorNote message={settingsError} />
      </section>

      <AiSettingsSection />
      {billing && billingActions && (
        <BillingSettingsSection billing={billing} actions={billingActions} />
      )}
      <BackupSection />
    </div>
  );
}

/* ---------------- Fixed data (issue info, events, birthdays) ---------------- */

function DataTab({ issue }: { issue: Issue }) {
  const queryClient = useQueryClient();
  const [fiscalYear, setFiscalYear] = useState(issue.fiscalYear);
  const [issueLabel, setIssueLabel] = useState(issue.issueLabel);
  const [publishDate, setPublishDate] = useState(issue.publishDate);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaSaveStatus, setMetaSaveStatus] = useState<AutoSaveStatus>("idle");
  const metaDirtyRef = useRef(false);
  const metaTimerRef = useRef<number | null>(null);
  const metaMountedRef = useRef(true);
  const latestMetaRef = useRef({
    issueId: issue.id,
    fiscalYear: issue.fiscalYear,
    issueLabel: issue.issueLabel,
    publishDate: issue.publishDate,
  });
  const [eventDate, setEventDate] = useState("");
  const [eventTitle, setEventTitle] = useState("");
  const [eventError, setEventError] = useState<string | null>(null);
  const [bName, setBName] = useState("");
  const [bMonth, setBMonth] = useState(issue.month);
  const [bDay, setBDay] = useState(1);
  const [bError, setBError] = useState<string | null>(null);

  useEffect(() => {
    metaMountedRef.current = true;
    return () => {
      metaMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (metaTimerRef.current !== null) {
      window.clearTimeout(metaTimerRef.current);
      metaTimerRef.current = null;
    }
    setFiscalYear(issue.fiscalYear);
    setIssueLabel(issue.issueLabel);
    setPublishDate(issue.publishDate);
    latestMetaRef.current = {
      issueId: issue.id,
      fiscalYear: issue.fiscalYear,
      issueLabel: issue.issueLabel,
      publishDate: issue.publishDate,
    };
    metaDirtyRef.current = false;
    setMetaSaveStatus("idle");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issue.id]);

  const events = useQuery({
    queryKey: ["events", issue.id],
    queryFn: () => api.listEvents({ issueId: issue.id }),
  });
  const birthdays = useQuery({
    queryKey: ["birthdays"],
    queryFn: () => api.listBirthdays({}),
  });

  const saveMeta = useMutation({
    mutationFn: async (snap: typeof latestMetaRef.current) =>
      api.updateIssue({
        id: snap.issueId,
        fiscalYear: snap.fiscalYear,
        issueLabel: snap.issueLabel,
        publishDate: snap.publishDate,
      }),
    onMutate: () => {
      if (metaMountedRef.current) setMetaSaveStatus("saving");
    },
    onSuccess: (_res, snap) => {
      queryClient.invalidateQueries({ queryKey: ["issues"] });
      if (!metaMountedRef.current) return;
      const cur = latestMetaRef.current;
      if (
        cur.issueId === snap.issueId &&
        cur.fiscalYear === snap.fiscalYear &&
        cur.issueLabel === snap.issueLabel &&
        cur.publishDate === snap.publishDate
      ) {
        metaDirtyRef.current = false;
        setMetaSaveStatus("saved");
      }
    },
    onError: (e) => {
      if (!metaMountedRef.current) return;
      setMetaSaveStatus("error");
      setMetaError(e instanceof Error ? e.message : "保存できませんでした");
    },
  });

  const flushMetaSave = useCallback(() => {
    if (metaTimerRef.current !== null) {
      window.clearTimeout(metaTimerRef.current);
      metaTimerRef.current = null;
    }
    if (!metaDirtyRef.current) return;
    const snap = { ...latestMetaRef.current };
    metaDirtyRef.current = false;
    void api
      .updateIssue({
        id: snap.issueId,
        fiscalYear: snap.fiscalYear,
        issueLabel: snap.issueLabel,
        publishDate: snap.publishDate,
      })
      .then(() => queryClient.invalidateQueries({ queryKey: ["issues"] }))
      .catch(() => undefined);
  }, [queryClient]);

  useEffect(() => () => flushMetaSave(), [flushMetaSave]);

  const scheduleMetaSave = (immediate = false) => {
    if (metaTimerRef.current !== null) {
      window.clearTimeout(metaTimerRef.current);
      metaTimerRef.current = null;
    }
    metaDirtyRef.current = true;
    setMetaError(null);
    if (immediate) {
      saveMeta.mutate({ ...latestMetaRef.current });
      return;
    }
    setMetaSaveStatus("pending");
    metaTimerRef.current = window.setTimeout(() => {
      metaTimerRef.current = null;
      if (metaDirtyRef.current) {
        saveMeta.mutate({ ...latestMetaRef.current });
      }
    }, 700);
  };
  const addEvent = useMutation({
    mutationFn: async () =>
      api.addEvent({ issueId: issue.id, date: eventDate, title: eventTitle }),
    onSuccess: () => {
      setEventDate("");
      setEventTitle("");
      queryClient.invalidateQueries({ queryKey: ["events", issue.id] });
    },
    onError: (e) => setEventError(e instanceof Error ? e.message : "追加できませんでした"),
  });
  const addBirthday = useMutation({
    mutationFn: async () => api.addBirthday({ name: bName, month: bMonth, day: bDay }),
    onSuccess: () => {
      setBName("");
      queryClient.invalidateQueries({ queryKey: ["birthdays"] });
    },
    onError: (e) => setBError(e instanceof Error ? e.message : "追加できませんでした"),
  });

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <SectionTitle>
          {`${issue.year}年${issue.month}月号の情報`}
        </SectionTitle>
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            年度表示
            <input
              {...FIELDS.updateIssue.fiscalYear}
              aria-label="年度表示"
              value={fiscalYear}
              onChange={(e) => {
                const v = e.target.value;
                setFiscalYear(v);
                latestMetaRef.current.fiscalYear = v;
                scheduleMetaSave();
              }}
              placeholder="例：令和8年度"
              className="w-36 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            号数
            <input
              {...FIELDS.updateIssue.issueLabel}
              aria-label="号数"
              value={issueLabel}
              onChange={(e) => {
                const v = e.target.value;
                setIssueLabel(v);
                latestMetaRef.current.issueLabel = v;
                scheduleMetaSave();
              }}
              placeholder="例：第12号"
              className="w-32 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            発行日
            <input
              {...FIELDS.updateIssue.publishDate}
              aria-label="発行日"
              value={publishDate}
              onChange={(e) => {
                const v = e.target.value;
                setPublishDate(v);
                latestMetaRef.current.publishDate = v;
                scheduleMetaSave();
              }}
              placeholder="例：2027年1月5日"
              className="w-44 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={saveMeta.isPending}
            onClick={() => scheduleMetaSave(true)}
            className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
          >
            号の情報を保存
          </button>
          <SaveStatusBadge status={metaSaveStatus} />
        </div>
        <ErrorNote message={metaError} />
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle>予定（この号に自動で埋まります）</SectionTitle>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!eventDate || !eventTitle.trim()) {
              setEventError("日付と内容の両方を入れてください。");
              return;
            }
            setEventError(null);
            addEvent.mutate();
          }}
        >
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            日付
            <input
              {...FIELDS.addEvent.date}
              type="date"
              aria-label="新しい予定の日付"
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[var(--text)]"
            />
          </label>
          <label className="flex min-w-40 flex-1 flex-col gap-1 text-sm text-[var(--dim)]">
            内容
            <input
              {...FIELDS.addEvent.title}
              aria-label="新しい予定の内容"
              value={eventTitle}
              onChange={(e) => setEventTitle(e.target.value)}
              placeholder="例：お誕生日会"
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </label>
          <button
            type="submit"
            disabled={addEvent.isPending}
            className="inline-flex items-center gap-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
          >
            <Plus size={16} /> 追加
          </button>
        </form>
        <ErrorNote message={eventError} />
        {events.data && events.data.events.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {events.data.events.map((ev) => (
              <EventRow key={ev.id} event={ev} />
            ))}
          </ul>
        ) : (
          <EmptyNote>まだ予定がありません。行事・お誕生日会・引き落とし日などを入れておくと、プレビューに自動で並びます。</EmptyNote>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <SectionTitle>お誕生日（施設全体の名簿）</SectionTitle>
        <p className="text-sm text-[var(--dim)]">
          登録した誕生日は、その月の号のプレビューに自動で入ります。ここでは全員分をまとめて管理します。
        </p>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!bName.trim()) {
              setBError("名前を入れてください。");
              return;
            }
            setBError(null);
            addBirthday.mutate();
          }}
        >
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            名前
            <input
              {...FIELDS.addBirthday.name}
              aria-label="新しい誕生日の名前"
              value={bName}
              onChange={(e) => setBName(e.target.value)}
              placeholder="例：やまだ はな"
              className="w-36 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            月
            <select
              aria-label="新しい誕生日の月"
              value={bMonth}
              onChange={(e) => setBMonth(Number(e.target.value))}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-2 text-[var(--text)]"
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>
                  {m}月
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            日
            <select
              aria-label="新しい誕生日の日"
              value={bDay}
              onChange={(e) => setBDay(Number(e.target.value))}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-2 text-[var(--text)]"
            >
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>
                  {d}日
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={addBirthday.isPending}
            className="inline-flex items-center gap-1 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
          >
            <Plus size={16} /> 追加
          </button>
        </form>
        <ErrorNote message={bError} />
        {birthdays.data && birthdays.data.birthdays.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {birthdays.data.birthdays.map((b) => (
              <BirthdayRow key={b.id} birthday={b} />
            ))}
          </ul>
        ) : (
          <EmptyNote>まだ誕生日が登録されていません。</EmptyNote>
        )}
      </section>
    </div>
  );
}

/* ---------------- Template editor ---------------- */

let blockCounter = 0;
function newBlock(type: Block["type"]): Block {
  blockCounter += 1;
  return {
    key: `blk-${Date.now()}-${blockCounter}`,
    type,
    heading:
      type === "main"
        ? "今月の様子"
        : type === "photos"
          ? "写真"
          : type === "events"
            ? "来月の予定"
            : type === "birthdays"
              ? "お誕生日"
              : type === "notice"
                ? "お知らせ"
                : type === "request"
                  ? "お願い・持ち物"
                  : type === "message"
                    ? "ひとこと"
                    : "",
    width: "full",
  };
}

type TemplateEditState = Omit<TemplateDraft, "templateId">;

function defaultBlocksForOrientation(orientation: Orientation): Block[] {
  if (orientation === "landscape") {
    return [
      { key: "b-header", type: "header", heading: "", width: "full" },
      { key: "b-main", type: "main", heading: "今月の様子", width: "half" },
      { key: "b-photos", type: "photos", heading: "写真", width: "half" },
      { key: "b-notice", type: "notice", heading: "お知らせ", width: "half" },
      { key: "b-events", type: "events", heading: "来月の予定", width: "half" },
      { key: "b-birthdays", type: "birthdays", heading: "お誕生日", width: "half" },
      { key: "b-footer", type: "footer", heading: "", width: "full" },
    ];
  }
  return [
    { key: "b-header", type: "header", heading: "", width: "full" },
    { key: "b-main", type: "main", heading: "今月の様子", width: "full" },
    { key: "b-notice", type: "notice", heading: "お知らせ", width: "full" },
    { key: "b-photos", type: "photos", heading: "写真", width: "full" },
    { key: "b-events", type: "events", heading: "来月の予定", width: "half" },
    { key: "b-birthdays", type: "birthdays", heading: "お誕生日", width: "half" },
  ];
}

const BLOCK_COLOR_PALETTE: { hex: string; label: string }[] = [
  { hex: "#26241f", label: "黒" },
  { hex: "#4b5563", label: "グレー" },
  { hex: "#2f6f44", label: "深緑" },
  { hex: "#1d5fa7", label: "青" },
  { hex: "#c2410c", label: "オレンジ" },
  { hex: "#be185d", label: "ピンク" },
  { hex: "#b91c1c", label: "赤" },
  { hex: "#6d28d9", label: "むらさき" },
];

const BODY_SIZE_PRESETS: { label: string; px: number }[] = [
  { label: "小", px: 11 },
  { label: "中", px: 13 },
  { label: "大", px: 16 },
  { label: "特大", px: 20 },
];

const HEADER_SIZE_PRESETS: { label: string; px: number }[] = [
  { label: "小", px: 16 },
  { label: "中", px: 20 },
  { label: "大", px: 24 },
  { label: "特大", px: 28 },
];

function isDefaultBoldBlock(type: Block["type"]): boolean {
  return type === "notice" || type === "header";
}

function hasBlockStyle(b: Block): boolean {
  return (
    b.fontSize !== undefined ||
    b.textColor !== undefined ||
    b.bold !== undefined
  );
}

function blockTextStyle(b: Block): React.CSSProperties | undefined {
  const style: React.CSSProperties = {};
  if (b.fontSize !== undefined) {
    style.fontSize = `${b.fontSize}px`;
  }
  if (b.textColor !== undefined) {
    style.color = b.textColor;
  }
  if (b.bold === true) {
    style.fontWeight = 700;
  } else if (b.bold === false) {
    style.fontWeight = 400;
  }
  return Object.keys(style).length > 0 ? style : undefined;
}

function TemplateTab({
  issue,
  issues,
  templates,
  contactText,
  draft,
  onChangeDraft,
  onRequestDeleteTemplate,
  requestedTemplate,
}: {
  issue: Issue;
  issues: Issue[];
  templates: Template[];
  contactText: string;
  draft: TemplateDraft | null;
  onChangeDraft: (d: TemplateDraft | null) => void;
  onRequestDeleteTemplate: (template: Template) => void;
  requestedTemplate?: { id: number; seq: number } | null;
}) {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<number | null>(
    requestedTemplate?.id ?? draft?.templateId ?? issue.templateId,
  );
  const lastHandledReqSeqRef = useRef<number>(requestedTemplate?.seq ?? 0);
  const selected = templates.find((t) => t.id === selectedId) ?? templates[0] ?? null;
  const [name, setName] = useState("");
  const [headerTitle, setHeaderTitle] = useState("");
  const [theme, setTheme] = useState<"green" | "blue" | "orange" | "pink">("green");
  const [orientation, setOrientation] = useState<Orientation>("portrait");
  const [pagePreset, setPagePreset] = useState<PagePreset>("a4-portrait");
  const [customWidthMm, setCustomWidthMm] = useState(210);
  const [customHeightMm, setCustomHeightMm] = useState(297);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<AutoSaveStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newOrientation, setNewOrientation] = useState<Orientation>("portrait");

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [openStyleKey, setOpenStyleKey] = useState<string | null>(null);
  const blockItemRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const dragStateRef = useRef<{ dragIdx: number | null; overIdx: number | null }>({
    dragIdx: null,
    overIdx: null,
  });

  const tplDirtyRef = useRef(false);
  const tplTimerRef = useRef<number | null>(null);
  const tplMountedRef = useRef(true);
  const tplEditSeqRef = useRef(0);
  const latestTplRef = useRef<{
    id: number | null;
    editSeq: number;
    state: TemplateEditState;
  }>({
    id: null,
    editSeq: 0,
    state: {
      name: "",
      headerTitle: "",
      theme: "green",
      orientation: "portrait",
      pagePreset: "a4-portrait",
      customWidthMm: 210,
      customHeightMm: 297,
      blocks: [],
    },
  });

  useEffect(() => {
    tplMountedRef.current = true;
    return () => {
      tplMountedRef.current = false;
    };
  }, []);

  const invalidateTemplates = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["templates"] }),
    [queryClient],
  );

  const persistTemplatePayload = useCallback(
    async (id: number, st: TemplateEditState) => {
      const trimmedName = st.name.trim();
      if (!trimmedName) {
        throw new Error("テンプレート名を入れてください。");
      }
      return api.updateTemplate({
        id,
        name: trimmedName,
        headerTitle: st.headerTitle,
        theme: st.theme,
        orientation: st.orientation,
        pagePreset: st.pagePreset,
        customWidthMm: Math.max(
          80,
          Math.min(420, Math.round(st.customWidthMm || 210)),
        ),
        customHeightMm: Math.max(
          80,
          Math.min(420, Math.round(st.customHeightMm || 297)),
        ),
        blocks: st.blocks,
      });
    },
    [],
  );

  const save = useMutation({
    mutationFn: async (snap: {
      id: number;
      editSeq: number;
      state: TemplateEditState;
    }) => persistTemplatePayload(snap.id, snap.state),
    onMutate: () => {
      if (tplMountedRef.current) setSaveStatus("saving");
    },
    onSuccess: (_res, snap) => {
      invalidateTemplates();
      const stillCurrent =
        latestTplRef.current.id === snap.id &&
        latestTplRef.current.editSeq === snap.editSeq;
      if (stillCurrent) {
        tplDirtyRef.current = false;
        onChangeDraft(null);
      }
      if (!tplMountedRef.current) return;
      if (stillCurrent) {
        setDirty(false);
        setSaveStatus("saved");
      }
    },
    onError: (e) => {
      if (!tplMountedRef.current) return;
      setSaveStatus("error");
      setError(e instanceof Error ? e.message : "保存できませんでした");
    },
  });

  const flushTemplateSave = useCallback(() => {
    if (tplTimerRef.current !== null) {
      window.clearTimeout(tplTimerRef.current);
      tplTimerRef.current = null;
    }
    const cur = latestTplRef.current;
    if (!tplDirtyRef.current || cur.id === null || !cur.state.name.trim()) {
      return;
    }
    const snap = {
      id: cur.id,
      editSeq: cur.editSeq,
      state: { ...cur.state },
    };
    tplDirtyRef.current = false;
    void persistTemplatePayload(snap.id, snap.state)
      .then(() => {
        if (
          latestTplRef.current.id === snap.id &&
          latestTplRef.current.editSeq === snap.editSeq
        ) {
          onChangeDraft(null);
        }
        invalidateTemplates();
      })
      .catch(() => {
        if (tplMountedRef.current) {
          setSaveStatus("error");
        }
      });
  }, [invalidateTemplates, onChangeDraft, persistTemplatePayload]);

  useEffect(() => () => flushTemplateSave(), [flushTemplateSave]);

  useEffect(() => {
    if (!requestedTemplate || requestedTemplate.seq === lastHandledReqSeqRef.current) {
      return;
    }
    lastHandledReqSeqRef.current = requestedTemplate.seq;
    if (requestedTemplate.id !== selectedId) {
      flushTemplateSave();
      onChangeDraft(null);
      setSelectedId(requestedTemplate.id);
    }
  }, [requestedTemplate, selectedId, flushTemplateSave, onChangeDraft]);

  useEffect(() => {
    if (tplTimerRef.current !== null) {
      window.clearTimeout(tplTimerRef.current);
      tplTimerRef.current = null;
    }
    if (selected) {
      if (draft && draft.templateId === selected.id) {
        const st: TemplateEditState = {
          name: draft.name,
          headerTitle: draft.headerTitle,
          theme: draft.theme,
          orientation: draft.orientation,
          pagePreset: draft.pagePreset,
          customWidthMm: draft.customWidthMm,
          customHeightMm: draft.customHeightMm,
          blocks: draft.blocks,
        };
        setName(st.name);
        setHeaderTitle(st.headerTitle);
        setTheme(st.theme);
        setOrientation(st.orientation);
        setPagePreset(st.pagePreset);
        setCustomWidthMm(st.customWidthMm);
        setCustomHeightMm(st.customHeightMm);
        setBlocks(st.blocks);
        setDirty(true);
        tplDirtyRef.current = true;
        tplEditSeqRef.current += 1;
        latestTplRef.current = {
          id: selected.id,
          editSeq: tplEditSeqRef.current,
          state: st,
        };
        setSaveStatus("pending");
        tplTimerRef.current = window.setTimeout(() => {
          tplTimerRef.current = null;
          const cur = latestTplRef.current;
          if (tplDirtyRef.current && cur.id !== null && cur.state.name.trim()) {
            save.mutate({
              id: cur.id,
              editSeq: cur.editSeq,
              state: { ...cur.state },
            });
          }
        }, 700);
      } else {
        const st: TemplateEditState = {
          name: selected.name,
          headerTitle: selected.headerTitle ?? "",
          theme: (THEMES[selected.theme]
            ? selected.theme
            : "green") as typeof theme,
          orientation: (selected.orientation as Orientation) ?? "portrait",
          pagePreset: (selected.pagePreset as PagePreset) ?? "a4-portrait",
          customWidthMm: selected.customWidthMm ?? 210,
          customHeightMm: selected.customHeightMm ?? 297,
          blocks: selected.blocks,
        };
        setName(st.name);
        setHeaderTitle(st.headerTitle);
        setTheme(st.theme);
        setOrientation(st.orientation);
        setPagePreset(st.pagePreset);
        setCustomWidthMm(st.customWidthMm);
        setCustomHeightMm(st.customHeightMm);
        setBlocks(st.blocks);
        setDirty(false);
        tplDirtyRef.current = false;
        tplEditSeqRef.current += 1;
        latestTplRef.current = {
          id: selected.id,
          editSeq: tplEditSeqRef.current,
          state: st,
        };
        setSaveStatus("idle");
      }
    } else {
      setDirty(false);
      tplDirtyRef.current = false;
      latestTplRef.current.id = null;
      setSaveStatus("idle");
    }
    setDragIndex(null);
    setOverIndex(null);
    setOpenStyleKey(null);
    dragStateRef.current = { dragIdx: null, overIdx: null };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  const scheduleTemplateSave = (immediate = false) => {
    if (tplTimerRef.current !== null) {
      window.clearTimeout(tplTimerRef.current);
      tplTimerRef.current = null;
    }
    const cur = latestTplRef.current;
    if (cur.id === null) return;
    if (!cur.state.name.trim()) {
      setError("テンプレート名を入れてください（空のままでは保存されません）。");
      setSaveStatus("pending");
      return;
    }
    setError(null);
    if (immediate) {
      save.mutate({ id: cur.id, editSeq: cur.editSeq, state: { ...cur.state } });
      return;
    }
    setSaveStatus("pending");
    tplTimerRef.current = window.setTimeout(() => {
      tplTimerRef.current = null;
      const latest = latestTplRef.current;
      if (tplDirtyRef.current && latest.id !== null && latest.state.name.trim()) {
        save.mutate({
          id: latest.id,
          editSeq: latest.editSeq,
          state: { ...latest.state },
        });
      }
    }, 700);
  };

  const applyEdit = (patch: Partial<TemplateEditState>, immediateSave = false) => {
    const next: TemplateEditState = {
      name: patch.name ?? name,
      headerTitle: patch.headerTitle ?? headerTitle,
      theme: patch.theme ?? theme,
      orientation: patch.orientation ?? orientation,
      pagePreset: patch.pagePreset ?? pagePreset,
      customWidthMm: patch.customWidthMm ?? customWidthMm,
      customHeightMm: patch.customHeightMm ?? customHeightMm,
      blocks: patch.blocks ?? blocks,
    };
    setName(next.name);
    setHeaderTitle(next.headerTitle);
    setTheme(next.theme);
    setOrientation(next.orientation);
    setPagePreset(next.pagePreset);
    setCustomWidthMm(next.customWidthMm);
    setCustomHeightMm(next.customHeightMm);
    setBlocks(next.blocks);
    setDirty(true);
    tplDirtyRef.current = true;
    tplEditSeqRef.current += 1;
    if (selected) {
      latestTplRef.current = {
        id: selected.id,
        editSeq: tplEditSeqRef.current,
        state: next,
      };
      onChangeDraft({ templateId: selected.id, ...next });
      scheduleTemplateSave(immediateSave);
    }
  };
  const create = useMutation({
    mutationFn: async () =>
      api.createTemplate({
        name: newName,
        headerTitle: "",
        theme: "green",
        orientation: newOrientation,
        pagePreset: newOrientation === "landscape" ? "a4-landscape" : "a4-portrait",
        customWidthMm: newOrientation === "landscape" ? 297 : 210,
        customHeightMm: newOrientation === "landscape" ? 210 : 297,
        blocks: defaultBlocksForOrientation(newOrientation),
      }),
    onSuccess: (res) => {
      setNewName("");
      onChangeDraft(null);
      setSelectedId(res.id);
      invalidateTemplates();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "作成できませんでした"),
  });
  const applyToIssue = useMutation({
    mutationFn: async () => {
      if (!selected) throw new Error("テンプレートがありません");
      return api.updateIssue({ id: issue.id, templateId: selected.id });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["issues"] }),
    onError: (e) => setError(e instanceof Error ? e.message : "適用できませんでした"),
  });

  const move = (index: number, dir: -1 | 1) => {
    const next = [...blocks];
    const target = index + dir;
    if (target < 0 || target >= next.length) return;
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(target, 0, item);
    applyEdit({ blocks: next });
  };

  const setWidth = (index: number, width: Block["width"]) => {
    applyEdit({
      blocks: blocks.map((x, xi) => (xi === index ? { ...x, width } : x)),
    });
  };

  const updateBlockStyle = (
    index: number,
    patch: Partial<Pick<Block, "fontSize" | "textColor" | "bold">>,
  ) => {
    applyEdit({
      blocks: blocks.map((x, xi) => {
        if (xi !== index) return x;
        const next: Block = { ...x };
        if ("fontSize" in patch) {
          if (patch.fontSize === undefined) {
            delete next.fontSize;
          } else {
            next.fontSize = Math.round(
              Math.max(10, Math.min(36, patch.fontSize)),
            );
          }
        }
        if ("textColor" in patch) {
          if (patch.textColor === undefined) {
            delete next.textColor;
          } else {
            next.textColor = patch.textColor;
          }
        }
        if ("bold" in patch) {
          if (patch.bold === undefined) {
            delete next.bold;
          } else {
            next.bold = patch.bold;
          }
        }
        return next;
      }),
    });
  };

  const switchOrientation = (nextOri: Orientation) => {
    if (nextOri === orientation) return;
    if (pagePreset === "custom") {
      const w = nextOri === "landscape" ? Math.max(customWidthMm, customHeightMm) : Math.min(customWidthMm, customHeightMm);
      const h = nextOri === "landscape" ? Math.min(customWidthMm, customHeightMm) : Math.max(customWidthMm, customHeightMm);
      applyEdit({ orientation: nextOri, customWidthMm: w, customHeightMm: h });
      return;
    }
    const nextPreset: PagePreset =
      nextOri === "landscape" ? "a4-landscape" : "a4-portrait";
    const found = PAGE_PRESET_OPTIONS.find((p) => p.key === nextPreset)!;
    applyEdit({
      orientation: nextOri,
      pagePreset: nextPreset,
      customWidthMm: found.widthMm,
      customHeightMm: found.heightMm,
    });
  };

  const presetOptions = PAGE_PRESET_OPTIONS.filter(
    (p) => p.orientation === "both" || p.orientation === orientation,
  );

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <SectionTitle>テンプレートを選ぶ</SectionTitle>
        {templates.length > 0 ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {templates.map((t) => {
              const isSelected = selected?.id === t.id;
              const usedCount = issues.filter((i) => i.templateId === t.id).length;
              const themeMeta = THEMES[t.theme] ?? THEMES.green!;
              return (
                <div
                  key={t.id}
                  className={`flex items-center justify-between gap-2 rounded-[var(--radius)] border p-2.5 ${
                    isSelected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                      : "border-[var(--border)] bg-[var(--surface)]"
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      if (isSelected) return;
                      flushTemplateSave();
                      onChangeDraft(null);
                      setSelectedId(t.id);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    <span
                      className="h-3.5 w-3.5 shrink-0 rounded-full ring-2 ring-white shadow-sm"
                      style={{ backgroundColor: themeMeta.main }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold text-[var(--text)]">
                        {t.name}
                      </span>
                      <span className="block text-xs text-[var(--dim)]">
                        {issue.templateId === t.id
                          ? "この号で使用中"
                          : usedCount > 0
                            ? `${usedCount}件の号で使用中`
                            : "未使用"}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRequestDeleteTemplate(t)}
                    aria-label={`テンプレート「${t.name}」を削除`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-1.5 text-xs font-bold text-[var(--danger)] transition hover:bg-[var(--danger)] hover:text-white"
                  >
                    <Trash2 size={14} /> 削除
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <EmptyNote>テンプレートがまだありません。下から新しいテンプレートを作ってください。</EmptyNote>
        )}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!newName.trim()) {
              setError("テンプレート名を入れてください。");
              return;
            }
            setError(null);
            flushTemplateSave();
            onChangeDraft(null);
            create.mutate();
          }}
        >
          <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            新しいテンプレート名
            <input
              {...FIELDS.createTemplate.name}
              aria-label="新しいテンプレート名"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="例：うちの施設の形"
              className="w-52 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </label>
          <div className="flex flex-col gap-1 text-sm text-[var(--dim)]">
            <span>向き</span>
            <div className="flex overflow-hidden rounded-[var(--radius)] border border-[var(--border)]" role="group" aria-label="新しいテンプレートの向き">
              <button
                type="button"
                aria-pressed={newOrientation === "portrait"}
                onClick={() => setNewOrientation("portrait")}
                className={`px-3 py-2 text-sm font-bold ${
                  newOrientation === "portrait"
                    ? "bg-[var(--accent)] text-white"
                    : "bg-[var(--surface)] text-[var(--text)]"
                }`}
              >
                縦
              </button>
              <button
                type="button"
                aria-pressed={newOrientation === "landscape"}
                onClick={() => setNewOrientation("landscape")}
                className={`px-3 py-2 text-sm font-bold ${
                  newOrientation === "landscape"
                    ? "bg-[var(--accent)] text-white"
                    : "bg-[var(--surface)] text-[var(--text)]"
                }`}
              >
                横
              </button>
            </div>
          </div>
          <button
            type="submit"
            disabled={create.isPending}
            className="inline-flex items-center gap-1 rounded-[var(--radius)] border border-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
          >
            <Plus size={16} /> テンプレートを作る
          </button>
        </form>
      </section>

      {selected && (
        <>
          <section className="flex flex-col gap-3">
            <SectionTitle>名前・ヘッダータイトル・テーマカラー</SectionTitle>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
                テンプレート名
                <input
                  {...FIELDS.updateTemplate.name}
                  aria-label="テンプレート名"
                  value={name}
                  onChange={(e) => applyEdit({ name: e.target.value })}
                  className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
                />
              </label>
              <label className="flex flex-col gap-1 text-sm text-[var(--dim)]">
                おたよりのタイトル（ヘッダーに表示）
                <input
                  {...FIELDS.updateTemplate.headerTitle}
                  aria-label="おたよりのタイトル"
                  value={headerTitle}
                  onChange={(e) => applyEdit({ headerTitle: e.target.value })}
                  placeholder="例：ひまわりだより"
                  className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
                />
              </label>
            </div>
            <p className="text-xs leading-relaxed text-[var(--dim)]">
              ヘッダーのタイトルはテンプレートごとに設定でき、「設定」画面の施設名（連絡先フッターに表示）とは連動せず独立しています。
            </p>
            <div className="flex flex-wrap gap-2">
              {Object.entries(THEMES).map(([key, t]) => (
                <button
                  key={key}
                  type="button"
                  aria-label={`テーマカラー ${t.label}`}
                  onClick={() => applyEdit({ theme: key as typeof theme })}
                  className={`flex items-center gap-2 rounded-full border px-3 py-2 text-sm ${
                    theme === key
                      ? "border-[var(--text)] font-bold"
                      : "border-[var(--border)]"
                  } bg-[var(--surface)] text-[var(--text)]`}
                >
                  <span
                    className="inline-block h-4 w-4 rounded-full"
                    style={{ backgroundColor: t.main }}
                  />
                  {t.label}
                </button>
              ))}
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <SectionTitle>向きと用紙サイズ</SectionTitle>
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="flex overflow-hidden rounded-full border border-[var(--border)]"
                role="group"
                aria-label="用紙の向き"
              >
                <button
                  type="button"
                  aria-pressed={orientation === "portrait"}
                  onClick={() => switchOrientation("portrait")}
                  className={`px-4 py-2 text-sm font-bold ${
                    orientation === "portrait"
                      ? "bg-[var(--accent)] text-white"
                      : "bg-[var(--surface)] text-[var(--text)]"
                  }`}
                >
                  縦
                </button>
                <button
                  type="button"
                  aria-pressed={orientation === "landscape"}
                  onClick={() => switchOrientation("landscape")}
                  className={`px-4 py-2 text-sm font-bold ${
                    orientation === "landscape"
                      ? "bg-[var(--accent)] text-white"
                      : "bg-[var(--surface)] text-[var(--text)]"
                  }`}
                >
                  横
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {presetOptions.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={pagePreset === opt.key}
                    onClick={() =>
                      applyEdit({
                        pagePreset: opt.key,
                        ...(opt.key === "custom"
                          ? {}
                          : { customWidthMm: opt.widthMm, customHeightMm: opt.heightMm }),
                      })
                    }
                    className={`rounded-full border px-3 py-1.5 text-xs font-bold ${
                      pagePreset === opt.key
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            {pagePreset === "custom" && (
              <div className="flex flex-wrap items-end gap-3 rounded-[var(--radius)] bg-[var(--surface-alt)] p-3">
                <label className="flex flex-col gap-1 text-xs font-bold text-[var(--dim)]">
                  幅（mm：80〜420）
                  <input
                    type="number"
                    min={80}
                    max={420}
                    aria-label="用紙の幅（mm）"
                    value={customWidthMm}
                    onChange={(e) => {
                      const w = Number(e.target.value);
                      const nextOri: Orientation =
                        w > customHeightMm ? "landscape" : "portrait";
                      applyEdit({ customWidthMm: w, orientation: nextOri });
                    }}
                    className="w-28 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm font-normal text-[var(--text)]"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-bold text-[var(--dim)]">
                  高さ（mm：80〜420）
                  <input
                    type="number"
                    min={80}
                    max={420}
                    aria-label="用紙の高さ（mm）"
                    value={customHeightMm}
                    onChange={(e) => {
                      const h = Number(e.target.value);
                      const nextOri: Orientation =
                        customWidthMm > h ? "landscape" : "portrait";
                      applyEdit({ customHeightMm: h, orientation: nextOri });
                    }}
                    className="w-28 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm font-normal text-[var(--text)]"
                  />
                </label>
              </div>
            )}
          </section>

          <section className="flex flex-col gap-3">
            <SectionTitle>ブロックの並び</SectionTitle>
            <p className="text-sm text-[var(--dim)]">
              左側のハンドル（⋮⋮）をドラッグ（スマホは指で押さえて移動）するか「↑↓」ボタンで並び替えられます。各ブロックを「半幅」にすると、隣の半幅ブロックと横並びになり、変更内容は自動で保存されます。
            </p>
            {(() => {
              const findTargetBlockIndex = (
                clientX: number,
                clientY: number,
              ): number | null => {
                let hitIndex: number | null = null;
                let closestIndex: number | null = null;
                let closestDist = Number.POSITIVE_INFINITY;
                blocks.forEach((blk, idx) => {
                  const el = blockItemRefs.current.get(blk.key);
                  if (!el) return;
                  const rect = el.getBoundingClientRect();
                  if (
                    clientX >= rect.left &&
                    clientX <= rect.right &&
                    clientY >= rect.top &&
                    clientY <= rect.bottom
                  ) {
                    hitIndex = idx;
                  }
                  const cx = rect.left + rect.width / 2;
                  const cy = rect.top + rect.height / 2;
                  const dist = Math.hypot(clientX - cx, clientY - cy);
                  if (dist < closestDist) {
                    closestDist = dist;
                    closestIndex = idx;
                  }
                });
                return hitIndex ?? closestIndex;
              };

              const finishDrag = () => {
                const { dragIdx, overIdx } = dragStateRef.current;
                dragStateRef.current = { dragIdx: null, overIdx: null };
                setDragIndex(null);
                setOverIndex(null);
                if (
                  dragIdx !== null &&
                  overIdx !== null &&
                  dragIdx !== overIdx
                ) {
                  applyEdit({ blocks: reorderList(blocks, dragIdx, overIdx) });
                }
              };

              return (
                <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {blocks.map((b, i) => {
                    const isDragged = dragIndex === i;
                    const isDropTarget =
                      dragIndex !== null &&
                      overIndex === i &&
                      overIndex !== dragIndex;
                    return (
                      <li
                        key={b.key}
                        ref={(el) => {
                          if (el) blockItemRefs.current.set(b.key, el);
                          else blockItemRefs.current.delete(b.key);
                        }}
                        className={`flex flex-wrap items-center gap-2 rounded-[var(--radius)] border bg-[var(--surface)] p-3 transition ${
                          b.width === "half" ? "" : "md:col-span-2"
                        } ${
                          isDropTarget
                            ? "border-2 border-[var(--accent)] bg-[var(--accent-soft)] shadow-lg ring-2 ring-[var(--accent)]/30"
                            : isDragged
                              ? "border-[var(--accent)] opacity-70 shadow-md ring-2 ring-[var(--accent)]/20"
                              : b.width === "half"
                                ? "border-dashed border-[var(--accent)]"
                                : "border-[var(--border)]"
                        }`}
                      >
                        <button
                          type="button"
                          aria-label={`${BLOCK_LABELS[b.type]}をドラッグして並び替え`}
                          style={{ touchAction: "none" }}
                          onPointerDown={(e) => {
                            if (e.button !== 0 && e.pointerType === "mouse") return;
                            e.preventDefault();
                            try {
                              e.currentTarget.setPointerCapture(e.pointerId);
                            } catch {
                              // Ignore if capture is unsupported
                            }
                            dragStateRef.current = { dragIdx: i, overIdx: i };
                            setDragIndex(i);
                            setOverIndex(i);
                          }}
                          onPointerMove={(e) => {
                            if (dragStateRef.current.dragIdx === null) return;
                            const nextIdx = findTargetBlockIndex(
                              e.clientX,
                              e.clientY,
                            );
                            if (
                              nextIdx !== null &&
                              nextIdx !== dragStateRef.current.overIdx
                            ) {
                              dragStateRef.current = {
                                dragIdx: dragStateRef.current.dragIdx,
                                overIdx: nextIdx,
                              };
                              setOverIndex(nextIdx);
                            }
                          }}
                          onPointerUp={finishDrag}
                          onPointerCancel={finishDrag}
                          className="inline-flex shrink-0 cursor-grab items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-alt)] px-1.5 py-2 text-[var(--dim)] active:cursor-grabbing"
                        >
                          <GripVertical size={17} />
                        </button>
                        <span className="text-sm font-bold text-[var(--text)]">
                          {BLOCK_LABELS[b.type]}
                        </span>
                  {(b.type === "events" || b.type === "birthdays") && (
                    <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">
                      固定データ・自動で埋まる
                    </span>
                  )}
                  {b.type === "footer" && (
                    <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">
                      {b.footerText !== undefined ? "このテンプレートで編集済み" : "既定：施設設定の連絡先"}
                    </span>
                  )}
                  {b.type !== "header" && b.type !== "footer" && (
                    <input
                      aria-label={`${BLOCK_LABELS[b.type]}の見出し`}
                      value={b.heading}
                      onChange={(e) => {
                        const next = blocks.map((x, xi) =>
                          xi === i ? { ...x, heading: e.target.value } : x,
                        );
                        applyEdit({ blocks: next });
                      }}
                      placeholder="見出し"
                      className="min-w-[7rem] flex-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]"
                    />
                  )}
                  {b.type !== "header" && (
                    <div
                      className="flex shrink-0 overflow-hidden rounded-full border border-[var(--border)]"
                      role="group"
                      aria-label={`${BLOCK_LABELS[b.type]}の幅`}
                    >
                      <button
                        type="button"
                        aria-pressed={b.width !== "half"}
                        aria-label={`${BLOCK_LABELS[b.type]}を全幅にする`}
                        onClick={() => setWidth(i, "full")}
                        className={`px-2.5 py-1 text-xs font-bold ${
                          b.width !== "half"
                            ? "bg-[var(--accent)] text-white"
                            : "bg-[var(--surface)] text-[var(--dim)]"
                        }`}
                      >
                        全幅
                      </button>
                      <button
                        type="button"
                        aria-pressed={b.width === "half"}
                        aria-label={`${BLOCK_LABELS[b.type]}を半幅にする`}
                        onClick={() => setWidth(i, "half")}
                        className={`px-2.5 py-1 text-xs font-bold ${
                          b.width === "half"
                            ? "bg-[var(--accent)] text-white"
                            : "bg-[var(--surface)] text-[var(--dim)]"
                        }`}
                      >
                        半幅
                      </button>
                    </div>
                  )}
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-expanded={openStyleKey === b.key}
                      aria-label={`${BLOCK_LABELS[b.type]}の文字スタイル`}
                      onClick={() =>
                        setOpenStyleKey((cur) => (cur === b.key ? null : b.key))
                      }
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold ${
                        openStyleKey === b.key || hasBlockStyle(b)
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                      }`}
                    >
                      <Type size={13} />
                      文字
                      {b.textColor && (
                        <span
                          className="inline-block h-2.5 w-2.5 rounded-full border border-black/20"
                          style={{ backgroundColor: b.textColor }}
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label="ブロックを上へ"
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                      className="rounded-full p-2 text-[var(--dim)] disabled:opacity-30"
                    >
                      <ArrowUp size={16} />
                    </button>
                    <button
                      type="button"
                      aria-label="ブロックを下へ"
                      disabled={i === blocks.length - 1}
                      onClick={() => move(i, 1)}
                      className="rounded-full p-2 text-[var(--dim)] disabled:opacity-30"
                    >
                      <ArrowDown size={16} />
                    </button>
                    <button
                      type="button"
                      aria-label="ブロックを削除"
                      onClick={() =>
                        applyEdit({
                          blocks: blocks.filter((_, xi) => xi !== i),
                        })
                      }
                      className="rounded-full p-2 text-[var(--dim)]"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                  {openStyleKey === b.key && (() => {
                    const sizePresets =
                      b.type === "header"
                        ? HEADER_SIZE_PRESETS
                        : BODY_SIZE_PRESETS;
                    const defaultBold = isDefaultBoldBlock(b.type);
                    const effectiveBold =
                      b.bold !== undefined ? b.bold : defaultBold;
                    const styled = hasBlockStyle(b);
                    return (
                      <div className="mt-1 flex w-full flex-col gap-2.5 border-t border-[var(--border)] pt-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="w-16 shrink-0 text-xs font-bold text-[var(--dim)]">
                            文字サイズ
                          </span>
                          <button
                            type="button"
                            aria-pressed={b.fontSize === undefined}
                            onClick={() =>
                              updateBlockStyle(i, { fontSize: undefined })
                            }
                            className={`rounded-full border px-2.5 py-1 text-xs font-bold ${
                              b.fontSize === undefined
                                ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                            }`}
                          >
                            標準
                          </button>
                          {sizePresets.map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              aria-pressed={b.fontSize === preset.px}
                              onClick={() =>
                                updateBlockStyle(i, { fontSize: preset.px })
                              }
                              className={`rounded-full border px-2.5 py-1 text-xs font-bold ${
                                b.fontSize === preset.px
                                  ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                              }`}
                            >
                              {preset.label}({preset.px})
                            </button>
                          ))}
                          <label className="inline-flex items-center gap-1 text-xs text-[var(--dim)]">
                            <input
                              type="number"
                              min={10}
                              max={36}
                              step={1}
                              aria-label={`${BLOCK_LABELS[b.type]}の文字サイズ(px)`}
                              value={b.fontSize ?? ""}
                              placeholder="標準"
                              onChange={(e) => {
                                const raw = e.target.value.trim();
                                if (!raw) {
                                  updateBlockStyle(i, { fontSize: undefined });
                                  return;
                                }
                                const num = Number(raw);
                                if (Number.isFinite(num)) {
                                  updateBlockStyle(i, { fontSize: num });
                                }
                              }}
                              className="w-16 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)]"
                            />
                            <span>px</span>
                          </label>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="w-16 shrink-0 text-xs font-bold text-[var(--dim)]">
                            文字の色
                          </span>
                          <button
                            type="button"
                            aria-pressed={b.textColor === undefined}
                            onClick={() =>
                              updateBlockStyle(i, { textColor: undefined })
                            }
                            className={`rounded-full border px-2.5 py-1 text-xs font-bold ${
                              b.textColor === undefined
                                ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                            }`}
                          >
                            標準
                          </button>
                          {BLOCK_COLOR_PALETTE.map((c) => (
                            <button
                              key={c.hex}
                              type="button"
                              aria-label={`${BLOCK_LABELS[b.type]}の色 ${c.label}`}
                              aria-pressed={b.textColor === c.hex}
                              title={c.label}
                              onClick={() =>
                                updateBlockStyle(i, { textColor: c.hex })
                              }
                              className={`h-7 w-7 rounded-full border-2 transition ${
                                b.textColor === c.hex
                                  ? "scale-110 border-[var(--text)] ring-2 ring-[var(--accent)]/40"
                                  : "border-white shadow-sm"
                              }`}
                              style={{ backgroundColor: c.hex }}
                            />
                          ))}
                          <label className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)]">
                            <input
                              type="color"
                              aria-label={`${BLOCK_LABELS[b.type]}の文字色を自由に指定`}
                              value={b.textColor ?? "#26241f"}
                              onChange={(e) =>
                                updateBlockStyle(i, {
                                  textColor: e.target.value.toLowerCase(),
                                })
                              }
                              className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
                            />
                            <span>自由指定</span>
                          </label>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="w-16 shrink-0 text-xs font-bold text-[var(--dim)]">
                              太字
                            </span>
                            <button
                              type="button"
                              aria-pressed={effectiveBold}
                              aria-label={`${BLOCK_LABELS[b.type]}の太字`}
                              onClick={() => {
                                const nextBold = !effectiveBold;
                                updateBlockStyle(i, {
                                  bold:
                                    nextBold === defaultBold
                                      ? undefined
                                      : nextBold,
                                });
                              }}
                              className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-bold ${
                                effectiveBold
                                  ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                              }`}
                            >
                              <Bold size={13} />
                              {effectiveBold ? "太字オン" : "太字オフ"}
                            </button>
                          </div>
                          {styled && (
                            <button
                              type="button"
                              onClick={() =>
                                updateBlockStyle(i, {
                                  fontSize: undefined,
                                  textColor: undefined,
                                  bold: undefined,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-bold text-[var(--dim)]"
                            >
                              <RotateCcw size={12} />
                              スタイルを標準に戻す
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                  {b.type === "footer" && (
                    <div className="mt-1 flex w-full flex-col gap-1.5 border-t border-[var(--border)] pt-2">
                      <label className="flex flex-col gap-1 text-xs font-bold text-[var(--dim)]">
                        連絡先フッターの文面（複数行可・テンプレートに保存されます。施設名は「設定」画面から入ります）
                        <textarea
                          aria-label="連絡先フッターの文面"
                          rows={3}
                          maxLength={1000}
                          value={b.footerText !== undefined ? b.footerText : contactText}
                          onChange={(e) => {
                            const next = blocks.map((x, xi) =>
                              xi === i ? { ...x, footerText: e.target.value } : x,
                            );
                            applyEdit({ blocks: next });
                          }}
                          placeholder="例：TEL 03-0000-0000（平日 14:00〜18:00）"
                          className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm font-normal text-[var(--text)]"
                        />
                      </label>
                      {b.footerText !== undefined && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = blocks.map((x, xi) => {
                              if (xi !== i) return x;
                              const rest = { ...x };
                              delete rest.footerText;
                              return rest;
                            });
                            applyEdit({ blocks: next });
                          }}
                          className="self-start text-xs font-bold text-[var(--accent)]"
                        >
                          施設設定の連絡先に戻す
                        </button>
                      )}
                    </div>
                  )}
                </li>
                    );
                  })}
                </ul>
              );
            })()}
            <div className="flex flex-wrap gap-2">
              {(Object.keys(BLOCK_LABELS) as Block["type"][]).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => applyEdit({ blocks: [...blocks, newBlock(type)] })}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--text)]"
                >
                  <Plus size={14} /> {BLOCK_LABELS[type]}
                </button>
              ))}
            </div>
          </section>

          <section className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={save.isPending || (!dirty && saveStatus !== "error")}
              onClick={() => scheduleTemplateSave(true)}
              className="rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
            >
              今すぐ保存
            </button>
            <SaveStatusBadge status={saveStatus} />
            <button
              type="button"
              disabled={applyToIssue.isPending || issue.templateId === selected.id}
              onClick={() => {
                setError(null);
                applyToIssue.mutate();
              }}
              className="rounded-[var(--radius)] border border-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
            >
              {issue.templateId === selected.id
                ? "この号で使用中です"
                : `この号（${issue.month}月号）に使う`}
            </button>
            <button
              type="button"
              onClick={() => onRequestDeleteTemplate(selected)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-4 py-2 text-sm font-bold text-[var(--danger)] transition hover:bg-[var(--danger)] hover:text-white"
            >
              <Trash2 size={15} /> このテンプレートを削除
            </button>
          </section>
        </>
      )}
      <ErrorNote message={error} />
    </div>
  );
}

/* ---------------- Newsletter preview ---------------- */

function newsletterTitleClass(title: string, cssWidth: number): string {
  const len = title.trim().length;
  if (cssWidth <= 460) {
    if (len <= 11) return "whitespace-nowrap text-[18px]";
    if (len <= 15) return "whitespace-nowrap text-[16px]";
    if (len <= 18) return "whitespace-nowrap text-[14px]";
    return "[text-wrap:balance] break-normal text-[14px]";
  }
  const landscape = cssWidth >= 760;
  if (len <= 12) return "whitespace-nowrap text-xl sm:text-2xl";
  if (len <= (landscape ? 24 : 18)) return "whitespace-nowrap text-[15px] sm:text-xl";
  if (len <= (landscape ? 30 : 22)) return "whitespace-nowrap text-[14px] sm:text-lg";
  return "[text-wrap:balance] break-normal text-[14px] sm:text-lg";
}

function RichRuns({ runs }: { runs: RichRun[] }) {
  return (
    <>
      {runs.map((r, idx) => {
        const hasStyle =
          r.color !== undefined ||
          r.fontSize !== undefined ||
          r.bold !== undefined;
        if (!hasStyle) {
          return <span key={idx}>{r.text}</span>;
        }
        const style: React.CSSProperties = {};
        if (r.color !== undefined) style.color = r.color;
        if (r.fontSize !== undefined) style.fontSize = `${r.fontSize}px`;
        if (r.bold === true) style.fontWeight = 700;
        else if (r.bold === false) style.fontWeight = 400;
        return (
          <span key={idx} style={style}>
            {r.text}
          </span>
        );
      })}
    </>
  );
}

function NewsletterSheet({
  issue,
  template,
  facilityName,
  contactText,
  usePhotos,
  photos,
  events,
  birthdays,
  exactSize,
}: {
  issue: Issue;
  template: Template | null;
  facilityName: string;
  contactText: string;
  usePhotos: boolean;
  photos: Photo[];
  events: EventItem[];
  birthdays: Birthday[];
  exactSize?: { width: number; height: number };
}) {
  const theme = THEMES[template?.theme ?? "green"] ?? THEMES.green!;
  const spec = resolvePageSpec(template);
  const headerTitle = template?.headerTitle?.trim() || "おたより";
  const blocks: Block[] = template?.blocks ?? [
    { key: "d-header", type: "header", heading: "", width: "full" },
    { key: "d-main", type: "main", heading: "今月の様子", width: "full" },
    { key: "d-notice", type: "notice", heading: "お知らせ", width: "full" },
    { key: "d-photos", type: "photos", heading: "写真", width: "full" },
    { key: "d-events", type: "events", heading: "来月の予定", width: "half" },
    { key: "d-birthdays", type: "birthdays", heading: "お誕生日", width: "half" },
  ];
  const monthBirthdays = birthdays.filter((b) => b.month === issue.month);
  const paragraphs = splitRichParagraphs(
    issue.mainText,
    issue.inlineStyles?.mainText,
  );
  const noticeParagraphs = splitRichParagraphs(
    issue.noticeText,
    issue.inlineStyles?.noticeText,
  );
  const requestParagraphs = splitRichParagraphs(
    issue.requestText,
    issue.inlineStyles?.requestText,
  );
  const messageParagraphs = splitRichParagraphs(
    issue.messageText,
    issue.inlineStyles?.messageText,
  );
  const mainHeadingRuns = issue.heading
    ? buildRichRuns(issue.heading, issue.inlineStyles?.heading)
    : null;

  const headingStyle = (text: React.ReactNode, block?: Block) => {
    const color = block?.textColor ?? theme.main;
    const style: React.CSSProperties = { color };
    if (block?.fontSize !== undefined) {
      style.fontSize = `${Math.max(13, Math.round(block.fontSize + 2))}px`;
    }
    if (block?.bold === false) {
      style.fontWeight = 500;
    }
    return (
      <h3
        className={`font-display mb-2 flex items-center gap-1.5 leading-snug ${
          block?.fontSize !== undefined ? "" : "text-[15px]"
        } ${block?.bold === false ? "" : "font-bold"}`}
        style={style}
      >
        <Star size={15} fill={color} strokeWidth={0} className="shrink-0" />
        <span className="min-w-0 flex-1">{text}</span>
      </h3>
    );
  };

  const renderBlock = (b: Block, inHalfRow = false) => {
          if (b.type === "header") {
            const fiscalAndLabel = [issue.fiscalYear, issue.issueLabel]
              .filter(Boolean)
              .join(" ");
            const headerTitleStyle: React.CSSProperties = {};
            if (b.fontSize !== undefined) {
              headerTitleStyle.fontSize = `${b.fontSize}px`;
            }
            if (b.textColor !== undefined) {
              headerTitleStyle.color = b.textColor;
            }
            if (b.bold === true) {
              headerTitleStyle.fontWeight = 900;
            } else if (b.bold === false) {
              headerTitleStyle.fontWeight = 500;
            }
            return (
              <header
                key={b.key}
                className={`flex ${
                  !exactSize ? "flex-wrap sm:flex-nowrap " : ""
                }items-start justify-between gap-2 sm:gap-3 border-b-4 pb-3`}
                style={{ borderColor: theme.main }}
              >
                <div
                  className={`min-w-0 flex-1 ${
                    !exactSize && headerTitle.length > 10
                      ? "max-sm:flex-none max-sm:w-full"
                      : ""
                  }`}
                >
                  <p
                    className={`font-display leading-tight ${
                      b.bold === undefined ? "font-black " : ""
                    }${
                      b.fontSize !== undefined
                        ? "[text-wrap:balance] break-normal"
                        : newsletterTitleClass(headerTitle, spec.cssWidth)
                    }`}
                    style={
                      Object.keys(headerTitleStyle).length > 0
                        ? headerTitleStyle
                        : undefined
                    }
                  >
                    {headerTitle}
                  </p>
                  <p
                    className="font-display whitespace-nowrap text-base font-bold"
                    style={{ color: theme.main }}
                  >
                    {issue.year}年{issue.month}月号
                  </p>
                </div>
                <div className="shrink-0 max-sm:ml-auto text-right text-xs leading-relaxed text-[#6f6a5e]">
                  {fiscalAndLabel && (
                    <p className="whitespace-nowrap">{fiscalAndLabel}</p>
                  )}
                  {issue.publishDate && (
                    <p className="whitespace-nowrap">発行日：{issue.publishDate}</p>
                  )}
                </div>
              </header>
            );
          }
          const bodyStyle = blockTextStyle(b);
          if (b.type === "main") {
            return (
              <section key={b.key}>
                {headingStyle(
                  mainHeadingRuns ? (
                    <RichRuns runs={mainHeadingRuns} />
                  ) : (
                    b.heading || "今月の様子"
                  ),
                  b,
                )}
                {paragraphs.length > 0 ? (
                  <div className="flex flex-col gap-2">
                    {paragraphs.map((p, i) => (
                      <p
                        key={i}
                        className={`whitespace-pre-wrap leading-relaxed ${b.fontSize === undefined ? "text-[13px]" : ""}`}
                        style={bodyStyle}
                      >
                        <RichRuns runs={p} />
                      </p>
                    ))}
                  </div>
                ) : (
                  <p className="text-[13px] text-[#a89f8d]">
                    （本文はまだ書かれていません。「本文」タブで下書きを作れます）
                  </p>
                )}
              </section>
            );
          }
          if (b.type === "photos") {
            if (!usePhotos) return null;
            const photoGridCols = inHalfRow
              ? "grid-cols-2"
              : spec.orientation === "landscape"
                ? "grid-cols-4"
                : "grid-cols-3";
            return (
              <section key={b.key}>
                {headingStyle(b.heading || "写真", b)}
                {photos.length > 0 ? (
                  <div className={`grid ${photoGridCols} gap-2`}>
                    {photos.map((p) => (
                      <figure key={p.id}>
                        <img
                          src={p.url}
                          alt={p.caption || "活動の写真"}
                          loading={exactSize ? "eager" : "lazy"}
                          decoding={exactSize ? "sync" : "async"}
                          className="aspect-[4/3] w-full rounded object-cover"
                        />
                        {p.caption && (
                          <figcaption
                            className={`mt-0.5 px-1 py-0.5 text-center ${
                              b.fontSize === undefined ? "text-[11px] " : ""
                            }${b.bold === false ? "" : "font-bold"}`}
                            style={{ backgroundColor: "#fdf3c4", ...bodyStyle }}
                          >
                            {p.caption}
                          </figcaption>
                        )}
                      </figure>
                    ))}
                  </div>
                ) : (
                  <p className="text-[13px] text-[#a89f8d]">
                    （写真はまだありません。「素材」タブで追加できます）
                  </p>
                )}
              </section>
            );
          }
          if (b.type === "events") {
            return (
              <section
                key={b.key}
                className="rounded p-3"
                style={{ backgroundColor: theme.soft }}
              >
                {headingStyle(b.heading || "予定", b)}
                {events.length > 0 ? (
                  <ul className="flex flex-col gap-1">
                    {events.map((ev) => (
                      <li
                        key={ev.id}
                        className={`flex gap-2 ${b.fontSize === undefined ? "text-[13px]" : ""}`}
                        style={bodyStyle}
                      >
                        <span
                          className="shrink-0 font-bold"
                          style={{ color: b.textColor ?? theme.main }}
                        >
                          {formatEventDate(ev.date)}
                        </span>
                        <span>{ev.title}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[13px] text-[#a89f8d]">
                    （予定はまだ登録されていません）
                  </p>
                )}
              </section>
            );
          }
          if (b.type === "notice") {
            return (
              <section
                key={b.key}
                className="rounded border-2 p-3"
                style={{ borderColor: theme.main }}
              >
                {headingStyle(b.heading || "お知らせ", b)}
                {noticeParagraphs.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    {noticeParagraphs.map((p, i) => (
                      <p
                        key={i}
                        className={`whitespace-pre-wrap leading-relaxed ${
                          b.fontSize === undefined ? "text-[13px] " : ""
                        }${b.bold === undefined ? "font-bold" : ""}`}
                        style={bodyStyle}
                      >
                        <RichRuns runs={p} />
                      </p>
                    ))}
                  </div>
                ) : (
                  <p className="text-[13px] text-[#a89f8d]">
                    （お知らせはまだ書かれていません。「本文」タブで書けます）
                  </p>
                )}
              </section>
            );
          }
          if (b.type === "request") {
            return (
              <section
                key={b.key}
                className="rounded p-3"
                style={{ backgroundColor: theme.soft }}
              >
                {headingStyle(b.heading || "お願い・持ち物", b)}
                {requestParagraphs.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    {requestParagraphs.map((p, i) => (
                      <p
                        key={i}
                        className={`whitespace-pre-wrap leading-relaxed ${b.fontSize === undefined ? "text-[13px]" : ""}`}
                        style={bodyStyle}
                      >
                        <RichRuns runs={p} />
                      </p>
                    ))}
                  </div>
                ) : (
                  <p className="text-[13px] text-[#a89f8d]">
                    （お願い・持ち物はまだ書かれていません。「本文」タブで書けます）
                  </p>
                )}
              </section>
            );
          }
          if (b.type === "message") {
            return (
              <section key={b.key}>
                {headingStyle(b.heading || "ひとこと", b)}
                {messageParagraphs.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    {messageParagraphs.map((p, i) => (
                      <p
                        key={i}
                        className={`whitespace-pre-wrap leading-relaxed ${b.fontSize === undefined ? "text-[13px]" : ""}`}
                        style={bodyStyle}
                      >
                        <RichRuns runs={p} />
                      </p>
                    ))}
                  </div>
                ) : (
                  <p className="text-[13px] text-[#a89f8d]">
                    （ひとことはまだ書かれていません。「本文」タブで書けます）
                  </p>
                )}
              </section>
            );
          }
          if (b.type === "footer") {
            const effectiveContact =
              b.footerText !== undefined ? b.footerText : contactText;
            const footerNameStyle: React.CSSProperties = {};
            if (b.fontSize !== undefined) {
              footerNameStyle.fontSize = `${b.fontSize + 2}px`;
            }
            if (b.textColor !== undefined) {
              footerNameStyle.color = b.textColor;
            }
            if (b.bold === false) {
              footerNameStyle.fontWeight = 500;
            } else if (b.bold === true) {
              footerNameStyle.fontWeight = 700;
            }
            const footerContactStyle: React.CSSProperties = {};
            if (b.fontSize !== undefined) {
              footerContactStyle.fontSize = `${b.fontSize}px`;
            }
            if (b.textColor !== undefined) {
              footerContactStyle.color = b.textColor;
            }
            if (b.bold === true) {
              footerContactStyle.fontWeight = 700;
            } else if (b.bold === false) {
              footerContactStyle.fontWeight = 400;
            }
            return (
              <footer
                key={b.key}
                className="mt-auto border-t-2 pt-2 text-center"
                style={{ borderColor: theme.main }}
              >
                <p
                  className={`font-display ${
                    b.fontSize === undefined ? "text-[13px] " : ""
                  }${b.bold === false ? "" : "font-bold"}`}
                  style={
                    Object.keys(footerNameStyle).length > 0
                      ? footerNameStyle
                      : undefined
                  }
                >
                  {facilityName || "（施設名は「設定」画面で登録できます）"}
                </p>
                {effectiveContact ? (
                  <p
                    className={`whitespace-pre-wrap leading-relaxed ${
                      b.fontSize === undefined ? "text-[11px] " : ""
                    }${b.textColor === undefined ? "text-[#6f6a5e]" : ""}`}
                    style={
                      Object.keys(footerContactStyle).length > 0
                        ? footerContactStyle
                        : undefined
                    }
                  >
                    {effectiveContact}
                  </p>
                ) : (
                  <p className="text-[11px] text-[#a89f8d]">
                    （連絡先は「テンプレート」画面の連絡先フッター、または「設定」画面の施設設定で登録できます）
                  </p>
                )}
              </footer>
            );
          }
          return (
            <section
              key={b.key}
              className="rounded p-3"
              style={{ backgroundColor: theme.soft }}
            >
              {headingStyle(b.heading || "お誕生日", b)}
              {monthBirthdays.length > 0 ? (
                <ul className="flex flex-col gap-1">
                  {monthBirthdays.map((bd) => (
                    <li
                      key={bd.id}
                      className={b.fontSize === undefined ? "text-[13px]" : undefined}
                      style={bodyStyle}
                    >
                      {bd.month}月{bd.day}日　{bd.name}さん
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[13px] text-[#a89f8d]">
                  （{issue.month}月生まれの登録はありません）
                </p>
              )}
            </section>
          );
  };

  // Consecutive half-width blocks pair up into a two-column row (like the
  // 「予定｜お誕生日」 two boxes at the bottom of a real club newsletter).
  const visibleBlocks = blocks.filter(
    (b) => !(b.type === "photos" && !usePhotos),
  );
  type SheetRow =
    | { kind: "full"; block: Block }
    | { kind: "half"; blocks: Block[] };
  const rows: SheetRow[] = [];
  for (const b of visibleBlocks) {
    if (b.width === "half" && b.type !== "header") {
      const last = rows[rows.length - 1];
      if (last && last.kind === "half" && last.blocks.length < 2) {
        last.blocks.push(b);
      } else {
        rows.push({ kind: "half", blocks: [b] });
      }
    } else {
      rows.push({ kind: "full", block: b });
    }
  }

  return (
    <div
      className={`print-sheet bg-white text-[#26241f] ${exactSize ? "" : "mx-auto w-full shadow-md"}`}
      style={
        exactSize
          ? {
              width: exactSize.width,
              height: exactSize.height,
              overflow: "hidden",
            }
          : {
              maxWidth: spec.cssWidth,
              aspectRatio: `${spec.widthMm} / ${spec.heightMm}`,
              overflow: "hidden",
            }
      }
    >
      <div className="flex h-full flex-col gap-3 overflow-hidden p-4 sm:p-5">
        {rows.map((row) =>
          row.kind === "full" ? (
            renderBlock(row.block, false)
          ) : (
            <div
              key={row.blocks.map((x) => x.key).join("+")}
              className={`grid grid-cols-2 items-start ${spec.orientation === "landscape" ? "gap-4" : "gap-3"}`}
            >
              {row.blocks.map((b) => (
                <div key={b.key} className="min-w-0">
                  {renderBlock(b, true)}
                </div>
              ))}
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function PreviewTab({
  issue,
  templates,
  templateDraft,
  facilityName,
  contactText,
  usePhotos,
  onGoTemplate,
}: {
  issue: Issue;
  templates: Template[];
  templateDraft: TemplateDraft | null;
  facilityName: string;
  contactText: string;
  usePhotos: boolean;
  onGoTemplate: () => void;
}) {
  const [exporting, setExporting] = useState<"pdf" | "png" | null>(null);
  const [exportPhotos, setExportPhotos] = useState<Photo[] | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastExport, setLastExport] = useState<ExportDownloadResult | null>(null);
  const lastBlobUrlRef = useRef<string | null>(null);
  const exportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      if (lastBlobUrlRef.current) {
        URL.revokeObjectURL(lastBlobUrlRef.current);
        lastBlobUrlRef.current = null;
      }
    };
  }, []);
  const savedTemplate =
    templates.find((t) => t.id === issue.templateId) ?? templates[0] ?? null;
  const template: Template | null = templateDraft
    ? {
        id: templateDraft.templateId,
        name: templateDraft.name,
        headerTitle: templateDraft.headerTitle,
        theme: templateDraft.theme,
        orientation: templateDraft.orientation,
        pagePreset: templateDraft.pagePreset,
        customWidthMm: templateDraft.customWidthMm,
        customHeightMm: templateDraft.customHeightMm,
        blocks: templateDraft.blocks,
      }
    : savedTemplate;
  const spec = useMemo(
    () =>
      resolvePageSpec(
        template
          ? {
              orientation: template.orientation,
              pagePreset: template.pagePreset,
              customWidthMm: template.customWidthMm,
              customHeightMm: template.customHeightMm,
            }
          : null,
      ),
    [
      template?.orientation,
      template?.pagePreset,
      template?.customWidthMm,
      template?.customHeightMm,
    ],
  );
  const photos = useQuery({
    queryKey: ["photos", issue.id],
    queryFn: () => api.listPhotos({ issueId: issue.id }),
    enabled: usePhotos,
  });
  const events = useQuery({
    queryKey: ["events", issue.id],
    queryFn: () => api.listEvents({ issueId: issue.id }),
  });
  const birthdays = useQuery({
    queryKey: ["birthdays"],
    queryFn: () => api.listBirthdays({}),
  });

  const photosRef = useRef<Photo[]>([]);
  photosRef.current = photos.data?.photos ?? [];

  useEffect(() => {
    if (!usePhotos) return;
    const list = photos.data?.photos ?? [];
    if (list.length === 0) return;
    void api.resolvePhotosForExport(list).catch(() => undefined);
  }, [usePhotos, photos.data?.photos]);

  const exportMetaRef = useRef({
    spec,
    usePhotos,
    year: issue.year,
    month: issue.month,
  });
  exportMetaRef.current = {
    spec,
    usePhotos,
    year: issue.year,
    month: issue.month,
  };

  useEffect(() => {
    if (!exporting) return;
    let cancelled = false;
    const run = async () => {
      try {
        const meta = exportMetaRef.current;
        const resolved = meta.usePhotos
          ? await api.resolvePhotosForExport(photosRef.current)
          : [];
        if (cancelled) return;
        setExportPhotos(resolved);
        await new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        );
        if (cancelled) return;
        const el = exportRef.current;
        if (!el) throw new Error("書き出し用のプレビューを生成できませんでした");
        await waitForImages(el);
        const baseName = `おたより_${meta.year}年${meta.month}月号`;
        const result =
          exporting === "pdf"
            ? await downloadNewsletterPdf(el, `${baseName}.pdf`, meta.spec)
            : await downloadNewsletterPng(el, `${baseName}.png`, meta.spec);
        if (cancelled) {
          URL.revokeObjectURL(result.blobUrl);
          return;
        }
        if (lastBlobUrlRef.current && lastBlobUrlRef.current !== result.blobUrl) {
          URL.revokeObjectURL(lastBlobUrlRef.current);
        }
        lastBlobUrlRef.current = result.blobUrl;
        setLastExport(result);
      } catch (e) {
        if (!cancelled) {
          setExportError(
            e instanceof Error && e.message
              ? e.message
              : "ファイルを書き出せませんでした。もう一度お試しください。",
          );
        }
      } finally {
        if (!cancelled) {
          setExporting(null);
          setExportPhotos(null);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [exporting]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-[var(--surface-alt)] px-3 py-1.5 text-xs font-bold text-[var(--text)]">
          向き：{spec.orientation === "landscape" ? "横" : "縦"} ・ {spec.label}
        </span>
        <button
          type="button"
          onClick={onGoTemplate}
          className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-bold text-[var(--accent)]"
        >
          向き・サイズを変える
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={exporting !== null || (usePhotos && photos.isLoading)}
          onClick={() => {
            setExportError(null);
            setExporting("pdf");
          }}
          className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
        >
          <Download size={16} />{" "}
          {exporting === "pdf"
            ? "PDF作成中…"
            : `PDFをダウンロード（${spec.orientation === "landscape" ? "横" : "縦"}）`}
        </button>
        <button
          type="button"
          disabled={exporting !== null || (usePhotos && photos.isLoading)}
          onClick={() => {
            setExportError(null);
            setExporting("png");
          }}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)] bg-[var(--surface)] px-4 py-2 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
        >
          <Download size={16} />{" "}
          {exporting === "png"
            ? "PNG作成中…"
            : `PNGをダウンロード（${spec.pngWidth}×${spec.pngHeight}）`}
        </button>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-bold text-[var(--text)]"
        >
          <Printer size={16} /> 印刷する
        </button>
      </div>
      {lastExport && (
        <p
          role="status"
          className="rounded-[var(--radius)] bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--text)]"
        >
          「{lastExport.filename}」を作成しました（自動で保存されない場合は{" "}
          <a
            href={lastExport.blobUrl}
            download={lastExport.filename}
            className="font-bold text-[var(--accent)] underline"
          >
            こちらから保存
          </a>
          ）
        </p>
      )}
      <ErrorNote message={exportError} />
      <p className="text-sm text-[var(--dim)]">
        出力について：テンプレートで選んだ向き・サイズ（{spec.label}）に合わせて PDF または PNG としてファイルに保存できます。
      </p>
      <div className="rounded-[var(--radius)] bg-[var(--surface-alt)] p-3 sm:p-5">
        <NewsletterSheet
          issue={issue}
          template={template}
          facilityName={facilityName}
          contactText={contactText}
          usePhotos={usePhotos}
          photos={photos.data?.photos ?? []}
          events={events.data?.events ?? []}
          birthdays={birthdays.data?.birthdays ?? []}
        />
      </div>
      {exporting && exportPhotos !== null && (
        <div
          aria-hidden="true"
          style={{
            position: "fixed",
            left: -10000,
            top: 0,
            pointerEvents: "none",
          }}
        >
          <div ref={exportRef}>
            <NewsletterSheet
              issue={issue}
              template={template}
              facilityName={facilityName}
              contactText={contactText}
              usePhotos={usePhotos}
              photos={exportPhotos}
              events={events.data?.events ?? []}
              birthdays={birthdays.data?.birthdays ?? []}
              exactSize={{ width: spec.cssWidth, height: spec.cssHeight }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- Home / Dashboard ---------------- */

function MiniPreview({ issue, template, memoCount, photoCount }: { issue: Issue; template: Template | null; memoCount: number; photoCount: number }) {
  const theme = THEMES[template?.theme ?? "green"] ?? THEMES.green!;
  return (
    <div className="relative aspect-[4/3] w-full overflow-hidden bg-white" aria-hidden="true">
      <div className="flex h-full flex-col p-3">
        <div className="flex items-start justify-between border-b-[3px] pb-2" style={{ borderColor: theme.main }}>
          <div>
            <p className="font-display text-[13px] font-black leading-tight text-[#26241f]">{template?.headerTitle?.trim() || "おたより"}</p>
            <p className="font-display text-[11px] font-bold" style={{ color: theme.main }}>{issue.year}年{issue.month}月号</p>
          </div>
          <span className="rounded-full px-2 py-0.5 text-[10px] font-bold text-white" style={{ backgroundColor: theme.main }}>{issue.issueLabel || "号"}</span>
        </div>
        <div className="mt-2 space-y-1.5">
          <div className="h-2 w-3/4 rounded-full" style={{ backgroundColor: theme.soft }} />
          <div className="h-2 w-full rounded-full bg-[#f0ebe0]" />
          <div className="h-2 w-5/6 rounded-full bg-[#f0ebe0]" />
          <div className="h-2 w-2/3 rounded-full bg-[#f0ebe0]" />
        </div>
        {photoCount > 0 ? (
          <div className="mt-3 grid grid-cols-3 gap-1.5">
            {[0,1,2].map((i) => (<div key={i} className="aspect-[4/3] rounded-md" style={{ backgroundColor: i===0 ? theme.soft : "#f3eee3" }} />))}
          </div>
        ) : (
          <div className="mt-3 rounded-lg p-2" style={{ backgroundColor: theme.soft }}>
            <div className="h-1.5 w-1/2 rounded-full bg-white/80" />
            <div className="mt-1.5 h-1.5 w-2/3 rounded-full bg-white/70" />
          </div>
        )}
        <p className="mt-auto pt-2 text-[10px] font-bold" style={{ color: theme.main }}>{memoCount > 0 ? `メモ ${memoCount}件から作成中` : "これから素材を集めます"}</p>
      </div>
    </div>
  );
}

type QuickAction = "new-issue" | "materials" | "template" | "draft";

function HomeDashboard({
  issues, templates, facilityName, usePhotos, searchQuery, onOpenIssue, onQuickAction, onSelectTemplate, onRequestDeleteIssue, onRequestDeleteTemplate,
}: {
  issues: Issue[]; templates: Template[]; facilityName: string; usePhotos: boolean; searchQuery: string;
  onOpenIssue: (id: number, tab: TabKey) => void; onQuickAction: (a: QuickAction) => void; onSelectTemplate: (t: Template) => void;
  onRequestDeleteIssue: (issue: Issue) => void; onRequestDeleteTemplate: (template: Template) => void;
}) {
  const memoQueries = useQueries({ queries: issues.map((i) => ({ queryKey: ["memos", i.id], queryFn: () => api.listMemos({ issueId: i.id }) })) });
  const photoQueries = useQueries({ queries: issues.map((i) => ({ queryKey: ["photos", i.id], queryFn: () => api.listPhotos({ issueId: i.id }), enabled: usePhotos })) });
  const eventQueries = useQueries({ queries: issues.map((i) => ({ queryKey: ["events", i.id], queryFn: () => api.listEvents({ issueId: i.id }) })) });
  const birthdays = useQuery({ queryKey: ["birthdays"], queryFn: () => api.listBirthdays({}) });

  const counts = useMemo(() => {
    const map = new Map<number, { memos: number; photos: number; events: number }>();
    issues.forEach((iss, idx) => {
      map.set(iss.id, {
        memos: memoQueries[idx]?.data?.memos.length ?? 0,
        photos: usePhotos ? (photoQueries[idx]?.data?.photos.length ?? 0) : 0,
        events: eventQueries[idx]?.data?.events.length ?? 0,
      });
    });
    return map;
  }, [issues, memoQueries, photoQueries, eventQueries, usePhotos]);

  const current = issues[0] ?? null;
  const currentCounts = current ? (counts.get(current.id) ?? { memos: 0, photos: 0, events: 0 }) : { memos: 0, photos: 0, events: 0 };
  const monthBirthdays = current ? (birthdays.data?.birthdays.filter((b) => b.month === current.month).length ?? 0) : 0;
  const totalBirthdays = birthdays.data?.birthdays.length ?? 0;
  const hasDraft = !!(current?.mainText && current.mainText.trim().length > 0);
  const steps = current ? [
    { label: "メモを集める", done: currentCounts.memos > 0, detail: `${currentCounts.memos}件` },
    { label: "写真を入れる", done: !usePhotos || currentCounts.photos > 0, detail: usePhotos ? `${currentCounts.photos}枚` : "写真オフ" },
    { label: "予定を入れる", done: currentCounts.events > 0, detail: `${currentCounts.events}件` },
    { label: "お誕生日を確認", done: monthBirthdays > 0, detail: `${monthBirthdays}人（今月）` },
    { label: "本文の下書き", done: hasDraft, detail: hasDraft ? "作成済み" : "まだ" },
  ] : [];
  const doneCount = steps.filter((s) => s.done).length;
  const progressPct = steps.length ? Math.round((doneCount / steps.length) * 100) : 0;

  const q = searchQuery.trim();
  const searchedMemos: { issue: Issue; memo: Memo }[] = [];
  if (q) {
    issues.forEach((iss, idx) => {
      const list = memoQueries[idx]?.data?.memos ?? [];
      list.forEach((m) => { if (m.text.includes(q)) searchedMemos.push({ issue: iss, memo: m }); });
    });
  }
  const searchedIssues = q ? issues.filter((i) => `${i.year}年${i.month}月号`.includes(q) || i.issueLabel.includes(q) || i.heading.includes(q) || i.mainText.includes(q)) : issues;
  const searchedTemplates = q ? templates.filter((t) => t.name.includes(q)) : templates;
  const isSearching = q.length > 0;

  const quickCards: { key: QuickAction; title: string; desc: string; icon: typeof Plus; bg: string; fg: string }[] = [
    { key: "new-issue", title: "新しい号を作る", desc: "来月号・今月号を新しく始める", icon: Plus, bg: "#FEF1E5", fg: "#B85D19" },
    { key: "materials", title: "素材を追加", desc: "メモと写真を今日のうちに溜める", icon: NotebookPen, bg: "#EBF5ED", fg: "#5F9E6E" },
    { key: "template", title: "テンプレートを作る", desc: "ブロックと色で施設の形を作る", icon: LayoutTemplate, bg: "#fbeadb", fg: "#d96f1e" },
    { key: "draft", title: "下書きを作る", desc: "溜めた素材から本文のたたき台へ", icon: Sparkles, bg: "#fae6ee", fg: "#cf5f86" },
  ];

  return (
    <div className="flex flex-col gap-8">
      {/* Hero */}
      <section className="overflow-hidden rounded-[28px] bg-[var(--surface)] shadow-[0_8px_30px_rgba(38,36,31,0.06)] ring-1 ring-[var(--border)]">
        <div className="border-b border-[var(--border)] bg-[var(--surface-alt)] px-5 py-6 sm:px-8 sm:py-8">
          <p className="inline-flex items-center gap-2 text-sm font-bold text-[var(--accent)]">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--apricot)]" aria-hidden="true" />
            <span>{facilityName ? `${facilityName} のおたよりづくり` : "おたよりづくりをはじめよう"}</span>
          </p>
          <h1 className="font-display mt-2 text-3xl font-black leading-tight text-[var(--accent-strong)] sm:text-4xl">何を作りますか？</h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-[var(--dim)]">月の間にメモと写真を少しずつ溜めておけば、月末は下書きから始められます。まずは号を選ぶか、新しい号を作ってください。</p>
          {current && (
            <button type="button" onClick={() => onOpenIssue(current.id, "materials")} className="mt-4 inline-flex items-center gap-2 rounded-full bg-[var(--apricot)] px-5 py-2.5 text-sm font-bold text-[var(--text)] shadow-[0_4px_12px_rgba(246,177,122,0.45)]">
              <span>{current.year}年{current.month}月号の続きを作る</span><ChevronRight size={16} />
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3 p-4 sm:p-5 lg:grid-cols-4">
          {quickCards.map((c) => { const Icon = c.icon; return (
            <button key={c.key} type="button" onClick={() => onQuickAction(c.key)} className="group flex min-h-[118px] flex-col items-start gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition hover:-translate-y-0.5 hover:shadow-[0_10px_24px_rgba(38,36,31,0.10)]" aria-label={c.title}>
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl" style={{ backgroundColor: c.bg, color: c.fg }}><Icon size={22} /></span>
              <span><span className="block text-sm font-bold text-[var(--text)]">{c.title}</span><span className="mt-0.5 block text-xs leading-relaxed text-[var(--dim)]">{c.desc}</span></span>
            </button> ); })}
        </div>
      </section>

      {/* Search results notice */}
      {isSearching && (
        <section aria-label="検索結果" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h2 className="font-display text-base font-bold text-[var(--accent-strong)]">「{q}」の検索結果</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">号 {searchedIssues.length}件 ・ テンプレート {searchedTemplates.length}件 ・ メモ {searchedMemos.length}件 が見つかりました。下のカードは絞り込み表示になっています。</p>
          {searchedTemplates.length > 0 && (
            <ul className="mt-3 flex flex-col gap-2">
              {searchedTemplates.slice(0, 8).map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => onSelectTemplate(t)}
                    className="flex w-full items-center gap-2 rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-left text-sm transition hover:bg-[var(--accent-soft)]"
                  >
                    <LayoutTemplate size={15} className="shrink-0 text-[var(--accent)]" />
                    <span className="shrink-0 rounded-full bg-[var(--surface)] px-2 py-0.5 text-xs font-bold text-[var(--dim)]">
                      テンプレート
                    </span>
                    <span className="min-w-0 flex-1 truncate font-bold text-[var(--text)]">
                      {t.name}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-bold text-[var(--accent)]">
                      編集を開く <ChevronRight size={14} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {searchedMemos.length > 0 && (
            <ul className="mt-3 flex flex-col gap-2">
              {searchedMemos.slice(0, 8).map(({ issue, memo }) => (
                <li key={memo.id}><button type="button" onClick={() => onOpenIssue(issue.id, "materials")} className="flex w-full items-center gap-2 rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-left text-sm"><NotebookPen size={15} className="shrink-0 text-[var(--accent)]" /><span className="shrink-0 font-bold">{issue.month}月号</span><span className="min-w-0 flex-1 truncate">{memo.text}</span></button></li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Progress dashboard */}
      {current && !isSearching && (
        <section aria-label="いまの進み具合" className="rounded-[24px] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[0_4px_20px_rgba(38,36,31,0.05)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="font-display text-lg font-bold text-[var(--accent-strong)]">いま作っている号</h2><p className="text-sm text-[var(--dim)]">{current.year}年{current.month}月号{current.issueLabel ? ` ・ ${current.issueLabel}` : ""} の進み具合</p></div>
            <button type="button" onClick={() => onOpenIssue(current.id, "preview")} className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--accent)]"><Eye size={16} /> 完成形を見る</button>
          </div>
          <div className="mt-4 h-3 overflow-hidden rounded-full bg-[var(--surface-alt)]"><div className="h-full rounded-full bg-[var(--accent)] transition-all" style={{ width: `${progressPct}%` }} /></div>
          <p className="mt-2 text-xs font-bold text-[var(--dim)]">{doneCount} / {steps.length} 完了 ・ {progressPct}%</p>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {steps.map((s) => (
              <div key={s.label} className="rounded-2xl bg-[var(--surface-alt)] p-3">
                <p className="flex items-center gap-1.5 text-xs font-bold text-[var(--text)]">{s.done ? <CheckCircle2 size={15} className="text-[var(--accent)]" /> : <Circle size={15} className="text-[var(--dim)]" />}{s.label}</p>
                <p className="mt-1.5 text-lg font-black text-[var(--text)]">{s.detail}</p>
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2 text-xs text-[var(--dim)]"><span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-1">メモ {currentCounts.memos}件</span><span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-1">写真 {usePhotos ? `${currentCounts.photos}枚` : "オフ"}</span><span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-1">予定 {currentCounts.events}件</span><span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-1">誕生日名簿 {totalBirthdays}人</span><span className="rounded-full bg-[var(--surface-alt)] px-2.5 py-1">本文 {hasDraft ? "下書きあり" : "未作成"}</span></div>
        </section>
      )}

      {/* Recent issues */}
      <section id="recent-issues" aria-label="最近の号">
        <div className="mb-3 flex items-end justify-between gap-3"><div><h2 className="font-display text-xl font-black text-[var(--accent-strong)]">最近の号</h2><p className="text-sm text-[var(--dim)]">クリックすると、その号の編集画面が開きます</p></div><button type="button" onClick={() => onQuickAction("new-issue")} className="hidden shrink-0 items-center gap-1 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white sm:inline-flex"><Plus size={16} /> 新しい号</button></div>
        {searchedIssues.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-3">
            {searchedIssues.map((iss) => { const tpl = templates.find((t) => t.id === iss.templateId) ?? templates[0] ?? null; const c = counts.get(iss.id) ?? { memos: 0, photos: 0, events: 0 }; const totalSteps = 3; const done = [c.memos>0, c.events>0, !!(iss.mainText&&iss.mainText.trim())].filter(Boolean).length; return (
              <article key={iss.id} className="group flex flex-col overflow-hidden rounded-[22px] border border-[var(--border)] bg-[var(--surface)] shadow-[0_4px_18px_rgba(38,36,31,0.05)] transition hover:-translate-y-0.5 hover:shadow-[0_12px_28px_rgba(38,36,31,0.10)]">
                <button type="button" onClick={() => onOpenIssue(iss.id, "materials")} className="block w-full flex-1 text-left" aria-label={`${formatIssueName(iss)}を開く`}>
                  <MiniPreview issue={iss} template={tpl} memoCount={c.memos} photoCount={c.photos} />
                  <div className="p-4 pb-3">
                    <div className="flex items-center justify-between gap-2"><h3 className="font-display text-base font-bold">{iss.year}年{iss.month}月号</h3>{iss.issueLabel && <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">{iss.issueLabel}</span>}</div>
                    <p className="mt-1 truncate text-xs text-[var(--dim)]">{iss.heading || "見出しはまだありません"}{iss.publishDate ? ` ・ 発行日 ${iss.publishDate}` : ""}</p>
                    <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] font-bold text-[var(--dim)]"><span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-alt)] px-2 py-1"><NotebookPen size={12}/>メモ {c.memos}</span><span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-alt)] px-2 py-1"><ImagePlus size={12}/>写真 {c.photos}</span><span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-alt)] px-2 py-1"><CalendarDays size={12}/>予定 {c.events}</span></div>
                    <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--surface-alt)]"><div className="h-full bg-[var(--accent)]" style={{ width: `${Math.round((done/totalSteps)*100)}%` }} /></div>
                    <p className="mt-1.5 text-[11px] text-[var(--dim)]">{done===totalSteps ? "仕上げの段階です" : done===0 ? "素材集めから始めましょう" : "作成中です"}</p>
                  </div>
                </button>
                <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-alt)]/55 px-4 py-2.5">
                  <button type="button" onClick={() => onOpenIssue(iss.id, "materials")} className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent)]">開く <ChevronRight size={14} /></button>
                  <button type="button" onClick={() => onRequestDeleteIssue(iss)} aria-label={`${formatIssueName(iss)}を削除`} className="inline-flex items-center gap-1 rounded-full border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-1.5 text-xs font-bold text-[var(--danger)] transition hover:bg-[var(--danger)] hover:text-white"><Trash2 size={14} /> 削除</button>
                </div>
              </article> ); })}
          </div>
        ) : (
          <div className="rounded-[24px] border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]"><Newspaper size={28} /></span>
            <h3 className="font-display mt-4 text-lg font-bold">{isSearching ? "見つかりませんでした" : "まだ号がありません"}</h3>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">{isSearching ? "検索の言葉を変えるか、新しい号を作ってみてください。" : "最初の号を作ると、ここにサムネイル付きのカードが並びます。月の間にメモと写真を溜めて、月末に完成形に仕上げる流れです。"}</p>
            <button type="button" onClick={() => onQuickAction("new-issue")} className="mt-5 inline-flex items-center gap-1 rounded-full bg-[var(--apricot)] px-5 py-2.5 text-sm font-bold text-[var(--text)] shadow-[0_4px_12px_rgba(246,177,122,0.45)]"><Plus size={16}/> 最初の号を作る</button>
          </div>
        )}
      </section>

      {/* Templates */}
      <section aria-label="テンプレート">
        <div className="mb-3 flex items-end justify-between gap-3"><div><h2 className="font-display text-xl font-black text-[var(--accent-strong)]">テンプレート</h2><p className="text-sm text-[var(--dim)]">施設の形を保存して、毎月使い回せます</p></div></div>
        {searchedTemplates.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-3">
            {searchedTemplates.map((t) => { const theme = THEMES[t.theme] ?? THEMES.green!; const usedCount = issues.filter((i) => i.templateId === t.id).length; return (
              <article key={t.id} className="flex flex-col overflow-hidden rounded-[22px] border border-[var(--border)] bg-[var(--surface)] shadow-[0_4px_18px_rgba(38,36,31,0.05)] transition hover:-translate-y-0.5 hover:shadow-[0_12px_28px_rgba(38,36,31,0.10)]">
                <button type="button" onClick={() => onSelectTemplate(t)} className="block w-full flex-1 text-left" aria-label={`テンプレート ${t.name} を開く`}>
                  <div className="p-4" style={{ backgroundColor: theme.soft }}><div className="rounded-xl bg-white p-3 shadow-sm"><div className="h-2.5 w-2/3 rounded-full" style={{ backgroundColor: theme.main }} /><div className="mt-2 space-y-1.5"><div className="h-1.5 w-full rounded-full bg-[#eee8da]"/><div className="h-1.5 w-5/6 rounded-full bg-[#eee8da]"/><div className="h-1.5 w-3/4 rounded-full bg-[#eee8da]"/></div><div className="mt-3 flex gap-1.5">{t.blocks.slice(0,4).map((b)=>(<span key={b.key} className="rounded-md px-1.5 py-1 text-[9px] font-bold text-white" style={{ backgroundColor: theme.main }}>{BLOCK_LABELS[b.type]}</span>))}</div></div></div>
                  <div className="flex items-center gap-2 p-4 pb-3"><span className="h-4 w-4 shrink-0 rounded-full ring-2 ring-white shadow" style={{ backgroundColor: theme.main }} /><div className="min-w-0"><p className="truncate text-sm font-bold">{t.name}</p><p className="text-xs text-[var(--dim)]">{theme.label} ・ {t.blocks.length}ブロック</p></div><ChevronRight size={16} className="ml-auto shrink-0 text-[var(--dim)]" /></div>
                </button>
                <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-alt)]/55 px-4 py-2.5">
                  <span className="text-xs font-bold text-[var(--dim)]">{usedCount > 0 ? `${usedCount}件の号で使用中` : "未使用"}</span>
                  <button type="button" onClick={() => onRequestDeleteTemplate(t)} aria-label={`テンプレート「${t.name}」を削除`} className="inline-flex items-center gap-1 rounded-full border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-1.5 text-xs font-bold text-[var(--danger)] transition hover:bg-[var(--danger)] hover:text-white"><Trash2 size={14} /> 削除</button>
                </div>
              </article> ); })}
          </div>
        ) : (
          <EmptyNote>{isSearching ? "その言葉に合うテンプレートはありませんでした。" : "テンプレートは号を作ると標準のものが用意されます。号を開いて「テンプレート」から色や並びを変えられます。"}</EmptyNote>
        )}
      </section>

    </div>
  );
}

/* ---------------- App shell ---------------- */

type TabKey = "materials" | "draft" | "data" | "template" | "preview";
type PageKey = "home" | "workspace" | "settings";

const TABS: { key: TabKey; label: string; icon: typeof NotebookPen }[] = [
  { key: "materials", label: "素材", icon: NotebookPen },
  { key: "draft", label: "本文", icon: FileText },
  { key: "data", label: "固定データ", icon: CalendarDays },
  { key: "template", label: "テンプレート", icon: LayoutTemplate },
  { key: "preview", label: "完成形", icon: Eye },
];

export function App({
  userEmail = "",
  onLogout,
  billing,
  billingActions,
}: {
  userEmail?: string;
  onLogout?: () => Promise<void> | void;
  billing?: BillingSummary;
  billingActions?: BillingActions;
}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState<PageKey>("home");
  const [tab, setTab] = useState<TabKey>("materials");
  const [selectedIssueId, setSelectedIssueId] = useState<number | null>(null);
  const [deleteIssueTarget, setDeleteIssueTarget] = useState<Issue | null>(null);
  const [deleteTemplateTarget, setDeleteTemplateTarget] = useState<Template | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [templateDraft, setTemplateDraft] = useState<TemplateDraft | null>(null);
  const [requestedTemplate, setRequestedTemplate] = useState<{
    id: number;
    seq: number;
  } | null>(null);

  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.getSettings({}) });
  const issues = useQuery({ queryKey: ["issues"], queryFn: () => api.listIssues({}) });
  const templates = useQuery({ queryKey: ["templates"], queryFn: () => api.listTemplates({}) });

  const issueList = useMemo(() => issues.data?.issues ?? [], [issues.data]);
  const templateList = useMemo(() => templates.data?.templates ?? [], [templates.data]);
  const currentIssue = issueList.find((i) => i.id === selectedIssueId) ?? issueList[0] ?? null;

  useEffect(() => { if (currentIssue && selectedIssueId !== currentIssue.id) setSelectedIssueId(currentIssue.id); }, [currentIssue, selectedIssueId]);

  // Cross-search memos (only fetched when searching)
  const searchMemos = useQueries({ queries: issueList.map((i) => ({ queryKey: ["memos", i.id], queryFn: () => api.listMemos({ issueId: i.id }), enabled: searchQuery.trim().length > 0 })) });
  const searchHits = useMemo(() => {
    const q = searchQuery.trim(); if (!q) return { issues: [] as Issue[], templates: [] as Template[], memos: [] as { issue: Issue; memo: Memo }[] };
    const iss = issueList.filter((i) => `${i.year}年${i.month}月号`.includes(q) || i.issueLabel.includes(q) || i.heading.includes(q));
    const tpl = templateList.filter((t) => t.name.includes(q));
    const memos: { issue: Issue; memo: Memo }[] = [];
    issueList.forEach((iss2, idx) => { (searchMemos[idx]?.data?.memos ?? []).forEach((m) => { if (m.text.includes(q)) memos.push({ issue: iss2, memo: m }); }); });
    return { issues: iss, templates: tpl, memos };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, issueList, templateList, searchMemos.map((x) => x.dataUpdatedAt).join(",")]);
  const showSearchDropdown = searchFocused && searchQuery.trim().length > 0;

  const requestDeleteIssue = (iss: Issue) => {
    setDeleteError(null);
    setDeleteIssueTarget(iss);
  };
  const requestDeleteTemplate = (tpl: Template) => {
    setDeleteError(null);
    setDeleteTemplateTarget(tpl);
  };

  const deleteIssueMut = useMutation({
    mutationFn: async (target: Issue) => api.deleteIssue({ id: target.id }),
    onSuccess: (_res, target) => {
      setDeleteIssueTarget(null);
      setDeleteError(null);
      if (selectedIssueId === target.id) {
        setTemplateDraft(null);
        setSelectedIssueId(null);
        if (page === "workspace") setPage("home");
      }
      queryClient.invalidateQueries({ queryKey: ["issues"] });
    },
    onError: (e) => setDeleteError(e instanceof Error ? e.message : "削除できませんでした"),
  });

  const deleteTemplateMut = useMutation({
    mutationFn: async (target: Template) => api.deleteTemplate({ id: target.id }),
    onSuccess: (_res, target) => {
      setDeleteTemplateTarget(null);
      setDeleteError(null);
      if (templateDraft?.templateId === target.id) {
        setTemplateDraft(null);
      }
      queryClient.invalidateQueries({ queryKey: ["templates"] });
      queryClient.invalidateQueries({ queryKey: ["issues"] });
    },
    onError: (e) => setDeleteError(e instanceof Error ? e.message : "削除できませんでした"),
  });

  const openIssue = (id: number, targetTab: TabKey = "materials") => {
    setSelectedIssueId(id);
    setTab(targetTab);
    setPage("workspace");
    setSearchFocused(false);
  };
  const openTemplate = (target: Template) => {
    setRequestedTemplate((prev) => ({
      id: target.id,
      seq: (prev?.seq ?? 0) + 1,
    }));
    setSearchFocused(false);
    if (currentIssue) {
      setTab("template");
      setPage("workspace");
    } else {
      setShowCreate(true);
    }
  };
  const goWorkspace = (targetTab: TabKey) => {
    if (currentIssue) {
      setTab(targetTab);
      setPage("workspace");
    } else {
      setShowCreate(true);
    }
  };
  const handleQuick = (a: QuickAction) => { if (a === "new-issue") setShowCreate(true); else if (a === "materials") goWorkspace("materials"); else if (a === "template") goWorkspace("template"); else goWorkspace("draft"); };

  const loading = settings.isPending || issues.isPending || templates.isPending;
  const loadError = settings.error ?? issues.error ?? templates.error;

  const sidebarItems: { key: string; label: string; icon: typeof Home; active: boolean; onClick: () => void }[] = [
    { key: "home", label: "ホーム", icon: Home, active: page === "home", onClick: () => setPage("home") },
    { key: "issues", label: "号の一覧", icon: LayoutGrid, active: false, onClick: () => { setPage("home"); setTimeout(() => document.getElementById("recent-issues")?.scrollIntoView({ behavior: "smooth" }), 50); } },
    { key: "materials", label: "素材", icon: NotebookPen, active: page === "workspace" && tab === "materials", onClick: () => goWorkspace("materials") },
    { key: "template", label: "テンプレート", icon: LayoutTemplate, active: page === "workspace" && tab === "template", onClick: () => goWorkspace("template") },
    { key: "data", label: "固定データ", icon: CalendarDays, active: page === "workspace" && tab === "data", onClick: () => goWorkspace("data") },
    { key: "settings", label: "設定", icon: Settings, active: page === "settings", onClick: () => setPage("settings") },
  ];

  const bottomItems: { key: string; label: string; icon: typeof Home; active: boolean; onClick: () => void }[] = [
    { key: "home", label: "ホーム", icon: Home, active: page === "home", onClick: () => setPage("home") },
    { key: "materials", label: "素材", icon: NotebookPen, active: page === "workspace" && tab === "materials", onClick: () => goWorkspace("materials") },
    { key: "draft", label: "本文", icon: FileText, active: page === "workspace" && tab === "draft", onClick: () => goWorkspace("draft") },
    { key: "template", label: "テンプレ", icon: LayoutTemplate, active: page === "workspace" && tab === "template", onClick: () => goWorkspace("template") },
    { key: "preview", label: "完成形", icon: Eye, active: page === "workspace" && tab === "preview", onClick: () => goWorkspace("preview") },
    { key: "settings", label: "設定", icon: Settings, active: page === "settings", onClick: () => setPage("settings") },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--surface)" />
      {/* Top bar */}
      <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] items-center gap-2 px-3 py-2.5 sm:gap-3 sm:px-5">
          <button type="button" onClick={() => setPage("home")} className="flex shrink-0 items-center gap-2" aria-label="ホームへ戻る">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)] text-white shadow-sm"><Newspaper size={19} /></span>
            <span className="hidden text-left leading-none min-[420px]:block"><span className="font-display block text-[15px] font-black text-[var(--accent-strong)]">おたより工房</span><span className="mt-0.5 block text-[10px] font-bold tracking-wide text-[var(--dim)]">NEWSLETTER STUDIO</span></span>
          </button>
          <div className="relative min-w-0 flex-1 sm:max-w-xl sm:mx-auto">
            <Search size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--dim)]" />
            <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} onFocus={() => setSearchFocused(true)} onBlur={() => setTimeout(() => setSearchFocused(false), 180)} placeholder="号・メモ・テンプレートを検索" aria-label="号・素材・テンプレートを検索" className="w-full rounded-full border border-transparent bg-[var(--surface-alt)] py-2.5 pl-9 pr-9 text-sm text-[var(--text)] outline-none placeholder:text-[var(--dim)] focus:border-[var(--accent)] focus:bg-[var(--surface)]" />
            {searchQuery && (<button type="button" aria-label="検索をクリア" onClick={() => setSearchQuery("")} className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--dim)]"><X size={15} /></button>)}
            {showSearchDropdown && (
              <div className="absolute left-0 right-0 top-[calc(100%+8px)] z-50 max-h-[70vh] overflow-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 shadow-[0_18px_40px_rgba(0,0,0,0.16)]" role="listbox" aria-label="検索結果">
                {searchHits.issues.length===0 && searchHits.templates.length===0 && searchHits.memos.length===0 ? (<p className="px-2 py-3 text-sm text-[var(--dim)]">「{searchQuery.trim()}」に合うものは見つかりませんでした。</p>) : (<div className="flex flex-col gap-3">
                  {searchHits.issues.length>0 && (<div><p className="px-2 text-xs font-bold text-[var(--dim)]">号</p>{searchHits.issues.map((i)=>(<button key={i.id} type="button" onClick={() => { openIssue(i.id, "materials"); setSearchQuery(""); }} className="mt-1 flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-sm hover:bg-[var(--surface-alt)]"><CalendarDays size={15} className="text-[var(--accent)]"/><span className="font-bold">{i.year}年{i.month}月号</span><span className="truncate text-[var(--dim)]">{i.issueLabel}</span></button>))}</div>)}
                  {searchHits.memos.length>0 && (<div><p className="px-2 text-xs font-bold text-[var(--dim)]">素材メモ</p>{searchHits.memos.slice(0,6).map(({issue,memo})=>(<button key={memo.id} type="button" onClick={() => { openIssue(issue.id, "materials"); setSearchQuery(""); }} className="mt-1 flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-sm hover:bg-[var(--surface-alt)]"><NotebookPen size={15} className="shrink-0 text-[var(--accent)]"/><span className="shrink-0 font-bold">{issue.month}月号</span><span className="min-w-0 truncate">{memo.text}</span></button>))}</div>)}
                  {searchHits.templates.length>0 && (<div><p className="px-2 text-xs font-bold text-[var(--dim)]">テンプレート</p>{searchHits.templates.map((t)=>(<button key={t.id} type="button" onClick={() => { openTemplate(t); setSearchQuery(""); }} className="mt-1 flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-sm hover:bg-[var(--surface-alt)]"><LayoutTemplate size={15} className="text-[var(--accent)]"/><span className="font-bold">{t.name}</span></button>))}</div>)}
                  <button type="button" onClick={() => { setPage("home"); setSearchFocused(false); }} className="rounded-xl bg-[var(--surface-alt)] px-3 py-2 text-center text-xs font-bold">ホームで絞り込み結果をすべて見る</button>
                </div>)}
              </div>
            )}
          </div>
          {page !== "settings" && (
            <button type="button" onClick={() => setShowCreate(true)} className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--apricot)] px-3 py-2.5 text-sm font-bold text-[var(--text)] shadow-[0_4px_12px_rgba(246,177,122,0.45)] sm:px-5"><Plus size={17} /><span className="hidden sm:inline">新しい号を作る</span><span className="sm:hidden">新規</span></button>
          )}
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[1400px] items-start">
        {/* Sidebar */}
        <aside className="sticky top-[65px] hidden w-60 shrink-0 flex-col gap-1 p-4 lg:flex" aria-label="サイドバー">
          <nav className="flex flex-col gap-1">
            {sidebarItems.map((it)=>{const Icon=it.icon; return (<button key={it.key} type="button" onClick={it.onClick} aria-pressed={it.active} className={`flex items-center gap-3 rounded-2xl px-4 py-3 text-sm font-bold transition ${it.active?"bg-[var(--accent)] text-white shadow-[0_6px_16px_rgba(95,158,110,0.28)]":"text-[var(--text)] hover:bg-[var(--surface)]"}`}><Icon size={19}/>{it.label}</button>);})}
          </nav>
          <div className="mt-6 rounded-[22px] bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
            <p className="font-display text-sm font-bold">月末を楽にするために</p><p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">思いついた出来事は、その日のうちにメモへ。写真は一言キャプション付きで。</p>
            <button type="button" onClick={() => goWorkspace("materials")} className="mt-3 w-full rounded-full bg-[var(--surface-alt)] px-3 py-2 text-xs font-bold">素材を追加する</button>
          </div>
          {currentIssue && (<div className="mt-3 rounded-[22px] border border-[var(--border)] p-4"><p className="text-xs font-bold text-[var(--dim)]">選択中の号</p><p className="font-display mt-1 font-bold">{currentIssue.year}年{currentIssue.month}月号</p><button type="button" onClick={() => openIssue(currentIssue.id, "preview")} className="mt-2 text-xs font-bold text-[var(--accent)]">完成形プレビュー →</button></div>)}
          {onLogout && (
            <div className="mt-3 rounded-[22px] border border-[var(--border)] bg-[var(--surface)] p-3.5">
              {userEmail && (
                <p className="truncate text-xs font-bold text-[var(--dim)]" title={userEmail}>
                  {userEmail}
                </p>
              )}
              <button
                type="button"
                onClick={() => void onLogout()}
                className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2 text-xs font-bold text-[var(--text)] transition hover:border-[var(--danger-border)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
              >
                <LogOut size={14} /> ログアウト
              </button>
            </div>
          )}
        </aside>

        {/* Main */}
        <main className="min-w-0 flex-1 px-3 pb-24 pt-4 sm:px-5 lg:pb-12 lg:pt-5">
          {billing && billingActions && (
            <BillingBanner
              billing={billing}
              busyAction={billingActions.busyAction}
              onOpenPortal={() => void billingActions.openPortal()}
              onGoBillingSettings={() => {
                setPage("settings");
                window.setTimeout(() => {
                  document
                    .getElementById("billing-settings")
                    ?.scrollIntoView({ behavior: "smooth" });
                }, 60);
              }}
            />
          )}
          {loading ? (<p className="py-16 text-center text-sm text-[var(--dim)]">読み込み中…</p>) : loadError ? (<p role="alert" className="py-16 text-center text-sm text-[var(--warn)]">読み込めませんでした。通信状態を確認して、もう一度開いてください。</p>) : page === "settings" ? (
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setPage("home")} className="inline-flex items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-2 text-sm font-bold ring-1 ring-[var(--border)]"><ArrowLeft size={15}/> ホーム</button>
              </div>
              <SettingsTab facilityName={settings.data?.facilityName ?? ""} contactText={settings.data?.contactText ?? ""} usePhotos={settings.data?.usePhotos ?? true} userEmail={userEmail} onLogout={onLogout} billing={billing} billingActions={billingActions} />
            </div>
          ) : page === "home" ? (
            <HomeDashboard issues={issueList} templates={templateList} facilityName={settings.data?.facilityName ?? ""} usePhotos={settings.data?.usePhotos ?? true} searchQuery={searchQuery} onOpenIssue={openIssue} onQuickAction={handleQuick} onSelectTemplate={openTemplate} onRequestDeleteIssue={requestDeleteIssue} onRequestDeleteTemplate={requestDeleteTemplate} />
          ) : currentIssue ? (
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => setPage("home")} className="inline-flex items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-2 text-sm font-bold ring-1 ring-[var(--border)]"><ArrowLeft size={15}/> ホーム</button>
                <label className="flex min-w-0 items-center gap-2 text-sm text-[var(--dim)]"><CalendarDays size={16} className="shrink-0"/><span className="sr-only">号を選ぶ</span><select aria-label="号を選ぶ" value={currentIssue.id} onChange={(e)=>setSelectedIssueId(Number(e.target.value))} className="min-w-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-bold text-[var(--text)]">{issueList.map((i)=>(<option key={i.id} value={i.id}>{formatIssueName(i)}</option>))}</select></label>
                <button type="button" onClick={() => requestDeleteIssue(currentIssue)} className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3.5 py-2 text-sm font-bold text-[var(--danger)] transition hover:bg-[var(--danger)] hover:text-white"><Trash2 size={15} /> この号を削除</button>
              </div>
              <nav aria-label="画面の切り替え" className="flex gap-1 overflow-x-auto rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {TABS.map((t)=>{const Icon=t.icon; const active=tab===t.key; return (<button key={t.key} type="button" aria-pressed={active} onClick={()=>setTab(t.key)} className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2 py-2 text-[13px] font-bold sm:px-3 sm:text-sm ${active?"bg-[var(--accent)] text-white":"text-[var(--dim)]"}`}><Icon size={15} className="hidden sm:block"/>{t.label}</button>);})}
              </nav>
              {tab==="materials" && (<MaterialsTab issue={currentIssue} usePhotos={settings.data?.usePhotos ?? true} onGoDraft={() => setTab("draft")} />)}
              {tab==="draft" && <DraftTab key={currentIssue.id} issue={currentIssue} templates={templateList} usePhotos={settings.data?.usePhotos ?? true} onGoMaterials={() => setTab("materials")} />}
              {tab==="data" && (<DataTab issue={currentIssue} />)}
              {tab==="template" && (<TemplateTab issue={currentIssue} issues={issueList} templates={templateList} contactText={settings.data?.contactText ?? ""} draft={templateDraft} onChangeDraft={setTemplateDraft} onRequestDeleteTemplate={requestDeleteTemplate} requestedTemplate={requestedTemplate} />)}
              {tab==="preview" && (<PreviewTab issue={currentIssue} templates={templateList} templateDraft={templateDraft} facilityName={settings.data?.facilityName ?? ""} contactText={settings.data?.contactText ?? ""} usePhotos={settings.data?.usePhotos ?? true} onGoTemplate={() => setTab("template")} />)}
            </div>
          ) : (
            <div className="rounded-[24px] border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center"><h2 className="font-display text-lg font-bold">まだ号がありません</h2><p className="mt-2 text-sm text-[var(--dim)]">最初の号を作ると編集を始められます。</p><button type="button" onClick={()=>setShowCreate(true)} className="mt-4 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-bold text-white">号を作る</button></div>
          )}
        </main>
      </div>

      {/* Mobile bottom nav */}
      <nav aria-label="下部ナビゲーション" className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] bg-[var(--surface)]/97 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        <div className="mx-auto grid max-w-lg grid-cols-6">
          {bottomItems.map((it)=>{const Icon=it.icon; return (<button key={it.key} type="button" aria-pressed={it.active} onClick={it.onClick} className={`flex flex-col items-center gap-0.5 px-1 py-2 text-[11px] font-bold ${it.active?"text-[var(--accent)]":"text-[var(--dim)]"}`}><Icon size={20}/><span className="leading-none">{it.label}</span></button>);})}
        </div>
      </nav>

      {/* Delete issue confirmation dialog */}
      {deleteIssueTarget && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-3 sm:items-center" role="alertdialog" aria-modal="true" aria-label="号を削除しますか">
          <div className="w-full max-w-md rounded-[24px] border border-[var(--danger-border)] bg-[var(--surface)] p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--danger-soft)] text-[var(--danger)]"><Trash2 size={20} /></span>
              <div className="min-w-0">
                <h2 className="font-display text-lg font-black text-[var(--danger)]">「{formatIssueName(deleteIssueTarget)}」を削除しますか？</h2>
                <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">この号のメモ・写真・予定・本文もすべて削除されます。</p>
                <p className="mt-1 text-xs text-[var(--dim)]">一度削除すると元に戻せません。</p>
              </div>
            </div>
            <div className="mt-3"><ErrorNote message={deleteError} /></div>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={deleteIssueMut.isPending}
                onClick={() => { setDeleteIssueTarget(null); setDeleteError(null); }}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-bold text-[var(--text)] disabled:opacity-50"
              >
                やめる
              </button>
              <button
                type="button"
                disabled={deleteIssueMut.isPending}
                onClick={() => {
                  setDeleteError(null);
                  deleteIssueMut.mutate(deleteIssueTarget);
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--danger)] px-4 py-2 text-sm font-bold text-white transition hover:bg-[var(--danger-hover)] disabled:opacity-50"
              >
                <Trash2 size={15} /> この号を削除する
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete template confirmation dialog */}
      {deleteTemplateTarget && (() => {
        const usedByIssues = issueList.filter((i) => i.templateId === deleteTemplateTarget.id);
        return (
          <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-3 sm:items-center" role="alertdialog" aria-modal="true" aria-label="テンプレートを削除しますか">
            <div className="w-full max-w-md rounded-[24px] border border-[var(--danger-border)] bg-[var(--surface)] p-5 shadow-2xl">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--danger-soft)] text-[var(--danger)]"><Trash2 size={20} /></span>
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-black text-[var(--danger)]">テンプレート「{deleteTemplateTarget.name}」を削除しますか？</h2>
                  {usedByIssues.length > 0 ? (
                    <div className="mt-2.5 flex flex-col gap-2">
                      <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm leading-relaxed text-[var(--text)]">
                        <p className="font-bold text-[var(--danger)]">現在、このテンプレートは以下の号で使われています（{usedByIssues.length}件）：</p>
                        <p className="mt-1 font-bold">{usedByIssues.map((i) => formatIssueName(i)).join("、")}</p>
                      </div>
                      <p className="text-sm leading-relaxed text-[var(--text)]">テンプレートを削除しても、号そのものや各号のメモ・写真・予定・本文は削除されません。使用中の号は別のテンプレート（または標準レイアウト）で表示されます。</p>
                    </div>
                  ) : (
                    <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">現在このテンプレートを使っている号はありません。テンプレートを削除しても、号そのものや素材・本文は削除されません。</p>
                  )}
                  <p className="mt-1 text-xs text-[var(--dim)]">一度削除すると元に戻せません。</p>
                </div>
              </div>
              <div className="mt-3"><ErrorNote message={deleteError} /></div>
              <div className="mt-4 flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  disabled={deleteTemplateMut.isPending}
                  onClick={() => { setDeleteTemplateTarget(null); setDeleteError(null); }}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-bold text-[var(--text)] disabled:opacity-50"
                >
                  やめる
                </button>
                <button
                  type="button"
                  disabled={deleteTemplateMut.isPending}
                  onClick={() => {
                    setDeleteError(null);
                    deleteTemplateMut.mutate(deleteTemplateTarget);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--danger)] px-4 py-2 text-sm font-bold text-white transition hover:bg-[var(--danger-hover)] disabled:opacity-50"
                >
                  <Trash2 size={15} /> このテンプレートを削除する
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Create issue modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="新しい号を作る">
          <div className="w-full max-w-md rounded-[24px] bg-[var(--surface)] p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3"><div><h2 className="font-display text-xl font-black text-[var(--accent-strong)]">新しい号を作る</h2><p className="mt-1 text-sm text-[var(--dim)]">作りたい年と月を選んでください。作った号はホームの「最近の号」に並びます。</p></div><button type="button" aria-label="閉じる" onClick={()=>setShowCreate(false)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)]"><X size={17}/></button></div>
            <div className="mt-4"><NewIssueForm issues={issueList} onCreated={(id)=>{ setShowCreate(false); openIssue(id, "materials"); }} onOpenExisting={(id)=>{ setShowCreate(false); openIssue(id, "materials"); }} /></div>
            <button type="button" onClick={()=>setShowCreate(false)} className="mt-3 w-full rounded-full border border-[var(--border)] px-4 py-2 text-sm font-bold">やめる</button>
          </div>
        </div>
      )}
    </div>
  );
}
