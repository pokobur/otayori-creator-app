export type PreparedPhoto = {
  dataBase64: string;
  mimeType: string;
  thumbBase64?: string;
  thumbMimeType?: string;
};

async function fileToBase64Fallback(
  file: Blob,
): Promise<{ dataBase64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve({
        dataBase64: commaIdx >= 0 ? result.slice(commaIdx + 1) : result,
        mimeType: file.type || "image/png",
      });
    };
    reader.onerror = () => reject(new Error("ファイルを読み込めませんでした"));
    reader.readAsDataURL(file);
  });
}

function renderBitmapToJpegBase64(
  bitmap: ImageBitmap,
  maxDim: number,
  quality: number,
): string | null {
  const longest = Math.max(bitmap.width, bitmap.height);
  if (longest <= 0) return null;
  const scale = Math.min(1, maxDim / longest);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx2d = canvas.getContext("2d");
  if (!ctx2d) return null;
  // White fill avoids black background when converting transparent PNGs to JPEG.
  ctx2d.fillStyle = "#ffffff";
  ctx2d.fillRect(0, 0, canvas.width, canvas.height);
  ctx2d.imageSmoothingEnabled = true;
  ctx2d.imageSmoothingQuality = "high";
  ctx2d.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  const idx = dataUrl.indexOf(",");
  return idx >= 0 ? dataUrl.slice(idx + 1) : null;
}

export async function preparePhotoAssets(blob: Blob): Promise<PreparedPhoto> {
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const fullBase64 = renderBitmapToJpegBase64(bitmap, 1280, 0.82);
    const thumbBase64 = renderBitmapToJpegBase64(bitmap, 400, 0.72);
    if (fullBase64) {
      return {
        dataBase64: fullBase64,
        mimeType: "image/jpeg",
        ...(thumbBase64
          ? { thumbBase64, thumbMimeType: "image/jpeg" }
          : {}),
      };
    }
  } catch {
    // Fall back to original bytes below.
  } finally {
    bitmap?.close();
  }
  const orig = await fileToBase64Fallback(blob);
  return { dataBase64: orig.dataBase64, mimeType: orig.mimeType };
}

export async function createThumbnailFromBytes(
  bytes: Uint8Array,
  mimeType: string,
): Promise<{ thumbBase64: string; thumbMimeType: string } | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: mimeType || "image/png" });
    bitmap = await createImageBitmap(blob);
    const thumbBase64 = renderBitmapToJpegBase64(bitmap, 400, 0.72);
    if (!thumbBase64) return null;
    return { thumbBase64, thumbMimeType: "image/jpeg" };
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}
