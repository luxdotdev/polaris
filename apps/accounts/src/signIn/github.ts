import { runWithRequestState } from "@better-auth/core/context";
import type { BetterAuthPlugin } from "better-auth";
import { addOAuthServerContext, createAuthMiddleware, getOAuthState } from "better-auth/api";
import { Option, Schema } from "effect";
import type { Database } from "../db/index.ts";
import { bindPendingSession, PendingBrowser } from "./index.ts";

const decodePending = Schema.decodeUnknownOption(PendingBrowser);

/** Puts the pending nonce into Better Auth's private state, not the public sign-in body. */
export const withPendingGitHubSignIn = <A>(pending: typeof PendingBrowser.Type, start: () => A) =>
  runWithRequestState(new WeakMap(), async () => {
    await addOAuthServerContext({ polarisPendingSignIn: pending });

    return start();
  });

export const pendingGitHubSignIn = (db: Database): BetterAuthPlugin => ({
  id: "polaris-pending-github-sign-in",
  hooks: {
    after: [
      {
        matcher: (ctx) => ctx.path === "/callback/:id" && ctx.params?.["id"] === "github",
        handler: createAuthMiddleware(async (ctx) => {
          const session = ctx.context.newSession?.session;

          if (session === undefined) return;

          const oauth = await getOAuthState();
          const pending = decodePending(oauth?.serverContext?.["polarisPendingSignIn"]);

          if (Option.isSome(pending)) await bindPendingSession(db, pending.value, session.id);
        }),
      },
    ],
  },
});
