import { WebAppHostFeed } from "@polaris/protocol";
import { and, eq } from "drizzle-orm";
import { Schema } from "effect";
import { MAX_WAIT_S } from "../api/longPoll.ts";
import { webHost } from "../db/schema.ts";
import { liveBrowsers } from "./browsers.ts";
import { error, type WebContext } from "./context.ts";
import { listPasskeys } from "./passkeys.ts";

const RECHECK_MS = 5000;

const decodeFeed = Schema.decodeUnknownSync(WebAppHostFeed);

const waitMillis = (url: string) => {
  const seconds = Number(new URL(url).searchParams.get("wait") ?? MAX_WAIT_S);

  return (
    1000 * (Number.isFinite(seconds) ? Math.min(MAX_WAIT_S, Math.max(0, seconds)) : MAX_WAIT_S)
  );
};

const snapshot = async (ctx: WebContext, userId: string) => {
  const [browsers, passkeys] = await Promise.all([
    liveBrowsers(ctx.db, userId),
    listPasskeys(ctx.db, userId),
  ]);

  // Both lists have a stable order. A renewed statement alone leaves the ETag unchanged.
  const body = JSON.stringify(decodeFeed({ browsers, passkeys }));
  const etag = `"${new Bun.CryptoHasher("sha256").update(body).digest("base64url")}"`;

  return { body, etag };
};

/** A Host receives only its Account's live browser keys and passkeys, never a statement. */
export const hostFeed = async (ctx: WebContext, request: Request, hostId: string, hash: string) => {
  const deadline = ctx.pollTiming.now() + waitMillis(request.url);
  const matches = and(eq(webHost.hostId, hostId), eq(webHost.capabilityHash, hash));

  const [host] = await ctx.db
    .update(webHost)
    .set({ lastSeenAt: new Date() })
    .where(matches)
    .returning({ userId: webHost.userId });

  if (!host) return error("Unauthorized", 401);
  const { userId } = host;
  const previous = request.headers.get("if-none-match");

  while (true) {
    // Subscribe before reading so a change during either query cannot be lost.
    const wake = Promise.withResolvers<void>();
    const notify = () => wake.resolve();
    ctx.events.addEventListener(userId, notify);
    request.signal.addEventListener("abort", notify);
    let cancel: (() => void) | undefined;

    try {
      const { body, etag } = await snapshot(ctx, userId);
      // DELETE and replacement invalidate even a request already waiting on another instance.
      const [live] = await ctx.db.select({ id: webHost.hostId }).from(webHost).where(matches);

      if (!live) return error("Unauthorized", 401);
      const headers = { etag, "cache-control": "no-store", "content-type": "application/json" };

      if (previous !== etag) return new Response(body, { headers });
      const remaining = deadline - ctx.pollTiming.now();

      if (remaining <= 0 || request.signal.aborted)
        return new Response(null, { status: 304, headers });
      cancel = ctx.pollTiming.after(Math.min(remaining, RECHECK_MS), notify);
      await wake.promise;
    } finally {
      cancel?.();
      request.signal.removeEventListener("abort", notify);
      ctx.events.removeEventListener(userId, notify);
    }
  }
};
