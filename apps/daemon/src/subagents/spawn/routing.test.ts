import { expect, test } from "bun:test";
import {
  HarnessModels,
  Model,
  ModelAccess,
  DAYBREAK_UNAVAILABLE_ON_MODEL,
} from "@polaris/protocol";
import { Effect, Result } from "effect";
import { makeFakeDriver } from "../../engine/testing.ts";
import { HarnessModelLists } from "../../harness/HarnessRpcs.ts";
import { safeSessionDefaults } from "../../mcp/sessions/control.ts";
import { HarnessRegistry } from "../../services.ts";
import { SubagentSettingsPath, subagentRouting } from "./routing.ts";

const select = (
  input: { model: string; harness?: string; daybreak?: boolean },
  availability: Model["daybreak"] = "available",
  access: ModelAccess["daybreak"] = "granted"
) => {
  const { driver } = makeFakeDriver("codex");

  const listing = new HarnessModels({
    harness: "codex",
    switchesModel: true,
    backgroundsCommands: false,
    fetchedAt: new Date().toISOString(),
    access: new ModelAccess({ daybreak: access, cvp: "unknown" }),
    models: [
      new Model({
        id: "gpt-6-sol",
        name: "Sol",
        description: null,
        isDefault: true,
        efforts: ["high"],
        defaultEffort: null,
        daybreak: availability,
      }),
    ],
  });

  return Effect.runPromise(
    Effect.gen(function* () {
      const routing = yield* subagentRouting(safeSessionDefaults);

      return yield* Effect.result(routing.select(input, "supervised"));
    }).pipe(
      Effect.provideService(SubagentSettingsPath, () => {
        throw new Error("Daybreak needs no Host preference");
      }),
      Effect.provideService(HarnessRegistry, {
        get: (kind) => (kind === "codex" ? Effect.succeed(driver) : Effect.die(kind)),
        all: Effect.succeed([driver]),
      }),
      Effect.provideService(HarnessModelLists, () => Effect.succeed(listing))
    )
  );
};

test.each(["daybreak", "gpt-daybreak-blue-latest", "daybreak-blue-high"])(
  "%s routes to Sol on Codex despite the GPT preference",
  async (model) => {
    const result = await select({ model });
    expect(Result.getOrThrow(result)).toMatchObject({
      harness: "codex",
      model: { id: "gpt-6-sol" },
      daybreak: true,
      effort: model.endsWith("-high") ? "high" : null,
    });
  }
);

test("Daybreak checks the chosen row, not just the account, without gating ordinary Sol", async () => {
  const pick = { model: "gpt-6-sol", daybreak: true };
  const unavailable = await select(pick, "unavailable");
  expect(Result.isFailure(unavailable) && unavailable.failure.findings[0]?.message).toBe(
    DAYBREAK_UNAVAILABLE_ON_MODEL
  );

  const denied = await select(pick, null, "notGranted");
  expect(Result.isFailure(denied) && denied.failure.findings[0]?.code).toBe(
    "E-SUBAGENT-MODEL-ACCESS"
  );

  const ordinary = await select(
    { model: pick.model, harness: "codex" },
    "enrollmentRequired",
    "notGranted"
  );

  expect(Result.getOrThrow(ordinary).daybreak).toBe(false);
  expect(Result.isFailure(await select({ ...pick, harness: "fx" }))).toBe(true);
  expect(Result.isFailure(await select({ model: "daybreak-red" }))).toBe(true);
});
