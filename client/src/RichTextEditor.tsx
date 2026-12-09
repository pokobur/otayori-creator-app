import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Bold, RotateCcw, Type } from "lucide-react";
import {
  INLINE_COLOR_PALETTE,
  INLINE_SIZE_PRESETS,
  applyStyleToRange,
  buildRichRuns,
  getRangeStyleSummary,
  runsToPlainAndSpans,
  type InlineStylePatch,
  type InlineStyleSpan,
  type RichRun,
} from "./richText";

type SelectionRange = { start: number; end: number };

type StyleProps = {
  color?: string;
  fontSize?: number;
  bold?: boolean;
};

function spansSignature(spans: InlineStyleSpan[]): string {
  return JSON.stringify(spans);
}

function normalizeHexColor(raw: string): string | undefined {
  const s = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  const rgbMatch = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (!rgbMatch) return undefined;
  const toHex = (n: string) =>
    Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, "0");
  return `#${toHex(rgbMatch[1]!)}${toHex(rgbMatch[2]!)}${toHex(rgbMatch[3]!)}`;
}

function readNodeStyle(el: HTMLElement): StyleProps {
  const style: StyleProps = {};
  const dataColor = el.dataset.c || el.style.color;
  if (dataColor) {
    const hex = normalizeHexColor(dataColor);
    if (hex) style.color = hex;
  }
  const dataSize = el.dataset.s || el.style.fontSize;
  if (dataSize) {
    const num = Number.parseFloat(dataSize);
    if (Number.isFinite(num)) {
      style.fontSize = Math.round(Math.max(10, Math.min(36, num)));
    }
  }
  if (el.dataset.b === "1" || el.tagName === "B" || el.tagName === "STRONG") {
    style.bold = true;
  } else if (el.dataset.b === "0") {
    style.bold = false;
  } else if (el.style.fontWeight) {
    const fw = el.style.fontWeight;
    if (fw === "bold" || Number(fw) >= 600) style.bold = true;
    else if (fw === "normal" || (Number(fw) > 0 && Number(fw) <= 500)) {
      style.bold = false;
    }
  }
  return style;
}

const BLOCK_TAGS = new Set(["DIV", "P", "LI", "BLOCKQUOTE", "H1", "H2", "H3"]);

function walkDom(
  root: HTMLElement,
  multiline: boolean,
  onPiece: (
    text: string,
    style: StyleProps,
    node?: Node,
    nodeOffsetStart?: number,
  ) => void,
  stopCheck?: { targetNode: Node; targetOffset: number; found?: number },
): number {
  let emittedLen = 0;

  const emit = (
    text: string,
    style: StyleProps,
    node?: Node,
    nodeOffsetStart?: number,
  ) => {
    if (!text) return;
    onPiece(text, style, node, nodeOffsetStart);
    emittedLen += text.length;
  };

  const isSolePlaceholderBr = (blockEl: HTMLElement): boolean => {
    const children = Array.from(blockEl.childNodes);
    return (
      children.length === 1 &&
      children[0]!.nodeType === Node.ELEMENT_NODE &&
      (children[0] as HTMLElement).tagName === "BR"
    );
  };

  const visit = (node: Node, inherited: StyleProps, suppressSingleBr = false): boolean => {
    if (stopCheck && node === stopCheck.targetNode) {
      if (node.nodeType === Node.TEXT_NODE) {
        const val = node.nodeValue ?? "";
        const sliceLen = Math.max(0, Math.min(val.length, stopCheck.targetOffset));
        const cleanSlice = multiline
          ? sliceLen
          : val.slice(0, sliceLen).replace(/\n/g, "").length;
        stopCheck.found = emittedLen + cleanSlice;
        return true;
      }
      const children = Array.from(node.childNodes);
      const limit = Math.max(0, Math.min(children.length, stopCheck.targetOffset));
      for (let i = 0; i < limit; i += 1) {
        if (visit(children[i]!, inherited, false)) return true;
      }
      stopCheck.found = emittedLen;
      return true;
    }

    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.nodeValue ?? "";
      const txt = multiline ? raw : raw.replace(/\n/g, "");
      emit(txt, inherited, node, 0);
      return false;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const el = node as HTMLElement;
    if (el.dataset.rtSentinel === "1") return false;

    if (el.tagName === "BR") {
      if (multiline && !suppressSingleBr) {
        emit("\n", {});
      }
      return false;
    }

    const own = readNodeStyle(el);
    const nextStyle: StyleProps = {
      ...(inherited.color !== undefined ? { color: inherited.color } : {}),
      ...(inherited.fontSize !== undefined
        ? { fontSize: inherited.fontSize }
        : {}),
      ...(inherited.bold !== undefined ? { bold: inherited.bold } : {}),
      ...own,
    };

    const isBlock = BLOCK_TAGS.has(el.tagName);
    if (isBlock && multiline && el !== root && emittedLen > 0) {
      // Check if previous character was already emitted by prior sibling; block separator adds newline.
      emit("\n", {});
    }

    const singleBrChild = isBlock && isSolePlaceholderBr(el);
    const children = Array.from(el.childNodes);
    for (let i = 0; i < children.length; i += 1) {
      if (visit(children[i]!, nextStyle, singleBrChild)) return true;
    }
    return false;
  };

  visit(root, {}, false);
  return emittedLen;
}

function parseDomToRuns(
  root: HTMLElement,
  multiline: boolean,
  maxLength: number,
): { text: string; spans: InlineStyleSpan[] } {
  const runs: RichRun[] = [];
  let total = 0;
  walkDom(root, multiline, (piece, style) => {
    if (total >= maxLength) return;
    const remaining = maxLength - total;
    const chunk = piece.length > remaining ? piece.slice(0, remaining) : piece;
    total += chunk.length;
    const run: RichRun = { text: chunk };
    if (style.color !== undefined) run.color = style.color;
    if (style.fontSize !== undefined) run.fontSize = style.fontSize;
    if (style.bold !== undefined) run.bold = style.bold;
    runs.push(run);
  });
  return runsToPlainAndSpans(runs);
}

function getSelectionOffsets(
  root: HTMLElement,
  multiline: boolean,
): SelectionRange | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }
  const sCheck = {
    targetNode: range.startContainer,
    targetOffset: range.startOffset,
    found: undefined as number | undefined,
  };
  walkDom(root, multiline, () => {}, sCheck);
  const eCheck = {
    targetNode: range.endContainer,
    targetOffset: range.endOffset,
    found: undefined as number | undefined,
  };
  walkDom(root, multiline, () => {}, eCheck);
  if (sCheck.found === undefined || eCheck.found === undefined) return null;
  return {
    start: Math.min(sCheck.found, eCheck.found),
    end: Math.max(sCheck.found, eCheck.found),
  };
}

function restoreSelectionOffsets(
  root: HTMLElement,
  start: number,
  end: number,
  multiline: boolean,
): void {
  const sel = window.getSelection();
  if (!sel) return;

  type Pos = { node: Node; offset: number };
  let startPos: Pos | null = null;
  let endPos: Pos | null = null;
  let cursor = 0;

  const findChildIndexOf = (parent: Node, child: Node): number => {
    const list = parent.childNodes;
    for (let i = 0; i < list.length; i += 1) {
      if (list[i] === child) return i;
    }
    return 0;
  };

  walkDom(root, multiline, (piece, _style, node) => {
    const pStart = cursor;
    const pEnd = cursor + piece.length;
    cursor = pEnd;

    if (node && node.nodeType === Node.TEXT_NODE) {
      if (!startPos && start >= pStart && start <= pEnd) {
        startPos = { node, offset: start - pStart };
      }
      if (!endPos && end >= pStart && end <= pEnd) {
        endPos = { node, offset: end - pStart };
      }
    } else if (piece === "\n") {
      // Newline sits between nodes cleanly if boundary matches.
      if (!startPos && start === pStart) {
        startPos = { node: root, offset: root.childNodes.length };
      }
      if (!endPos && end === pEnd) {
        endPos = { node: root, offset: root.childNodes.length };
      }
    }
  });

  if (!startPos) {
    startPos = { node: root, offset: root.childNodes.length };
  }
  if (!endPos) {
    endPos = { node: root, offset: root.childNodes.length };
  }

  // Clamp parent offset cleanly when text node wasn't matched directly.
  if (startPos.node === root && start === 0) {
    startPos = { node: root, offset: 0 };
  } else if (startPos.node !== root && startPos.node.parentNode) {
    void findChildIndexOf(startPos.node.parentNode, startPos.node);
  }

  try {
    const range = document.createRange();
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, endPos.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    // Ignore selection errors if node is detached
  }
}

function renderRunsToDom(
  root: HTMLElement,
  runs: RichRun[],
  multiline: boolean,
): void {
  while (root.firstChild) {
    root.removeChild(root.firstChild);
  }

  let plainText = "";
  const appendTextNode = (txt: string, run: RichRun) => {
    if (!txt) return;
    const hasStyle =
      run.color !== undefined ||
      run.fontSize !== undefined ||
      run.bold !== undefined;
    if (!hasStyle) {
      root.appendChild(document.createTextNode(txt));
      return;
    }
    const span = document.createElement("span");
    span.dataset.rt = "1";
    if (run.color !== undefined) {
      span.dataset.c = run.color;
      span.style.color = run.color;
    }
    if (run.fontSize !== undefined) {
      span.dataset.s = String(run.fontSize);
      span.style.fontSize = `${run.fontSize}px`;
    }
    if (run.bold === true) {
      span.dataset.b = "1";
      span.style.fontWeight = "700";
    } else if (run.bold === false) {
      span.dataset.b = "0";
      span.style.fontWeight = "400";
    }
    span.appendChild(document.createTextNode(txt));
    root.appendChild(span);
  };

  for (const run of runs) {
    if (!run.text) continue;
    plainText += run.text;
    if (!multiline) {
      appendTextNode(run.text.replace(/\n/g, ""), run);
      continue;
    }
    const parts = run.text.split("\n");
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) {
        root.appendChild(document.createElement("br"));
      }
      if (parts[i]) {
        appendTextNode(parts[i]!, run);
      }
    }
  }

  if (multiline && plainText.endsWith("\n")) {
    const sentinel = document.createElement("br");
    sentinel.dataset.rtSentinel = "1";
    root.appendChild(sentinel);
  }
}

export function RichTextEditor({
  label,
  ariaLabel,
  placeholder,
  value,
  spans,
  multiline = true,
  minRows = 3,
  maxLength,
  alwaysShowToolbar = false,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  placeholder?: string;
  value: string;
  spans: InlineStyleSpan[];
  multiline?: boolean;
  minRows?: number;
  maxLength: number;
  alwaysShowToolbar?: boolean;
  onChange: (nextText: string, nextSpans: InlineStyleSpan[]) => void;
}) {
  const labelId = useId();
  const editorRef = useRef<HTMLDivElement>(null);
  const isComposingRef = useRef(false);
  const savedSelRef = useRef<SelectionRange | null>(null);
  const lastSyncedRef = useRef<{ text: string; sig: string }>({
    text: "",
    sig: "",
  });

  const [selection, setSelection] = useState<SelectionRange | null>(null);
  const [toolbarOpen, setToolbarOpen] = useState(alwaysShowToolbar);

  const sig = useMemo(() => spansSignature(spans), [spans]);

  // Keep latest callback props accessible inside DOM event handlers.
  const latestPropsRef = useRef({ value, spans, onChange, multiline, maxLength });
  latestPropsRef.current = { value, spans, onChange, multiline, maxLength };

  useEffect(() => {
    const el = editorRef.current;
    if (!el || isComposingRef.current) return;
    if (
      lastSyncedRef.current.text === value &&
      lastSyncedRef.current.sig === sig &&
      el.childNodes.length > 0
    ) {
      return;
    }
    // Check if current DOM already matches incoming props (to preserve user typing caret).
    const domSnapshot = parseDomToRuns(el, multiline, maxLength);
    if (
      domSnapshot.text !== value ||
      spansSignature(domSnapshot.spans) !== sig
    ) {
      const runs = buildRichRuns(value, spans);
      renderRunsToDom(el, runs, multiline);
      // Clear selection if text was replaced externally.
      if (domSnapshot.text !== value) {
        savedSelRef.current = null;
        setSelection(null);
      }
    }
    lastSyncedRef.current = { text: value, sig };
  }, [value, spans, sig, multiline, maxLength]);

  const captureSelection = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const range = getSelectionOffsets(el, multiline);
    if (!range) return;
    if (range.end > range.start) {
      savedSelRef.current = range;
      setSelection(range);
      if (!alwaysShowToolbar) setToolbarOpen(true);
    } else if (document.activeElement === el) {
      savedSelRef.current = null;
      setSelection(null);
    }
  }, [alwaysShowToolbar, multiline]);

  useEffect(() => {
    const onSelectionChange = () => captureSelection();
    document.addEventListener("selectionchange", onSelectionChange);
    return () =>
      document.removeEventListener("selectionchange", onSelectionChange);
  }, [captureSelection]);

  const commitFromDom = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const parsed = parseDomToRuns(el, multiline, maxLength);
    const nextSig = spansSignature(parsed.spans);
    lastSyncedRef.current = { text: parsed.text, sig: nextSig };
    onChange(parsed.text, parsed.spans);
  }, [maxLength, multiline, onChange]);

  const applyPatch = useCallback(
    (patch: InlineStylePatch | "clear") => {
      const el = editorRef.current;
      const range = savedSelRef.current;
      if (!el || !range || range.end <= range.start) return;
      const { value: curText, spans: curSpans } = latestPropsRef.current;
      const s = Math.max(0, Math.min(curText.length, range.start));
      const e = Math.max(0, Math.min(curText.length, range.end));
      if (e <= s) return;

      const nextSpans = applyStyleToRange(curText, curSpans, s, e, patch);
      const nextSig = spansSignature(nextSpans);
      const runs = buildRichRuns(curText, nextSpans);
      renderRunsToDom(el, runs, multiline);
      lastSyncedRef.current = { text: curText, sig: nextSig };
      onChange(curText, nextSpans);

      savedSelRef.current = { start: s, end: e };
      setSelection({ start: s, end: e });
      requestAnimationFrame(() => {
        if (document.activeElement === el) {
          restoreSelectionOffsets(el, s, e, multiline);
        }
      });
    },
    [multiline, onChange],
  );

  const selectedSummary = useMemo(() => {
    if (!selection || selection.end <= selection.start) {
      return { hasStyle: false as const };
    }
    return getRangeStyleSummary(value, spans, selection.start, selection.end);
  }, [selection, value, spans]);

  const hasSelection = Boolean(selection && selection.end > selection.start);
  const selectedSnippet = useMemo(() => {
    if (!hasSelection || !selection) return "";
    const raw = value.slice(selection.start, selection.end).replace(/\s+/g, " ");
    return raw.length > 14 ? `${raw.slice(0, 14)}…` : raw;
  }, [hasSelection, selection, value]);

  const minHeightPx = multiline ? Math.max(64, minRows * 24 + 16) : 40;
  const preventFocusLoss = (e: React.MouseEvent) => {
    e.preventDefault();
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span id={labelId} className="text-sm text-[var(--dim)]">
          {label}
        </span>
        {!alwaysShowToolbar && (
          <button
            type="button"
            aria-expanded={toolbarOpen}
            onMouseDown={preventFocusLoss}
            onClick={() => setToolbarOpen((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold ${
              toolbarOpen || spans.length > 0
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
            }`}
          >
            <Type size={13} />
            部分装飾{spans.length > 0 ? `（${spans.length}箇所）` : ""}
          </button>
        )}
      </div>

      {toolbarOpen && (
        <div
          role="toolbar"
          aria-label={`${ariaLabel}の装飾ツールバー`}
          className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            {hasSelection ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-bold text-[var(--accent)]">
                選択中：「{selectedSnippet}」
              </span>
            ) : (
              <span className="text-[var(--dim)]">
                文字を範囲選択（スマホは長押しで範囲選択）してから色・サイズ・太字を押してください
              </span>
            )}
            {selectedSummary.hasStyle && hasSelection && (
              <button
                type="button"
                onMouseDown={preventFocusLoss}
                aria-label={`${ariaLabel}の選択部分の装飾を解除`}
                onClick={() => applyPatch("clear")}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-bold text-[var(--dim)]"
              >
                <RotateCcw size={12} />
                装飾を解除
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!hasSelection}
              aria-pressed={selectedSummary.bold === true}
              aria-label={`${ariaLabel}の選択部分を太字`}
              onMouseDown={preventFocusLoss}
              onClick={() =>
                applyPatch({
                  bold: selectedSummary.bold === true ? null : true,
                })
              }
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold disabled:opacity-45 ${
                selectedSummary.bold === true
                  ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
              }`}
            >
              <Bold size={13} />
              太字
            </button>

            <span className="mx-0.5 text-xs text-[var(--dim)]">|</span>

            <button
              type="button"
              disabled={!hasSelection}
              aria-pressed={hasSelection && selectedSummary.fontSize === undefined}
              onMouseDown={preventFocusLoss}
              onClick={() => applyPatch({ fontSize: null })}
              className={`rounded-full border px-2 py-1 text-xs font-bold disabled:opacity-45 ${
                hasSelection && selectedSummary.fontSize === undefined
                  ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
              }`}
            >
              標準
            </button>
            {INLINE_SIZE_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                disabled={!hasSelection}
                aria-pressed={selectedSummary.fontSize === p.px}
                onMouseDown={preventFocusLoss}
                onClick={() => applyPatch({ fontSize: p.px })}
                className={`rounded-full border px-2 py-1 text-xs font-bold disabled:opacity-45 ${
                  selectedSummary.fontSize === p.px
                    ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                }`}
              >
                {p.label}
              </button>
            ))}
            <label className="inline-flex items-center gap-1 text-xs text-[var(--dim)]">
              <input
                type="number"
                min={10}
                max={36}
                step={1}
                disabled={!hasSelection}
                aria-label={`${ariaLabel}の選択部分の文字サイズ(px)`}
                value={selectedSummary.fontSize ?? ""}
                placeholder="px"
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    applyPatch({ fontSize: null });
                    return;
                  }
                  const num = Number(raw);
                  if (Number.isFinite(num)) {
                    applyPatch({ fontSize: num });
                  }
                }}
                className="w-14 rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-1 text-xs text-[var(--text)] disabled:opacity-45"
              />
              <span>px</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-bold text-[var(--dim)]">色：</span>
            <button
              type="button"
              disabled={!hasSelection}
              aria-pressed={hasSelection && selectedSummary.color === undefined}
              onMouseDown={preventFocusLoss}
              onClick={() => applyPatch({ color: null })}
              className={`rounded-full border px-2 py-1 text-xs font-bold disabled:opacity-45 ${
                hasSelection && selectedSummary.color === undefined
                  ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
              }`}
            >
              標準
            </button>
            {INLINE_COLOR_PALETTE.map((c) => (
              <button
                key={c.hex}
                type="button"
                disabled={!hasSelection}
                aria-label={`${ariaLabel}の選択部分の色 ${c.label}`}
                aria-pressed={selectedSummary.color === c.hex}
                title={c.label}
                onMouseDown={preventFocusLoss}
                onClick={() => applyPatch({ color: c.hex })}
                className={`h-7 w-7 rounded-full border-2 transition disabled:opacity-45 ${
                  selectedSummary.color === c.hex
                    ? "scale-110 border-[var(--text)] ring-2 ring-[var(--accent)]/40"
                    : "border-white shadow-sm"
                }`}
                style={{ backgroundColor: c.hex }}
              />
            ))}
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)]">
              <input
                type="color"
                disabled={!hasSelection}
                aria-label={`${ariaLabel}の選択部分の色を自由指定`}
                value={selectedSummary.color ?? "#b91c1c"}
                onChange={(e) =>
                  applyPatch({ color: e.target.value.toLowerCase() })
                }
                className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0 disabled:opacity-45"
              />
              <span>自由</span>
            </label>
          </div>
        </div>
      )}

      <div className="relative">
        {value.length === 0 && placeholder && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-3 top-2 text-sm leading-relaxed text-[var(--dim)]/60"
          >
            {placeholder}
          </div>
        )}
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-labelledby={labelId}
          aria-label={ariaLabel}
          aria-multiline={multiline}
          style={{ minHeight: `${minHeightPx}px` }}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false;
            commitFromDom();
          }}
          onInput={() => {
            if (!isComposingRef.current) {
              commitFromDom();
            }
          }}
          onKeyDown={(e) => {
            if (!multiline && e.key === "Enter") {
              e.preventDefault();
            }
          }}
          onKeyUp={captureSelection}
          onMouseUp={captureSelection}
          onTouchEnd={() => {
            window.setTimeout(captureSelection, 40);
          }}
          onPaste={(e) => {
            e.preventDefault();
            const pastedRaw = e.clipboardData.getData("text/plain");
            const pasted = multiline
              ? pastedRaw.replace(/\r\n?/g, "\n")
              : pastedRaw.replace(/[\r\n]+/g, " ");
            const el = editorRef.current;
            if (!el) return;
            const range = getSelectionOffsets(el, multiline);
            const cur = parseDomToRuns(el, multiline, maxLength);
            const s = range ? range.start : cur.text.length;
            const eIdx = range ? range.end : cur.text.length;
            const avail = Math.max(0, maxLength - (cur.text.length - (eIdx - s)));
            const insertText = pasted.slice(0, avail);
            const runs = buildRichRuns(cur.text, cur.spans);
            const nextRuns: RichRun[] = [];
            let offset = 0;
            let inserted = false;
            for (const r of runs) {
              const rStart = offset;
              const rEnd = offset + r.text.length;
              offset = rEnd;
              if (rEnd <= s) {
                nextRuns.push(r);
                continue;
              }
              if (rStart >= eIdx) {
                if (!inserted) {
                  nextRuns.push({ text: insertText });
                  inserted = true;
                }
                nextRuns.push(r);
                continue;
              }
              if (rStart < s) {
                nextRuns.push({ ...r, text: r.text.slice(0, s - rStart) });
              }
              if (!inserted) {
                nextRuns.push({ text: insertText });
                inserted = true;
              }
              if (rEnd > eIdx) {
                nextRuns.push({ ...r, text: r.text.slice(eIdx - rStart) });
              }
            }
            if (!inserted) {
              nextRuns.push({ text: insertText });
            }
            const next = runsToPlainAndSpans(nextRuns);
            renderRunsToDom(el, buildRichRuns(next.text, next.spans), multiline);
            lastSyncedRef.current = {
              text: next.text,
              sig: spansSignature(next.spans),
            };
            onChange(next.text, next.spans);
            const nextCaret = s + insertText.length;
            savedSelRef.current = null;
            setSelection(null);
            restoreSelectionOffsets(el, nextCaret, nextCaret, multiline);
          }}
          className={`w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)] focus:border-[var(--accent)] focus:outline-none ${
            multiline
              ? "whitespace-pre-wrap break-words text-sm leading-relaxed"
              : "whitespace-nowrap overflow-x-auto text-base leading-normal"
          }`}
        />
      </div>
    </div>
  );
}
