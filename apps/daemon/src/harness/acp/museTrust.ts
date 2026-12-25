import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { Effect, Option, Schema } from "effect";
import { findRepoRoot } from "../../git/git.ts";
import { HarnessError } from "../HarnessDriver.ts";
import type { AgentConnection } from "./AgentConnection.ts";
import { museConfigDir } from "./harnesses.ts";
import { guardMuseWorkspace } from "./museMcp.ts";
import { SessionListResponse } from "./protocol.ts";

const decodeTrust = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      schema_version: Schema.Literal(1),
      projects: Schema.optionalKey(
        Schema.Record(
          Schema.String,
          Schema.Struct({
            decision: Schema.Literals(["trusted", "untrusted"]),
          })
        )
      ),
    })
  )
);

const decodeString = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String));

/** JSON.parse folds duplicate fields and 1.0 into 1; Muse rejects those in its trust schema. */
const hasUnambiguousFields = (source: string): boolean => {
  const objects: Set<string>[] = [];

  for (const token of source.matchAll(/"(?:[^"\\]|\\.)*"(?:[ \t\r\n]*:)?|[{}]/gs)) {
    const text = token[0];

    if (text === "{") objects.push(new Set());
    else if (text === "}") objects.pop();
    else if (text.endsWith(":")) {
      const field = decodeString(text.slice(0, -1));
      const keys = objects.at(-1);

      if (keys?.has(field)) return false;
      keys?.add(field);

      if (
        objects.length === 1 &&
        field === "schema_version" &&
        !/^[ \t\r\n]*1[ \t\r\n]*[,}]/.test(source.slice(token.index + text.length))
      )
        return false;
    }
  }

  return true;
};

const missing = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }));

// The nearest checkout boundary must agree with git; a config override cannot lend another root's trust.
const checkoutRoot = async (cwd: string): Promise<string | null> => {
  for (let dir = cwd; ; dir = dirname(dir)) {
    try {
      await lstat(join(dir, ".git"));

      return (await findRepoRoot(cwd)) === dir ? dir : null;
    } catch (error) {
      if (!missing(error)) throw error;
    }

    if (dir === dirname(dir)) return null;
  }
};

const trustedPath = async (path: string) => {
  if (!(await stat(path)).isDirectory()) return null;

  const file = join(museConfigDir(process.env, homedir()), "trust.json");

  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    await readFile(file)
  );

  const store = decodeTrust(source);

  if (Option.isNone(store) || !hasUnambiguousFields(source)) return null;

  const projects = store.value.projects ?? {};
  const exact = projects[path];

  if (exact !== undefined) return exact.decision === "trusted" ? path : null;
  const root = await checkoutRoot(path);

  return root !== null && projects[root]?.decision === "trusted" ? path : null;
};

const trustRefusal = () =>
  new HarnessError({
    harness: "muse",
    message:
      "Muse Code hasn't been trusted for this folder. Run muse here once and trust it, then try again.",
  });

/** Check before granting Muse's per-process trust override; never update its store. */
export const requireMuseWorkspace = Effect.fnUntraced(function* (cwd: string) {
  const canonical = yield* guardMuseWorkspace(cwd);

  const trusted = yield* Effect.tryPromise({
    try: () => trustedPath(canonical),
    catch: trustRefusal,
  });

  if (trusted === null) return yield* trustRefusal();

  return trusted;
});

/** The folder a session opened in, still trusted and still the same one. */
export const confirmMuseWorkspace = Effect.fnUntraced(function* (cwd: string, canonical: string) {
  if ((yield* requireMuseWorkspace(cwd)) !== canonical)
    return yield* new HarnessError({
      harness: "muse",
      message: "This folder changed. Try again.",
    });
});

const decodeList = Schema.decodeUnknownEffect(SessionListResponse);

const verifyCursor = (conn: AgentConnection, cwd: string, sessionId: string) =>
  Effect.gen(function* () {
    const pages = new Set<string>();
    let cursor: string | undefined;

    do {
      const listed = yield* conn.request(
        "session/list",
        cursor === undefined ? { cwd } : { cwd, cursor }
      );

      const page = yield* decodeList(listed);
      const found = page.sessions.find((session) => session.sessionId === sessionId);

      if (found !== undefined)
        return (
          isAbsolute(found.cwd) && (yield* Effect.tryPromise(() => realpath(found.cwd))) === cwd
        );

      cursor = page.nextCursor ?? undefined;

      if (cursor === undefined || pages.has(cursor)) return false;
      pages.add(cursor);
    } while (true);
  });

/** Muse can accept a resume cwd different from the one in its session journal. */
export const requireMuseCursor = (conn: AgentConnection, cwd: string, sessionId: string) =>
  verifyCursor(conn, cwd, sessionId).pipe(
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => false),
    Effect.flatMap((matched) =>
      matched
        ? Effect.void
        : Effect.fail(
            new HarnessError({
              harness: "muse",
              message:
                "Muse Code could not verify that this saved session belongs to this folder. Start a new session here.",
            })
          )
    )
  );
