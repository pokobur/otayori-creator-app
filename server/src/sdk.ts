import { z } from "zod";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";

export { z };

export interface BlobsClient {
  put(
    key: string,
    data: Uint8Array | Buffer,
    opts?: { contentType?: string },
  ): Promise<void>;
  get(key: string): Promise<{ data: Buffer; contentType: string } | null>;
  getUrl(key: string): Promise<string>;
  delete(key: string): Promise<void>;
}

export interface Ctx {
  db<TSchema extends Record<string, unknown> = Record<string, never>>(): BetterSQLite3Database<TSchema>;
  blobs: BlobsClient;
  invalidateQueries(): void;
}

export interface ActionDef<
  ReqSchema extends z.ZodTypeAny = z.ZodTypeAny,
  ResSchema extends z.ZodTypeAny = z.ZodTypeAny,
> {
  description: string;
  request: ReqSchema;
  response: ResSchema;
  handler(ctx: Ctx, args: z.infer<ReqSchema>): Promise<z.infer<ResSchema>>;
}

export type ActionsModule = Record<string, ActionDef<z.ZodTypeAny, z.ZodTypeAny>>;

export function defineAction<
  ReqSchema extends z.ZodTypeAny,
  ResSchema extends z.ZodTypeAny,
>(def: ActionDef<ReqSchema, ResSchema>): ActionDef<ReqSchema, ResSchema> {
  return def;
}
