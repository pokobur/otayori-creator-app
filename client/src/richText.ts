export const RICH_TEXT_FIELDS = [
  "heading",
  "mainText",
  "noticeText",
  "requestText",
  "messageText",
] as const;

export type RichTextFieldKey = (typeof RICH_TEXT_FIELDS)[number];

export type InlineStyleSpan = {
  start: number;
  end: number;
  color?: string;
  fontSize?: number;
  bold?: boolean;
};

export type RichRun = {
  text: string;
  color?: string;
  fontSize?: number;
  bold?: boolean;
};

export type IssueInlineStyles = Partial<
  Record<RichTextFieldKey, InlineStyleSpan[]>
>;

export type InlineStylePatch = {
  color?: string | null;
  fontSize?: number | null;
  bold?: boolean | null;
};

export const INLINE_COLOR_PALETTE: { hex: string; label: string }[] = [
  { hex: "#b91c1c", label: "赤" },
  { hex: "#c2410c", label: "オレンジ" },
  { hex: "#2f6f44", label: "深緑" },
  { hex: "#1d5fa7", label: "青" },
  { hex: "#be185d", label: "ピンク" },
  { hex: "#6d28d9", label: "むらさき" },
  { hex: "#26241f", label: "黒" },
  { hex: "#4b5563", label: "グレー" },
];

export const INLINE_SIZE_PRESETS: { label: string; px: number }[] = [
  { label: "小", px: 11 },
  { label: "中", px: 13 },
  { label: "大", px: 16 },
  { label: "特大", px: 20 },
];

type StyleProps = {
  color?: string;
  fontSize?: number;
  bold?: boolean;
};

function sameStyle(a: StyleProps, b: StyleProps): boolean {
  return (
    a.color === b.color &&
    a.fontSize === b.fontSize &&
    a.bold === b.bold
  );
}

function hasAnyProp(s: StyleProps): boolean {
  return (
    s.color !== undefined ||
    s.fontSize !== undefined ||
    s.bold !== undefined
  );
}

function buildCleanSpan(
  start: number,
  end: number,
  style: StyleProps,
): InlineStyleSpan {
  const span: InlineStyleSpan = { start, end };
  if (style.color !== undefined) span.color = style.color;
  if (style.fontSize !== undefined) span.fontSize = style.fontSize;
  if (style.bold !== undefined) span.bold = style.bold;
  return span;
}

function buildCleanRun(text: string, style: StyleProps): RichRun {
  const run: RichRun = { text };
  if (style.color !== undefined) run.color = style.color;
  if (style.fontSize !== undefined) run.fontSize = style.fontSize;
  if (style.bold !== undefined) run.bold = style.bold;
  return run;
}

export function sanitizeInlineSpans(
  spans: unknown,
  maxTextLen?: number,
): InlineStyleSpan[] {
  if (!Array.isArray(spans)) return [];
  const capLen =
    typeof maxTextLen === "number" && Number.isFinite(maxTextLen)
      ? Math.max(0, Math.floor(maxTextLen))
      : Number.POSITIVE_INFINITY;
  if (capLen === 0) return [];

  const valid: InlineStyleSpan[] = [];
  for (const item of spans) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const rawStart = Number(raw.start);
    const rawEnd = Number(raw.end);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const start = Math.max(0, Math.min(capLen, Math.floor(rawStart)));
    const end = Math.max(0, Math.min(capLen, Math.floor(rawEnd)));
    if (end <= start) continue;

    const style: StyleProps = {};
    if (
      typeof raw.color === "string" &&
      /^#[0-9a-fA-F]{6}$/.test(raw.color.trim())
    ) {
      style.color = raw.color.trim().toLowerCase();
    }
    if (typeof raw.fontSize === "number" && Number.isFinite(raw.fontSize)) {
      style.fontSize = Math.round(Math.max(10, Math.min(36, raw.fontSize)));
    }
    if (typeof raw.bold === "boolean") {
      style.bold = raw.bold;
    }
    if (!hasAnyProp(style)) continue;
    valid.push(buildCleanSpan(start, end, style));
  }

  if (valid.length === 0) return [];

  const pointSet = new Set<number>();
  for (const s of valid) {
    pointSet.add(s.start);
    pointSet.add(s.end);
  }
  const points = Array.from(pointSet).sort((a, b) => a - b);

  const merged: InlineStyleSpan[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (b <= a) continue;
    const style: StyleProps = {};
    for (const s of valid) {
      if (s.start <= a && s.end >= b) {
        if (s.color !== undefined) style.color = s.color;
        if (s.fontSize !== undefined) style.fontSize = s.fontSize;
        if (s.bold !== undefined) style.bold = s.bold;
      }
    }
    if (!hasAnyProp(style)) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.end === a && sameStyle(prev, style)) {
      prev.end = b;
    } else {
      merged.push(buildCleanSpan(a, b, style));
    }
  }

  return merged.slice(0, 200);
}

export function sanitizeIssueInlineStyles(
  raw: unknown,
  texts?: Partial<Record<RichTextFieldKey, string>>,
): IssueInlineStyles {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: IssueInlineStyles = {};
  for (const key of RICH_TEXT_FIELDS) {
    const textVal = texts?.[key];
    const spans = sanitizeInlineSpans(
      obj[key],
      typeof textVal === "string" ? textVal.length : undefined,
    );
    if (spans.length > 0) {
      out[key] = spans;
    }
  }
  return out;
}

export function buildRichRuns(
  text: string,
  spans?: InlineStyleSpan[],
): RichRun[] {
  if (!text) return [];
  const clean = sanitizeInlineSpans(spans, text.length);
  if (clean.length === 0) return [{ text }];

  const pointSet = new Set<number>([0, text.length]);
  for (const s of clean) {
    pointSet.add(s.start);
    pointSet.add(s.end);
  }
  const points = Array.from(pointSet).sort((a, b) => a - b);

  const runs: RichRun[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (b <= a) continue;
    const chunk = text.slice(a, b);
    const style: StyleProps = {};
    for (const s of clean) {
      if (s.start <= a && s.end >= b) {
        if (s.color !== undefined) style.color = s.color;
        if (s.fontSize !== undefined) style.fontSize = s.fontSize;
        if (s.bold !== undefined) style.bold = s.bold;
      }
    }
    const prev = runs[runs.length - 1];
    if (prev && sameStyle(prev, style)) {
      prev.text += chunk;
    } else {
      runs.push(buildCleanRun(chunk, style));
    }
  }
  return runs;
}

export function runsToPlainAndSpans(runs: RichRun[]): {
  text: string;
  spans: InlineStyleSpan[];
} {
  let text = "";
  const rawSpans: InlineStyleSpan[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const start = text.length;
    text += r.text;
    const end = text.length;
    if (hasAnyProp(r)) {
      rawSpans.push(buildCleanSpan(start, end, r));
    }
  }
  return {
    text,
    spans: sanitizeInlineSpans(rawSpans, text.length),
  };
}

export function applyStyleToRange(
  text: string,
  spans: InlineStyleSpan[],
  start: number,
  end: number,
  patch: InlineStylePatch | "clear",
): InlineStyleSpan[] {
  const s = Math.max(0, Math.min(text.length, Math.floor(start)));
  const e = Math.max(0, Math.min(text.length, Math.floor(end)));
  if (e <= s) return sanitizeInlineSpans(spans, text.length);

  const existing = buildRichRuns(text, spans);
  const nextRuns: RichRun[] = [];
  let offset = 0;

  const patchRun = (runText: string, base: StyleProps): RichRun => {
    if (patch === "clear") return { text: runText };
    const next: StyleProps = { ...base };
    if ("color" in patch) {
      if (patch.color === null || patch.color === undefined) {
        delete next.color;
      } else if (/^#[0-9a-fA-F]{6}$/.test(patch.color.trim())) {
        next.color = patch.color.trim().toLowerCase();
      }
    }
    if ("fontSize" in patch) {
      if (patch.fontSize === null || patch.fontSize === undefined) {
        delete next.fontSize;
      } else if (Number.isFinite(patch.fontSize)) {
        next.fontSize = Math.round(Math.max(10, Math.min(36, patch.fontSize)));
      }
    }
    if ("bold" in patch) {
      if (patch.bold === null || patch.bold === undefined) {
        delete next.bold;
      } else {
        next.bold = patch.bold;
      }
    }
    return buildCleanRun(runText, next);
  };

  for (const run of existing) {
    const rStart = offset;
    const rEnd = offset + run.text.length;
    offset = rEnd;

    if (rEnd <= s || rStart >= e) {
      nextRuns.push(run);
      continue;
    }
    if (rStart < s) {
      nextRuns.push(buildCleanRun(run.text.slice(0, s - rStart), run));
    }
    const midStart = Math.max(s, rStart) - rStart;
    const midEnd = Math.min(e, rEnd) - rStart;
    nextRuns.push(patchRun(run.text.slice(midStart, midEnd), run));
    if (rEnd > e) {
      nextRuns.push(buildCleanRun(run.text.slice(e - rStart), run));
    }
  }

  return runsToPlainAndSpans(nextRuns).spans;
}

export function getRangeStyleSummary(
  text: string,
  spans: InlineStyleSpan[],
  start: number,
  end: number,
): { color?: string; fontSize?: number; bold?: boolean; hasStyle: boolean } {
  const s = Math.max(0, Math.min(text.length, Math.floor(start)));
  const e = Math.max(0, Math.min(text.length, Math.floor(end)));
  if (e <= s) return { hasStyle: false };

  const runs = buildRichRuns(text, spans);
  let offset = 0;
  const overlapping: RichRun[] = [];
  for (const r of runs) {
    const rStart = offset;
    const rEnd = offset + r.text.length;
    offset = rEnd;
    if (rEnd > s && rStart < e) {
      overlapping.push(r);
    }
  }
  if (overlapping.length === 0) return { hasStyle: false };
  const first = overlapping[0]!;
  const sameColor = overlapping.every((r) => r.color === first.color)
    ? first.color
    : undefined;
  const sameSize = overlapping.every((r) => r.fontSize === first.fontSize)
    ? first.fontSize
    : undefined;
  const allBold = overlapping.every((r) => r.bold === true);
  const allNotBold = overlapping.every((r) => r.bold === false);
  const hasStyle = overlapping.some((r) => hasAnyProp(r));
  return {
    color: sameColor,
    fontSize: sameSize,
    bold: allBold ? true : allNotBold ? false : undefined,
    hasStyle,
  };
}

export function splitRichParagraphs(
  text: string,
  spans?: InlineStyleSpan[],
): RichRun[][] {
  if (!text) return [];
  const runs = buildRichRuns(text, spans);
  const sepRe = /\n{2,}/g;
  const rawRanges: { start: number; end: number }[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = sepRe.exec(text)) !== null) {
    rawRanges.push({ start: lastIdx, end: match.index });
    lastIdx = match.index + match[0].length;
  }
  rawRanges.push({ start: lastIdx, end: text.length });

  const paragraphs: RichRun[][] = [];
  for (const raw of rawRanges) {
    const slice = text.slice(raw.start, raw.end);
    const trimmed = slice.trim();
    if (!trimmed) continue;
    const leadWs = slice.length - slice.trimStart().length;
    const trailWs = slice.length - slice.trimEnd().length;
    const pStart = raw.start + leadWs;
    const pEnd = raw.end - trailWs;
    const pRuns: RichRun[] = [];
    let offset = 0;
    for (const r of runs) {
      const rStart = offset;
      const rEnd = offset + r.text.length;
      offset = rEnd;
      if (rEnd <= pStart || rStart >= pEnd) continue;
      const chunk = r.text.slice(
        Math.max(pStart, rStart) - rStart,
        Math.min(pEnd, rEnd) - rStart,
      );
      if (chunk) {
        pRuns.push(buildCleanRun(chunk, r));
      }
    }
    if (pRuns.length > 0) {
      paragraphs.push(pRuns);
    }
  }
  return paragraphs;
}

export function hasFieldInlineStyles(
  styles: IssueInlineStyles | undefined,
  field: RichTextFieldKey,
): boolean {
  return Boolean(styles?.[field] && styles[field]!.length > 0);
}

export function hasAnyInlineStyles(
  styles: IssueInlineStyles | undefined,
): boolean {
  if (!styles) return false;
  return RICH_TEXT_FIELDS.some((f) => hasFieldInlineStyles(styles, f));
}
