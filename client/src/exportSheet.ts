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

export async function waitForImages(root: HTMLElement): Promise<void> {
  const imgs = Array.from(root.querySelectorAll("img"));
  await Promise.all(
    imgs.map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => resolve();
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
      });
    }),
  );
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

async function renderToExactPngDataUrl(
  el: HTMLElement,
  opts: {
    cssWidth: number;
    cssHeight: number;
    targetWidth: number;
    targetHeight: number;
  },
): Promise<string> {
  const pixelRatio = Math.max(
    opts.targetWidth / opts.cssWidth,
    opts.targetHeight / opts.cssHeight,
  );
  const srcCanvas = await toCanvas(el, {
    width: opts.cssWidth,
    height: opts.cssHeight,
    pixelRatio,
    backgroundColor: "#ffffff",
    cacheBust: true,
    skipFonts: true,
  });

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
  return outCanvas.toDataURL("image/png");
}

function triggerDownload(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export async function downloadNewsletterPng(
  el: HTMLElement,
  filename: string,
  spec: PageSpec,
): Promise<void> {
  const dataUrl = await renderToExactPngDataUrl(el, {
    cssWidth: spec.cssWidth,
    cssHeight: spec.cssHeight,
    targetWidth: spec.pngWidth,
    targetHeight: spec.pngHeight,
  });
  triggerDownload(dataUrl, filename);
}

export async function downloadNewsletterPdf(
  el: HTMLElement,
  filename: string,
  spec: PageSpec,
): Promise<void> {
  const longSide = 2339;
  const targetWidth =
    spec.pdfWidthMm >= spec.pdfHeightMm
      ? longSide
      : Math.max(600, Math.round(longSide * (spec.pdfWidthMm / spec.pdfHeightMm)));
  const targetHeight =
    spec.pdfHeightMm >= spec.pdfWidthMm
      ? longSide
      : Math.max(600, Math.round(longSide * (spec.pdfHeightMm / spec.pdfWidthMm)));
  const dataUrl = await renderToExactPngDataUrl(el, {
    cssWidth: spec.cssWidth,
    cssHeight: spec.cssHeight,
    targetWidth,
    targetHeight,
  });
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
  pdf.save(filename);
}
