import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import type { ReadConfinement } from "../confinement.ts";
import { confinementRefusal, PROFILE_MIN_VERSION, reviewerConfig } from "./confinement.ts";
import { ThreadResponse } from "./protocol.ts";

const confinement: ReadConfinement = {
  root: "/srv/checkout",
  shellRoots: ["/usr/bin", "/usr/lib"],
  hidden: ["/srv/checkout/.git"],
  unwritable: [],
  shellEnv: {},
};

const filesystem = (executable: string | null) =>
  reviewerConfig(confinement, { config: {} }, executable, "profile").permissions["profile"]!
    .filesystem;

// ENG-758: Codex's bubblewrap runs its own binary first; under home it was invisible and every command failed.
describe("the Reviewer's profile on Linux", () => {
  test("reads Codex's own binary, and only that file of home", () => {
    const binary = "/home/lucas/.codex/packages/standalone/releases/0.164.0/bin/codex";
    const paths = filesystem(binary);

    expect(paths).toHaveProperty([binary], "read");
    expect(Object.keys(paths).filter((path) => path.startsWith("/home"))).toEqual([binary]);
  });

  test("never reads a binary inside a hidden path", () => {
    expect(filesystem("/srv/checkout/.git/codex")).not.toHaveProperty(["/srv/checkout/.git/codex"]);
  });
});

/** `thread/start`'s answer as the oldest Codex a read-only thread may run on sent it. */
const recorded = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      msg: Schema.Struct({
        result: Schema.Struct({
          ...ThreadResponse.fields,
          thread: Schema.Struct({ id: Schema.String, cliVersion: Schema.String }),
        }),
      }),
    })
  )
)(
  readFileSync(join(import.meta.dir, "fixtures/slash-turns.jsonl"), "utf8")
    .split("\n")
    .find((line) => line.includes('"cliVersion"'))
).msg.result;

test("the oldest Codex a read-only thread may run on reports all the strict check needs (V-501)", () => {
  const config = reviewerConfig(confinement, { config: {} }, null, "profile");
  const asked = { role: "reviewer", config } as const;
  const active = { id: "profile", extends: null };

  expect(recorded.thread.cliVersion).toBe(PROFILE_MIN_VERSION);
  expect(confinementRefusal(asked, { ...recorded, activePermissionProfile: active })).toBeNull();
  // As recorded, the thread ran under a legacy sandbox mode: a null profile, not a missing one.
  expect(recorded.activePermissionProfile).toBeNull();
  expect(confinementRefusal(asked, recorded)).toContain("under another permission profile");
});
