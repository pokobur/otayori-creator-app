import { toCanvas } from "html-to-image";
import { jsPDF } from "jspdf";

export type Orientation = "portrait" | "landscape";
export type PagePreset =
  | "phone-portrait"
  | "a4-portrait"
  | "b5-portrait"
  | "a4-landscape"
  | "wide-landscape"
  | "b5-landscape"
  | "custom";

export type PageSpec = {
  orientation: Orientation;
  preset: PagePreset;
  label: string;
  widthMm: number;
  heightMm: number;
  cssWidth: number;
  cssHeight: number;
  pngWidth: number;
  pngHeight: number;
  pdfWidthMm: number;
  pdfHeightMm: number;
};

export const PAGE_PRESET_OPTIONS: {
  key: PagePreset;
  orientation: Orientation | "both";
  label: string;
  widthMm: number;
  heightMm: number;
}[] = [
  { key: "phone-portrait", orientation: "portrait", label: "スマホ縦長（9:16）", widthMm: 108, heightMm: 192 },
  { key: "a4-portrait", orientation: "portrait", label: "A4縦（210×297mm）", widthMm: 210, heightMm: 297 },
  { key: "b5-portrait", orientation: "portrait", label: "B5縦（182×257mm）", widthMm: 182, heightMm: 257 },
  { key: "a4-landscape", orientation: "landscape", label: "A4横（297×210mm）", widthMm: 297, heightMm: 210 },
  { key: "wide-landscape", orientation: "landscape", label: "横長ワイド（16:9）", widthMm: 297, heightMm: 167 },
  { key: "b5-landscape", orientation: "landscape", label: "B5横（257×182mm）", widthMm: 257, heightMm: 182 },
  { key: "custom", orientation: "both", label: "任意サイズ（幅×高さ mm）", widthMm: 210, heightMm: 297 },
];

function clampMm(n: number | undefined, fallback: number): number {
  if (!n || !Number.isFinite(n)) return fallback;
  return Math.max(80, Math.min(420, Math.round(n)));
}

export function resolvePageSpec(
  template?: {
    orientation?: string;
    pagePreset?: string;
    customWidthMm?: number;
    customHeightMm?: number;
  } | null,
): PageSpec {
  const orientation: Orientation =
    template?.orientation === "landscape" ? "landscape" : "portrait";
  const presetRaw = template?.pagePreset ?? (orientation === "landscape" ? "a4-landscape" : "a4-portrait");

  if (presetRaw === "phone-portrait") {
    return {
      orientation: "portrait",
      preset: "phone-portrait",
      label: "スマホ縦長（9:16）",
      widthMm: 108,
      heightMm: 192,
      cssWidth: 430,
      cssHeight: 764,
      pngWidth: 1080,
      pngHeight: 1920,
      pdfWidthMm: 108,
      pdfHeightMm: 192,
    };
  }
  if (presetRaw === "b5-portrait") {
    return {
      orientation: "portrait",
      preset: "b5-portrait",
      label: "B5縦（182×257mm）",
      widthMm: 182,
      heightMm: 257,
      cssWidth: 600,
      cssHeight: 847,
      pngWidth: 1360,
      pngHeight: 1920,
      pdfWidthMm: 182,
      pdfHeightMm: 257,
    };
  }
  if (presetRaw === "a4-landscape") {
    return {
      orientation: "landscape",
      preset: "a4-landscape",
      label: "A4横（297×210mm）",
      widthMm: 297,
      heightMm: 210,
      cssWidth: 840,
      cssHeight: 594,
      pngWidth: 1920,
      pngHeight: 1358,
      pdfWidthMm: 297,
      pdfHeightMm: 210,
    };
  }
  if (presetRaw === "wide-landscape") {
    return {
      orientation: "landscape",
      preset: "wide-landscape",
      label: "横長ワイド（16:9）",
      widthMm: 297,
      heightMm: 167,
      cssWidth: 840,
      cssHeight: 472,
      pngWidth: 1920,
      pngHeight: 1080,
      pdfWidthMm: 297,
      pdfHeightMm: 167,
    };
  }
  if (presetRaw === "b5-landscape") {
    return {
      orientation: "landscape",
      preset: "b5-landscape",
      label: "B5横（257×182mm）",
      widthMm: 257,
      heightMm: 182,
      cssWidth: 800,
      cssHeight: 566,
      pngWidth: 1920,
      pngHeight: 1360,
      pdfWidthMm: 257,
      pdfHeightMm: 182,
    };
  }
  if (presetRaw === "custom") {
    const wMm = clampMm(template?.customWidthMm, orientation === "landscape" ? 297 : 210);
    const hMm = clampMm(template?.customHeightMm, orientation === "landscape" ? 210 : 297);
    const effOri: Orientation = wMm > hMm ? "landscape" : "portrait";
    const cssWidth = effOri === "landscape" ? 840 : 640;
    const cssHeight = Math.max(280, Math.min(1280, Math.round(cssWidth * (hMm / wMm))));
    const longSide = 1920;
    const pngWidth = wMm >= hMm ? longSide : Math.max(400, Math.round(longSide * (wMm / hMm)));
    const pngHeight = hMm >= wMm ? longSide : Math.max(400, Math.round(longSide * (hMm / wMm)));
    return {
      orientation: effOri,
      preset: "custom",
      label: `任意サイズ（${wMm}×${hMm}mm）`,
      widthMm: wMm,
      heightMm: hMm,
      cssWidth,
      cssHeight,
      pngWidth,
      pngHeight,
      pdfWidthMm: wMm,
      pdfHeightMm: hMm,
    };
  }

  if (orientation === "landscape") {
    return {
      orientation: "landscape",
      preset: "a4-landscape",
      label: "A4横（297×210mm）",
      widthMm: 297,
      heightMm: 210,
      cssWidth: 840,
      cssHeight: 594,
      pngWidth: 1920,
      pngHeight: 1358,
      pdfWidthMm: 297,
      pdfHeightMm: 210,
    };
  }

  return {
    orientation: "portrait",
    preset: "a4-portrait",
    label: "A4縦（210×297mm）",
    widthMm: 210,
    heightMm: 297,
    cssWidth: 640,
    cssHeight: 905,
    pngWidth: 1358,
    pngHeight: 1920,
    pdfWidthMm: 210,
    pdfHeightMm: 297,
  };
}

export type ExportDownloadResult = {
  blobUrl: string;
  filename: string;
  size: number;
};

export async function waitForImages(root: HTMLElement): Promise<void> {
  const imgs = Array.from(root.querySelectorAll("img"));
  await Promise.all(
    imgs.map(async (img) => {
      if (!img.complete) {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 5000);
          const done = () => {
            window.clearTimeout(timer);
            resolve();
          };
          img.addEventListener("load", done, { once: true });
          img.addEventListener("error", done, { once: true });
        });
      }
      if (typeof img.decode === "function") {
        await img.decode().catch(() => undefined);
      }
    }),
  );
  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => undefined),
      new Promise<void>((r) => window.setTimeout(r, 800)),
    ]);
  }
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

function toReadableExportError(err: unknown): Error {
  if (err instanceof Error && err.message) {
    return err;
  }
  return new Error(
    "書き出し画像の生成に失敗しました。もう一度お試しください。",
  );
}

async function renderToExactCanvas(
  el: HTMLElement,
  opts: {
    cssWidth: number;
    cssHeight: number;
    targetWidth: number;
    targetHeight: number;
  },
): Promise<HTMLCanvasElement> {
  const pixelRatio = Math.min(
    3,
    Math.max(
      opts.targetWidth / opts.cssWidth,
      opts.targetHeight / opts.cssHeight,
    ),
  );
  let srcCanvas: HTMLCanvasElement | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const candidate = await toCanvas(el, {
        width: opts.cssWidth,
        height: opts.cssHeight,
        pixelRatio,
        backgroundColor: "#ffffff",
        cacheBust: false,
        skipFonts: true,
      });
      if (candidate.width > 0 && candidate.height > 0) {
        srcCanvas = candidate;
        break;
      }
      lastError = new Error("書き出し画像のサイズが0になりました。");
    } catch (e) {
      lastError = e;
    }
    if (attempt === 0) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }
  }
  if (!srcCanvas) {
    throw toReadableExportError(lastError);
  }

  const outCanvas = document.createElement("canvas");
  outCanvas.width = opts.targetWidth;
  outCanvas.height = opts.targetHeight;
  const ctx2d = outCanvas.getContext("2d");
  if (!ctx2d) throw new Error("画像の描画領域を作成できませんでした");
  ctx2d.fillStyle = "#ffffff";
  ctx2d.fillRect(0, 0, opts.targetWidth, opts.targetHeight);
  ctx2d.imageSmoothingEnabled = true;
  ctx2d.imageSmoothingQuality = "high";
  ctx2d.drawImage(srcCanvas, 0, 0, opts.targetWidth, opts.targetHeight);
  return outCanvas;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) {
    throw new Error("画像データの変換に失敗しました");
  }
  const meta = dataUrl.slice(0, commaIdx);
  const b64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = meta.match(/data:([^;]+)/);
  const mime = mimeMatch ? mimeMatch[1] : "image/png";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
          return;
        }
        try {
          resolve(dataUrlToBlob(canvas.toDataURL("image/png")));
        } catch (e) {
          reject(toReadableExportError(e));
        }
      }, "image/png");
      return;
    }
    try {
      resolve(dataUrlToBlob(canvas.toDataURL("image/png")));
    } catch (e) {
      reject(toReadableExportError(e));
    }
  });
}

function triggerBlobDownload(blob: Blob, filename: string): string {
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return blobUrl;
}

export async function downloadNewsletterPng(
  el: HTMLElement,
  filename: string,
  spec: PageSpec,
): Promise<ExportDownloadResult> {
  const outCanvas = await renderToExactCanvas(el, {
    cssWidth: spec.cssWidth,
    cssHeight: spec.cssHeight,
    targetWidth: spec.pngWidth,
    targetHeight: spec.pngHeight,
  });
  const blob = await canvasToPngBlob(outCanvas);
  const blobUrl = triggerBlobDownload(blob, filename);
  return { blobUrl, filename, size: blob.size };
}

export async function downloadNewsletterPdf(
  el: HTMLElement,
  filename: string,
  spec: PageSpec,
): Promise<ExportDownloadResult> {
  const longSide = 2339;
  const targetWidth =
    spec.pdfWidthMm >= spec.pdfHeightMm
      ? longSide
      : Math.max(600, Math.round(longSide * (spec.pdfWidthMm / spec.pdfHeightMm)));
  const targetHeight =
    spec.pdfHeightMm >= spec.pdfWidthMm
      ? longSide
      : Math.max(600, Math.round(longSide * (spec.pdfHeightMm / spec.pdfWidthMm)));
  const outCanvas = await renderToExactCanvas(el, {
    cssWidth: spec.cssWidth,
    cssHeight: spec.cssHeight,
    targetWidth,
    targetHeight,
  });
  const dataUrl = outCanvas.toDataURL("image/png");
  const pdf = new jsPDF({
    orientation: spec.orientation,
    unit: "mm",
    format: [spec.pdfWidthMm, spec.pdfHeightMm],
    compress: true,
  });
  pdf.addImage(
    dataUrl,
    "PNG",
    0,
    0,
    spec.pdfWidthMm,
    spec.pdfHeightMm,
    undefined,
    "FAST",
  );
  const pdfBlob = pdf.output("blob");
  const blobUrl = triggerBlobDownload(pdfBlob, filename);
  return { blobUrl, filename, size: pdfBlob.size };
}
