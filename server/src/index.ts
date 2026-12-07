import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { ZodError } from "zod";
import { Actions } from "./actions";
import * as schema from "./schema";
import type { ActionDef, BlobsClient, Ctx } from "./sdk";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../..");
const DB_PATH = path.join(ROOT_DIR, "app.db");
const DRIZZLE_DIR = path.join(ROOT_DIR, "drizzle");
const BLOBS_DIR = path.join(ROOT_DIR, "blobs");
const CLIENT_DIST_DIR = path.join(ROOT_DIR, "client/dist");

const MAX_BODY_BYTES = 50 * 1024 * 1024;
const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST ?? "127.0.0.1";

const sqlite = new Database(DB_PATH);
sqlite.pragma("journal_mode = WAL");
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: DRIZZLE_DIR });

function resolveBlobPath(key: string): string {
  const normalized = key.replace(/^\/+/, "");
  if (!normalized || normalized.includes("..")) {
    throw new Error("不正なファイルキーです");
  }
  const target = path.resolve(BLOBS_DIR, normalized);
  if (target !== BLOBS_DIR && !target.startsWith(BLOBS_DIR + path.sep)) {
    throw new Error("不正なファイルパスです");
  }
  return target;
}

const blobs: BlobsClient = {
  async put(key, data, opts) {
    const filePath = resolveBlobPath(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, data);
    if (opts?.contentType) {
      await fs.writeFile(
        `${filePath}.meta.json`,
        JSON.stringify({ contentType: opts.contentType }),
        "utf8",
      );
    }
  },
  async get(key) {
    const filePath = resolveBlobPath(key);
    try {
      const data = await fs.readFile(filePath);
      let contentType = "application/octet-stream";
      try {
        const metaRaw = await fs.readFile(`${filePath}.meta.json`, "utf8");
        const meta = JSON.parse(metaRaw) as { contentType?: string };
        if (meta.contentType) contentType = meta.contentType;
      } catch {
        const ext = path.extname(filePath).toLowerCase();
        if (MIME_BY_EXT[ext]) contentType = MIME_BY_EXT[ext];
      }
      return { data, contentType };
    } catch {
      return null;
    }
  },
  async getUrl(key) {
    const normalized = key.replace(/^\/+/, "");
    return `/blobs/${normalized}`;
  },
  async delete(key) {
    const filePath = resolveBlobPath(key);
    await fs.unlink(filePath).catch(() => undefined);
    await fs.unlink(`${filePath}.meta.json`).catch(() => undefined);
  },
};

const ctx: Ctx = {
  db<TSchema extends Record<string, unknown>>() {
    return db as unknown as ReturnType<Ctx["db"]> &
      import("drizzle-orm/better-sqlite3").BetterSQLite3Database<TSchema>;
  },
  blobs,
  invalidateQueries() {
    // Client-side React Query invalidates queries on mutation success.
  },
};

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("リクエストサイズが大きすぎます"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

async function serveBlob(
  res: http.ServerResponse,
  rawPath: string,
): Promise<void> {
  const key = decodeURIComponent(rawPath.replace(/^\/blobs\//, ""));
  if (key.endsWith(".meta.json")) {
    res.writeHead(404);
    res.end();
    return;
  }
  let filePath: string;
  try {
    filePath = resolveBlobPath(key);
  } catch {
    res.writeHead(400);
    res.end("Bad request");
    return;
  }
  try {
    const data = await fs.readFile(filePath);
    let contentType = "application/octet-stream";
    try {
      const metaRaw = await fs.readFile(`${filePath}.meta.json`, "utf8");
      const meta = JSON.parse(metaRaw) as { contentType?: string };
      if (meta.contentType) contentType = meta.contentType;
    } catch {
      const ext = path.extname(filePath).toLowerCase();
      if (MIME_BY_EXT[ext]) contentType = MIME_BY_EXT[ext];
    }
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
    });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}

async function serveStatic(
  res: http.ServerResponse,
  pathname: string,
): Promise<boolean> {
  try {
    await fs.access(CLIENT_DIST_DIR);
  } catch {
    return false;
  }
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const candidate = path.resolve(CLIENT_DIST_DIR, rel);
  if (
    candidate !== CLIENT_DIST_DIR &&
    !candidate.startsWith(CLIENT_DIST_DIR + path.sep)
  ) {
    return false;
  }
  let target = candidate;
  try {
    const stat = await fs.stat(target);
    if (stat.isDirectory()) target = path.join(target, "index.html");
  } catch {
    target = path.join(CLIENT_DIST_DIR, "index.html");
  }
  try {
    const data = await fs.readFile(target);
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_BY_EXT[ext] ?? "application/octet-stream",
    });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/health") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "POST" && pathname === "/actions") {
    try {
      const raw = await readBody(req);
      const parsedBody = JSON.parse(raw) as { action?: unknown; args?: unknown };
      const actionName = typeof parsedBody.action === "string" ? parsedBody.action : "";
      const actionMap = Actions as Record<string, ActionDef>;
      const def = Object.prototype.hasOwnProperty.call(actionMap, actionName)
        ? actionMap[actionName]
        : undefined;
      if (!def) {
        sendJson(res, 404, { error: `Unknown action: ${actionName}` });
        return;
      }
      const validatedArgs = def.request.parse(parsedBody.args ?? {});
      const result = await def.handler(ctx, validatedArgs);
      const validatedRes = def.response.parse(result);
      sendJson(res, 200, validatedRes);
    } catch (err) {
      if (err instanceof ZodError) {
        const first = err.issues[0];
        const msg = first?.message ?? "入力内容を確認してください";
        sendJson(res, 400, { error: msg });
        return;
      }
      const message =
        err instanceof Error ? err.message : "サーバーエラーが発生しました";
      sendJson(res, 400, { error: message });
    }
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/blobs/")) {
    await serveBlob(res, pathname);
    return;
  }

  if (req.method === "GET") {
    const served = await serveStatic(res, pathname);
    if (served) return;
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
});
