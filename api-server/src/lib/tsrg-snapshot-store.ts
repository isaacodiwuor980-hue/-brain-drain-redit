import { config } from "./config";
import { supabase, SupabaseError } from "./supabase";
import { decodeTsrgCursor, encodeTsrgCursor } from "./tsrg-cursor";

export type TsrgSnapshotBucket = "top" | "rising" | "fairness" | "discovery";
export type TsrgSnapshotItemInput = Readonly<{
  position: number;
  post_id: string;
  bucket: TsrgSnapshotBucket;
}>;

export type TsrgSnapshotPageItem = Readonly<{
  position: number;
  bucket: TsrgSnapshotBucket;
  id: string;
  userId: string;
  topicId: string;
  content: string;
  tags: string[] | null;
  postType: string;
  event: unknown;
  mediaUrls: string[] | null;
  brainId: string | null;
  repostCount: number;
  createdAt: string;
  commentCount: number;
  topicName: string | null;
  authorDisplayName: string | null;
  authorAvatarUrl: string | null;
}>;

export type TsrgSnapshotPage = Readonly<{
  snapshotId: string;
  expiresAt: string;
  items: TsrgSnapshotPageItem[];
  nextPosition: number;
  hasMore: boolean;
  nextCursor: string | null;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BUCKETS = new Set<TsrgSnapshotBucket>(["top", "rising", "fairness", "discovery"]);

function signingSecret(): string {
  const secret = config.tsrg.cursorSecret;
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("TSRG_CURSOR_SECRET must contain at least 32 random bytes");
  }
  return secret;
}

function validateSnapshotItems(items: readonly TsrgSnapshotItemInput[]): void {
  if (!Array.isArray(items) || items.length > 200) throw new RangeError("Invalid TSRG snapshot item count");
  const ids = new Set<string>();
  items.forEach((item, index) => {
    if (!item || item.position !== index || typeof item.post_id !== "string" ||
        !item.post_id || ids.has(item.post_id) || !BUCKETS.has(item.bucket)) {
      throw new RangeError("Invalid TSRG snapshot item set");
    }
    ids.add(item.post_id);
  });
}

export async function createTsrgSnapshot(input: Readonly<{
  viewerId: string;
  requestId: string;
  scorerVersion: string;
  allocatorVersion: string;
  seed: number;
  expiresAt: string;
  items: readonly TsrgSnapshotItemInput[];
}>): Promise<string> {
  signingSecret();
  validateSnapshotItems(input.items);
  if (!UUID.test(input.viewerId) || !UUID.test(input.requestId) ||
      !Number.isSafeInteger(input.seed) || input.seed < 0 || input.seed > 0xffffffff ||
      !Number.isFinite(Date.parse(input.expiresAt)) ||
      Date.parse(input.expiresAt) <= Date.now() ||
      Date.parse(input.expiresAt) > Date.now() + 15 * 60 * 1000 ||
      input.scorerVersion.length < 1 || input.scorerVersion.length > 80 ||
      input.allocatorVersion.length < 1 || input.allocatorVersion.length > 80) {
    throw new RangeError("Invalid TSRG snapshot metadata");
  }

  const snapshotId = await supabase.rpc<string>("create_tsrg_feed_snapshot_v1", {
    p_viewer_id: input.viewerId,
    p_request_id: input.requestId,
    p_scorer_version: input.scorerVersion,
    p_allocator_version: input.allocatorVersion,
    p_seed: input.seed,
    p_expires_at: input.expiresAt,
    p_items: input.items,
  });
  if (typeof snapshotId !== "string" || !UUID.test(snapshotId)) {
    throw new SupabaseError("Unexpected TSRG snapshot creation response", 502);
  }
  return snapshotId;
}

function parseSnapshotPage(
  value: unknown,
  expectedSnapshotId: string,
  limit: number,
  afterPosition = -1,
): Omit<TsrgSnapshotPage, "nextCursor"> {
  if (!value || typeof value !== "object") throw new SupabaseError("Invalid TSRG snapshot page response", 502);
  const page = value as Record<string, unknown>;
  if (page.snapshotId !== expectedSnapshotId ||
      typeof page.expiresAt !== "string" || !Number.isFinite(Date.parse(page.expiresAt)) ||
      !Array.isArray(page.items) ||
      !Number.isSafeInteger(page.nextPosition) || (page.nextPosition as number) < -1 ||
      typeof page.hasMore !== "boolean") {
    throw new SupabaseError("Invalid TSRG snapshot page response", 502);
  }

  const seen = new Set<string>();
  const items = page.items.map((raw): TsrgSnapshotPageItem => {
    if (!raw || typeof raw !== "object") throw new SupabaseError("Invalid TSRG snapshot item", 502);
    const item = raw as Record<string, unknown>;
    if (!Number.isSafeInteger(item.position) || (item.position as number) < 0 ||
        typeof item.bucket !== "string" || !BUCKETS.has(item.bucket as TsrgSnapshotBucket) ||
        typeof item.id !== "string" || !item.id || seen.has(item.id) ||
        typeof item.userId !== "string" || typeof item.topicId !== "string" ||
        typeof item.content !== "string" || typeof item.postType !== "string" ||
        typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt)) ||
        !Number.isSafeInteger(item.repostCount) || !Number.isSafeInteger(item.commentCount)) {
      throw new SupabaseError("Invalid TSRG snapshot item", 502);
    }
    seen.add(item.id);
    return item as unknown as TsrgSnapshotPageItem;
  });

  if (items.length > limit ||
      items.some((item, index) =>
        item.position <= afterPosition ||
        item.position > (page.nextPosition as number) ||
        (index > 0 && items[index - 1].position >= item.position)) ||
      (page.hasMore && ((page.nextPosition as number) < 0 || (page.nextPosition as number) <= afterPosition))) {
    throw new SupabaseError("Invalid TSRG snapshot ordering", 502);
  }

  return {
    snapshotId: expectedSnapshotId,
    expiresAt: page.expiresAt,
    items,
    nextPosition: page.nextPosition as number,
    hasMore: page.hasMore,
  };
}

export async function readTsrgSnapshotPage(input: Readonly<{
  viewerId: string;
  snapshotId: string;
  cursor?: string | null;
  limit?: number;
}>): Promise<TsrgSnapshotPage> {
  if (!UUID.test(input.viewerId) || !UUID.test(input.snapshotId)) {
    throw new RangeError("Invalid TSRG snapshot identity");
  }
  const limit = input.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    throw new RangeError("Invalid TSRG snapshot page size");
  }

  const secret = signingSecret();
  let afterPosition = -1;
  if (input.cursor) {
    const decoded = decodeTsrgCursor(input.cursor, input.viewerId, secret);
    if (!decoded || decoded.snapshotId !== input.snapshotId) {
      throw new SupabaseError("Invalid or expired TSRG cursor", 400);
    }
    afterPosition = decoded.position;
  }

  const raw = await supabase.rpc<unknown>("read_tsrg_feed_snapshot_page_v1", {
    p_viewer_id: input.viewerId,
    p_snapshot_id: input.snapshotId,
    p_after_position: afterPosition,
    p_limit: limit,
  });
  const page = parseSnapshotPage(raw, input.snapshotId, limit, afterPosition);
  const expiresAt = Math.floor(Date.parse(page.expiresAt) / 1000);
  if (page.hasMore && (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000))) {
    throw new SupabaseError("TSRG snapshot expired", 404);
  }
  const nextCursor = page.hasMore
    ? encodeTsrgCursor({
      v: 1,
      viewerId: input.viewerId,
      snapshotId: input.snapshotId,
      position: page.nextPosition,
      expiresAt,
    }, secret)
    : null;

  return { ...page, nextCursor };
}
