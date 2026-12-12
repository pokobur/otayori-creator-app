import type { Orientation, PagePreset } from "./exportSheet";
import type { IssueInlineStyles } from "./richText";

export type {
  InlineStyleSpan,
  IssueInlineStyles,
  RichRun,
  RichTextFieldKey,
} from "./richText";

export const DEFAULT_FISCAL_YEAR = "令和8年度";

export const MEMO_BLOCKS = ["main", "notice", "request", "message"] as const;
export type MemoBlock = (typeof MEMO_BLOCKS)[number];

export const THEMES = ["green", "blue", "orange", "pink"] as const;
export type ThemeKey = (typeof THEMES)[number];

export const ORIENTATIONS = ["portrait", "landscape"] as const;
export const PAGE_PRESETS = [
  "phone-portrait",
  "a4-portrait",
  "b5-portrait",
  "a4-landscape",
  "wide-landscape",
  "b5-landscape",
  "custom",
] as const;

export const AI_PROVIDERS = ["gemini", "openai"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const AI_DEFAULT_MODELS: Record<AiProvider, string> = {
  gemini: "gemini-3.8-flash",
  openai: "gpt-4o-mini",
};

export type BlockType =
  | "header"
  | "main"
  | "photos"
  | "events"
  | "birthdays"
  | "notice"
  | "request"
  | "message"
  | "footer";

export type Block = {
  key: string;
  type: BlockType;
  heading: string;
  footerText?: string;
  width: "full" | "half";
  fontSize?: number;
  textColor?: string;
  bold?: boolean;
};

export const DEFAULT_BLOCKS: Block[] = [
  { key: "b-header", type: "header", heading: "", width: "full" },
  { key: "b-main", type: "main", heading: "今月の様子", width: "full" },
  { key: "b-notice", type: "notice", heading: "お知らせ", width: "full" },
  { key: "b-photos", type: "photos", heading: "写真", width: "full" },
  { key: "b-events", type: "events", heading: "来月の予定", width: "half" },
  { key: "b-birthdays", type: "birthdays", heading: "お誕生日", width: "half" },
];

export type SettingsData = {
  facilityName: string;
  contactText: string;
  usePhotos: boolean;
};

export type Issue = {
  id: number;
  year: number;
  month: number;
  fiscalYear: string;
  issueLabel: string;
  publishDate: string;
  heading: string;
  mainText: string;
  noticeText: string;
  requestText: string;
  messageText: string;
  inlineStyles?: IssueInlineStyles;
  templateId: number | null;
  createdAt: string;
};

export type Memo = {
  id: number;
  text: string;
  itemDate: string;
  createdAt: string;
  assignedBlock: MemoBlock | null;
  autoBlock: MemoBlock;
  effectiveBlock: MemoBlock;
  classifyReason: string;
  isManual: boolean;
};

export type Photo = {
  id: number;
  url: string;
  thumbUrl: string;
  storagePath: string;
  caption: string;
  itemDate: string;
  createdAt: string;
};

export type EventItem = {
  id: number;
  date: string;
  title: string;
};

export type Birthday = {
  id: number;
  name: string;
  month: number;
  day: number;
};

export type Template = {
  id: number;
  name: string;
  headerTitle: string;
  theme: ThemeKey;
  orientation: Orientation;
  pagePreset: PagePreset;
  customWidthMm: number;
  customHeightMm: number;
  blocks: Block[];
};

export type DraftUsedMemo = {
  id: number;
  text: string;
  paragraph: number;
  block: MemoBlock;
  draftBlock: MemoBlock;
  templateMissing: boolean;
  reason: string;
  isManual: boolean;
};

export type DraftResult = {
  draft: string;
  mainDraft: string;
  noticeDraft: string;
  requestDraft: string;
  messageDraft: string;
  usedMemos: DraftUsedMemo[];
  usedCaptions: {
    id: number;
    caption: string;
    paragraph: number;
    block: "photos";
    draftBlock: MemoBlock;
  }[];
  memoCount: number;
  photoCount: number;
  templateBlocks: string[];
  missingBlocks: MemoBlock[];
  source: "rule" | "ai";
  aiProvider: string;
  aiModel: string;
};

export type CaptionSuggestion = {
  suggestion: string;
  reason: string;
  source: "rule" | "ai";
  aiProvider: string;
  aiModel: string;
};

export type AiSettingsResult = {
  provider: AiProvider;
  model: string;
  hasKey: boolean;
  keyMasked: string;
  defaultModels: {
    gemini: string;
    openai: string;
  };
};

export type BillingStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "unpaid"
  | "expired";

export type BillingPlan = "monthly" | "yearly";

export type BannerLevel =
  | "trial_30d"
  | "trial_7d"
  | "trial_today"
  | "past_due"
  | "cancel_scheduled"
  | null;

export type BillingSuspendReason =
  | "trial_expired"
  | "canceled"
  | "unpaid"
  | null;

export type BillingSummary = {
  status: BillingStatus;
  effectiveStatus: BillingStatus;
  accessAllowed: boolean;
  isExempt: boolean;
  trialStartedAt: number;
  trialEndsAt: number;
  daysRemaining: number;
  plan: BillingPlan | null;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  hasStripeCustomer: boolean;
  bannerLevel: BannerLevel;
  showBanner: boolean;
  suspendReason: BillingSuspendReason;
};

export type BackupPayload = {
  version: 1;
  app: string;
  exportedAt: string;
  data: {
    settings: {
      facilityName: string;
      contactText: string;
      usePhotos: boolean;
      aiProvider: string;
      aiModel: string;
    };
    templates: {
      id: number;
      name: string;
      headerTitle: string;
      theme: ThemeKey;
      orientation: Orientation;
      pagePreset: PagePreset;
      customWidthMm: number;
      customHeightMm: number;
      blocks: Block[];
    }[];
    birthdays: Birthday[];
    issues: (Omit<Issue, "fiscalYear"> & { fiscalYear?: string })[];
    memos: {
      id: number;
      issueId: number;
      text: string;
      itemDate: string;
      assignedBlock: MemoBlock | null;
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
      caption: string;
      itemDate: string;
      mimeType: string;
      dataBase64: string;
    }[];
  };
};
