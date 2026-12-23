/** A Turn's diff in a checkout another Agent Session shares (ADR 0153), as the phone shows it. */
import { expect, test } from "bun:test";
import type { ClientBlobs, DaemonClient } from "@polaris/client/rpc";
import {
  BlobId,
  type ChangedBy,
  DiffFile,
  type OtherChanges,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { diffRows } from "./diffRows.ts";
import { otherChangesTitle } from "./otherChanges.ts";
import { diffOf, diffSectionOf, othersOf } from "./ReviewView/body.ts";
import { loadTurnDiff } from "./turnDiff.ts";

const PATCH = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1 +1 @@
-old
+new
`;

const water: ChangedBy = { sessionId: SessionId.make("s2"), title: "Water the plums" };

const others: OtherChanges = {
  files: [{ path: "src/plums.ts", status: "modified", by: [water] }],
  more: 0,
};

/** What the app loads from a Host that, asked for one session's changes, answers `patch`. */
const load = (patch: string) => {
  const entry = {
    path: "a.ts",
    oldPath: null,
    status: "modified" as const,
    offset: 0,
    length: patch.length,
    additions: 1,
    deletions: 1,
    binary: false,
    generated: null,
    alsoChangedBy: [water],
  };

  // A Host told nothing of `attributed` answers as an older one: every change, and no marks.
  const ask = ({ spec }: { readonly spec: { readonly attributed?: boolean } }) => {
    const answer = { blobId: BlobId.make("b1"), size: patch.length, files: 1, fileIndex: [] };

    return Effect.succeed(
      spec.attributed === true
        ? { ...answer, fileIndex: patch === "" ? [] : [new DiffFile(entry)], otherChanges: others }
        : answer
    );
  };

  // SAFETY: the loader calls it in its plain form and reads only the answer.
  const client: Partial<DaemonClient> = { "git.diff": ask as DaemonClient["git.diff"] };

  const blobs: Partial<ClientBlobs> = {
    take: () => Effect.succeed(new TextEncoder().encode(patch)),
  };

  return Effect.runPromise(
    loadTurnDiff(
      // SAFETY: the loader calls only `git.diff` and `take`.
      { client: client as DaemonClient, blobs: blobs as ClientBlobs },
      { cwd: "/repo", sessionId: SessionId.make("s1"), turnId: TurnId.make("t1") }
    )
  );
};

const viewOf = (value: Awaited<ReturnType<typeof load>>) =>
  diffOf({ working: false, diff: { kind: "ready", value } });

test("a file another session changed too says so above its lines", async () => {
  const { files } = await load(PATCH);
  const rows = diffRows(files, [], new Set(["a.ts"]));

  expect(rows.slice(0, 2)).toMatchObject([
    { kind: "file", path: "a.ts" },
    { kind: "note", text: "Also changed by Water the plums" },
  ]);
});

test("a Turn that changed nothing itself still tells what else changed", async () => {
  const view = viewOf(await load(""));

  expect(diffSectionOf(view).counts?.files).toBe(0);
  expect(otherChangesTitle(othersOf(view))).toBe("1 other file changed during this turn");
});

test("files the Host didn't list are still counted", () => {
  expect(otherChangesTitle({ files: others.files, more: 2 })).toBe(
    "3 other files changed during this turn"
  );
});
