import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { MODEL_ACCESS_DENIED, modelAccessDenied, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Exit, Option, Scope } from "effect";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { FakeClaude } from "./fakeClaude.ts";
import { listClaudeModelAccess, toModel } from "./models.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const claudePath = () => "/opt/bin/claude";

const MYTHOS = "claude-mythos-5-2";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

const ORG = "org-signed-in";

const ACCOUNT = "acct-signed-in";

interface Identity {
  readonly oauthAccount?:
    | { readonly accountUuid?: string; readonly organizationUuid?: string }
    | undefined;
  readonly knownAccounts?: ReadonlyArray<string>;
}

/** The account this file has known alone, signed in to `ORG`. */
const SIGNED_IN: Identity = {
  oauthAccount: { accountUuid: ACCOUNT, organizationUuid: ORG },
  knownAccounts: [ACCOUNT],
};

/** A `.claude.json` with `identity` and each cache slot's org (or none) and Mythos flag. */
const writeConfig = (
  identity: Identity,
  slots: ReadonlyArray<readonly [string | null, boolean]>
) => {
  const dir = newTempDir("pcm-");
  dirs.push(dir);

  const clientDataCacheSlots = Object.fromEntries(
    slots.map(([slotOrg, mythos], i) => [
      `bi1-${i}`,
      { org: slotOrg ?? undefined, data: { cedar_lagoon: { "claude-mythos": mythos } } },
    ])
  );

  const knownAccounts = Object.fromEntries(
    (identity.knownAccounts ?? []).map((id) => [id, { organizations: [] }])
  );

  writeFileSync(
    join(dir, ".claude.json"),
    JSON.stringify({ oauthAccount: identity.oauthAccount, knownAccounts, clientDataCacheSlots })
  );

  return dir;
};

/** A `CLAUDE_CONFIG_DIR` signed in to `ORG`, its slot carrying Mythos or not (null: no file). */
const configDir = (mythos: boolean | null) => {
  if (mythos !== null) return writeConfig(SIGNED_IN, [[ORG, mythos]]);
  const dir = newTempDir("pcm-");
  dirs.push(dir);

  return dir;
};

const OPUS: ModelInfo = {
  value: "opus",
  resolvedModel: "claude-opus-5-5",
  displayName: "Opus 5.5",
  description: "",
};

const HAIKU: ModelInfo = {
  value: "haiku",
  resolvedModel: "claude-haiku-5-5",
  displayName: "Haiku 5.5",
  description: "",
};

const MYTHOS_ROW: ModelInfo = { value: MYTHOS, displayName: "Mythos 5.2", description: "" };

/** Opens a session on `model` against `fake`; the exit, and the scope to close. */
const open = async (fake: FakeClaude, model: string, claudeConfigDir: string) => {
  const scope = Effect.runSync(Scope.make());

  const exit = await Effect.runPromiseExit(
    makeClaudeDriver({ query: fake.query, claudePath })
      .open({
        environment: { CLAUDE_CONFIG_DIR: claudeConfigDir },
        sessionId: SessionId.make("s1"),
        cwd: "/work",
        permissionMode: "supervised",
        model,
        effort: null,
        resumeCursor: null,
      })
      .pipe(Scope.provide(scope))
  );

  return { exit, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
};

const deniedMythos = {
  message: MODEL_ACCESS_DENIED.mythos,
  denied: modelAccessDenied("claude", MYTHOS, "mythos"),
};

const failure = (exit: Exit.Exit<unknown, unknown>) =>
  Option.getOrUndefined(Exit.findErrorOption(exit));

describe("Claude's Mythos access", () => {
  test.each([
    ["a listed Mythos grants CVP", [OPUS, HAIKU, MYTHOS_ROW], "granted"],
    ["no Mythos leaves CVP unknown", [OPUS, HAIKU], "unknown"],
  ] as const)("%s", async (_name, infos, cvp) => {
    const fake = new FakeClaude();
    fake.modelInfos = [...infos];

    const { access } = await Effect.runPromise(
      listClaudeModelAccess({ query: fake.query, claudePath })
    );

    expect(access).toEqual({ daybreak: "unknown", cvp });
  });

  test("the list flags security Models by their resolved id and gates Mythos", async () => {
    const fake = new FakeClaude();
    fake.modelInfos = [OPUS, HAIKU, MYTHOS_ROW];

    const { models } = await Effect.runPromise(
      listClaudeModelAccess({ query: fake.query, claudePath })
    );

    expect(models.map((m) => [m.id, m.security, m.gate])).toEqual([
      ["opus", true, null],
      ["haiku", false, null],
      [MYTHOS, true, "mythos"],
    ]);
  });

  test.each(["claude-opus-5-6", "claude-sonnet-5-6"])("%s is a security Model", (resolvedModel) => {
    expect(toModel({ ...OPUS, resolvedModel }).security).toBe(true);
  });

  test.each([
    ["listed opens", [MYTHOS_ROW], false, null, true],
    ["not listed is refused, even with a cached flag", [OPUS], false, true, false],
    ["unlistable but cached opens", [], true, true, true],
    ["unlistable and not cached is refused", [], true, false, false],
  ] as const)(
    "a Mythos session with Mythos %s",
    async (_name, infos, unlistable, cached, opens) => {
      const fake = new FakeClaude();
      fake.modelInfos = [...infos];

      if (unlistable) fake.refuses.add("supportedModels");
      const { exit, close } = await open(fake, MYTHOS, configDir(cached));

      if (opens) expect(Exit.isSuccess(exit)).toBe(true);
      else expect(failure(exit)).toMatchObject(deniedMythos);
      expect(fake.inputs).toEqual([]);
      await close();
    }
  );

  test.each([
    ["another organization's flag", SIGNED_IN, [["org-other", true]]],
    ["no signed-in account, even a slot without an org", {}, [[null, true]]],
    [
      "a sign-in with no account id, only the organization's",
      { oauthAccount: { organizationUuid: ORG } },
      [[ORG, true]],
    ],
    [
      "a sign-in with an empty account id",
      { oauthAccount: { accountUuid: "", organizationUuid: ORG }, knownAccounts: [""] },
      [[ORG, true]],
    ],
    [
      "a file another account has also used",
      { ...SIGNED_IN, knownAccounts: [ACCOUNT, "acct-other"] },
      [[ORG, true]],
    ],
    [
      "a file that doesn't list the signed-in account",
      { oauthAccount: SIGNED_IN.oauthAccount },
      [[ORG, true]],
    ],
  ] as const)("the cache never grants Mythos from %s", async (_name, identity, slots) => {
    const fake = new FakeClaude();
    fake.refuses.add("supportedModels");
    const { exit, close } = await open(fake, MYTHOS, writeConfig(identity, slots));

    expect(failure(exit)).toMatchObject(deniedMythos);
    await close();
  });

  test("a Turn switching to Mythos without access is refused; the Model isn't swapped", async () => {
    const fake = new FakeClaude();
    fake.modelInfos = [OPUS];
    const { exit, close } = await open(fake, "opus", configDir(false));

    if (!Exit.isSuccess(exit)) throw new Error("the session should open on Opus");

    const turn = await Effect.runPromiseExit(
      exit.value.sendTurn({
        turnId: TurnId.make("t1"),
        prompt: "hi",
        attachments: [],
        model: MYTHOS,
        effort: null,
      })
    );

    expect(failure(turn)).toMatchObject(deniedMythos);
    expect(fake.models).toEqual([]);
    await close();
  });
});
