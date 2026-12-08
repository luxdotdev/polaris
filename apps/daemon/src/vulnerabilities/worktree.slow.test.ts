import { expect, test } from "bun:test";
import { join } from "node:path";
import { DomainEvent, Worktree, Workspace, VulnerabilityFeedItem } from "@polaris/protocol";
import { Effect, Option, Stream } from "effect";
import { WS, LEAD } from "../engine/constellation.testing.ts";
import { worktreeIdFor } from "../engine/decider.ts";
import { gitText } from "../git/git.ts";
import { commitAll, makeRepo, removeTempDir, tempDir, write } from "../git/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { draft, v } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import { Vulnerabilities } from "./service.ts";
import { as, AT, FINDER, fixtureSession, layerAt, start } from "./service.testing.ts";

const record = (
  sessionId: typeof FINDER,
  title: string,
  path: string,
  known: number | null = null
) => {
  const recorded = draft(title, "high", path);

  return as(
    sessionId,
    VulnerabilityCommand.Record({
      draft: recorded,
      fingerprints: fingerprintsOf(recorded, null),
      known: known === null ? null : v(known),
    })
  );
};

test("new Worktree history is isolated; unchanged code is labelled through updates and restart", async () => {
  const root = await makeRepo();
  const outside = tempDir("polaris-vulnerability-worktree-");
  const cwd = join(outside, "feature");
  const worktreeId = worktreeIdFor(cwd);
  const db = join(outside, "state.sqlite");
  const layer = layerAt(db);

  try {
    const sample = Array.from({ length: 20 }, (_, i) => `export const line${i} = ${i};`).join("\n");

    write(root, "same.ts", sample);
    write(root, "changed.ts", sample);
    write(root, "moved.ts", sample);
    const head = await commitAll(root, "Baseline");

    await gitText(root, ["worktree", "add", "-b", "feature", cwd]);
    write(cwd, "changed.ts", sample.replace("line9 = 9", "line9 = 900"));
    await commitAll(cwd, "Change the relevant line");
    write(cwd, "moved.ts", `// Unrelated edit\n${sample}`);
    write(cwd, "new.ts", sample);

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const vulnerabilities = yield* Vulnerabilities;

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.WorkspaceRegistered.make({
                workspace: new Workspace({
                  id: WS,
                  path: root,
                  name: "Repo",
                  isGitRepo: true,
                  worktreeRoot: outside,
                  hidden: false,
                  registeredAt: AT,
                }),
              }),
              DomainEvent.cases.WorktreeDetected.make({
                worktree: new Worktree({
                  id: worktreeId,
                  workspaceId: WS,
                  path: cwd,
                  branch: "feature",
                  head,
                  createdBySessionId: null,
                  isMain: false,
                }),
              }),
              DomainEvent.cases.SessionCreated.make({
                session: fixtureSession(LEAD, WS, "codex", null, { cwd: root, worktreeId: null }),
              }),
              DomainEvent.cases.SessionCreated.make({
                session: fixtureSession(FINDER, WS, "claude", null, { cwd, worktreeId }),
              }),
            ]),
        });
        yield* start(LEAD);
        yield* record(LEAD, "Legacy code", "same.ts");
        expect((yield* vulnerabilities.book(WS, worktreeId)).vulnerabilities.size).toBe(0);

        yield* start(FINDER);
        const unknown = yield* record(FINDER, "Legacy code", "same.ts", 1).pipe(Effect.flip);

        expect(unknown).toMatchObject({ code: "E-UNKNOWN" });
        yield* record(FINDER, "Legacy code", "same.ts");
        yield* record(FINDER, "Changed code", "changed.ts");
        yield* record(FINDER, "Untracked code", "new.ts");
        yield* record(FINDER, "Unchanged hunk", "moved.ts");
        yield* record(FINDER, "Legacy code", "same.ts", 2);
        expect([...(yield* vulnerabilities.book(WS)).vulnerabilities.keys()].map(String)).toEqual([
          "V-1",
        ]);
      }).pipe(Effect.provide(layer))
    );

    const item = await Effect.runPromise(
      Effect.flatMap(Vulnerabilities, ({ watch }) =>
        watch(WS, worktreeId).pipe(Stream.runHead)
      ).pipe(Effect.provide(layer))
    );

    if (Option.isNone(item) || !VulnerabilityFeedItem.guards.Snapshot(item.value))
      throw new Error("Expected the Worktree's snapshot");

    expect(
      item.value.list.vulnerabilities.map(({ id, preExisting }) => [String(id), preExisting])
    ).toEqual([
      ["V-2", true],
      ["V-3", undefined],
      ["V-4", undefined],
      ["V-5", true],
    ]);
    expect(item.value.list.sweeps.map(({ id }) => String(id))).toEqual(["S-2"]);
  } finally {
    removeTempDir(outside);
    removeTempDir(root);
  }
});
