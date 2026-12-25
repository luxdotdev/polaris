import {
  HARNESS_CATALOGUE,
  normalizeDaybreak,
  DAYBREAK_DEFAULT_MODEL,
  DAYBREAK_UNAVAILABLE_ON_MODEL,
  isKnownHarness,
  MODEL_ACCESS_DENIED,
  type ModelGate,
  type AgentSession,
  type HarnessAvailability,
  type HarnessKind,
  type HarnessModels,
  type HostHarnesses,
  type Model,
  type PermissionMode,
} from "@polaris/protocol";
import { Clock, Context, Effect, Option, Result, Schema } from "effect";
import { resetOf } from "../../constellation/liveness/limitWindows.ts";
import { decideSeatQuota } from "../../constellation/liveness/seatQuota.ts";
import { capPermission } from "../../engine/sessionGrantPolicy.ts";
import { Availability } from "../../harness/availability/Availability.ts";
import { HarnessModelLists } from "../../harness/HarnessRpcs.ts";
import { keptModes } from "../../harness/capabilities.ts";
import type { HarnessDriver } from "../../harness/HarnessDriver.ts";
import { rejection } from "../../mcp/tools/shared.ts";
import type { SessionDefaultsFor } from "../../mcp/sessions/control.ts";
import { HarnessRegistry } from "../../services.ts";
import { hostSettings, hostSettingsPath } from "../../settings/index.ts";
import { emptyQuota, readQuota, refreshLimitsOf, UsageIndex } from "../../usage/service.ts";
import {
  modelKey,
  preferredHarness,
  SUBAGENT_HARNESSES_KEY,
  SubagentHarnesses,
} from "./preferences.ts";

interface Selection {
  readonly model: string;
  readonly daybreak?: boolean;
  readonly harness?: HarnessKind;
  readonly effort?: string;
}

const chooseDifferent = "Explicitly choose a different model and Harness.";

const missing = (harness: HarnessKind) =>
  rejection(
    "E-SUBAGENT-NOT-INSTALLED",
    `${harness} isn't installed on this Host.`,
    `Ask the user to install it on this Host, or explicitly choose a different model and Harness.`
  );

const modelOptions = (harness: HarnessKind, models: ReadonlyArray<Model>) => {
  if (models.length === 0) return `(none listed by ${harness})`;

  const shown = models
    .slice(0, 20)
    .map(({ id }) => `${id} (${harness})`)
    .join(", ");

  return shown.length > 450 || models.length > 20 ? `${shown.slice(0, 450)}, …` : shown;
};

const uniqueMatch = (asked: string, models: ReadonlyArray<Model>) => {
  const key = modelKey(asked);
  const exactId = models.find(({ id }) => modelKey(id) === key);

  if (exactId !== undefined) return exactId;

  const named = models.filter(
    ({ id, name }) =>
      modelKey(name) === key ||
      modelKey(id)
        .split(/[/_. -]/)
        .includes(key)
  );

  return named.length === 1 ? named[0] : undefined;
};

const effortVariant = ({ model, effort }: Selection) => {
  if (effort !== undefined) return undefined;
  const [, baseId, suffix] = /^(.+)-(low|medium|high|xhigh)$/.exec(modelKey(model)) ?? [];

  return baseId === undefined || suffix === undefined ? undefined : { baseId, effort: suffix };
};

type EffortVariant = ReturnType<typeof effortVariant>;

const fromVariant = (models: ReadonlyArray<Model>, variant: EffortVariant) => {
  if (variant === undefined) return undefined;

  const model = models.find(
    (model) => modelKey(model.id) === variant.baseId && model.efforts.includes(variant.effort)
  );

  return model === undefined ? undefined : { model, effort: variant.effort };
};

const findModel = (
  input: Selection,
  { harness, models, access }: HarnessModels,
  variant: EffortVariant
) => {
  const asked = input.model;
  const direct = uniqueMatch(asked, models);

  const selected =
    direct === undefined
      ? fromVariant(models, variant)
      : { model: direct, effort: input.effort ?? null };

  const model = selected?.model;
  const key = modelKey(asked);

  if (input.daybreak && model?.daybreak === "unavailable")
    return Effect.fail(
      rejection(
        "E-SUBAGENT-MODEL",
        DAYBREAK_UNAVAILABLE_ON_MODEL,
        "Turn off Daybreak or choose a supported Codex model."
      )
    );

  const denied: ModelGate | null = (() => {
    if (
      harness === "codex" &&
      input.daybreak &&
      (model?.daybreak === "enrollmentRequired" ||
        (access.daybreak === "notGranted" && model?.daybreak !== "available"))
    )
      return "daybreak";

    if (
      harness === "claude" &&
      model === undefined &&
      access.cvp !== "granted" &&
      /\bmythos\b/.test(key)
    )
      return "mythos";

    return null;
  })();

  if (denied !== null)
    return Effect.fail(
      rejection(
        "E-SUBAGENT-MODEL-ACCESS",
        `This account can't use ${asked} on ${harness}: ${MODEL_ACCESS_DENIED[denied]}.`,
        "Ask the user for access, or explicitly choose an available model."
      )
    );

  return selected === undefined
    ? Effect.fail(
        rejection(
          "E-SUBAGENT-MODEL",
          `No model matches "${asked}". Available models: ${modelOptions(harness, models)}.`,
          "Use one of the listed model ids; set harness if you mean a particular Harness."
        )
      )
    : Effect.succeed(selected);
};

const availabilityOf = Effect.fnUntraced(function* (
  driver: HarnessDriver,
  availability: Availability["Service"] | undefined
) {
  if (availability === undefined) {
    if (!(yield* driver.probe).available) return yield* missing(driver.kind);

    return null;
  }

  const ownRow = (report: HostHarnesses) =>
    report.harnesses.find(({ harness }) => harness === driver.kind);

  const first = ownRow(yield* availability.get("when-stale"));
  const row = first?.status === "unknown" ? ownRow(yield* availability.get(true)) : first;

  if (row?.status === "not-installed") return yield* missing(driver.kind);

  if (row?.status === "unsupported")
    return yield* rejection(
      "E-SUBAGENT-AVAILABILITY",
      `${driver.kind} isn't supported on this Host.`,
      "Choose a different model and Harness."
    );

  if (row?.status === "needs-sign-in")
    return yield* rejection(
      "E-SUBAGENT-SIGNED-OUT",
      `${driver.kind} is signed out on this Host.`,
      "Ask the user to sign in on this Host, or explicitly choose a different model and Harness."
    );

  if (row === undefined || row.status === "outdated")
    return yield* rejection(
      "E-SUBAGENT-AVAILABILITY",
      `${driver.kind} isn't ready on this Host${row?.status === "outdated" ? " (outdated)" : " (availability unknown)"}.`,
      `Ask the user to check ${driver.kind} in Settings, or explicitly choose a different model and Harness.`
    );

  return row;
});

const highestSupported = (
  driver: HarnessDriver,
  ceiling: PermissionMode,
  availableModes?: ReadonlyArray<PermissionMode>
) =>
  keptModes(driver.capabilities).findLast(
    (mode) => capPermission(mode, ceiling) === mode && (availableModes?.includes(mode) ?? true)
  );

const checkFollowUp = (registry: HarnessRegistry["Service"] | undefined) =>
  Effect.fnUntraced(function* (child: AgentSession, parentMode: PermissionMode, name: string) {
    if (registry === undefined) return;
    const found = yield* registry.get(child.harness).pipe(Effect.option);

    if (Option.isNone(found)) return;
    const driver = found.value;

    if (driver.capabilities.refusedModes?.[child.permissionMode] === undefined) return;
    const supported = highestSupported(driver, parentMode);

    return yield* rejection(
      "E-SUBAGENT-PERMISSION",
      `${child.harness} can't run ${name} in ${child.permissionMode} mode.`,
      supported === undefined
        ? "No mode within the cap is supported. Start a new Subagent on a Harness that can run within this session's permissions."
        : `Ask the user to set ${name}'s permission mode to ${supported}, then retry subagent send.`
    );
  });

const validateSelection = Effect.fnUntraced(function* (
  { model, effort }: { readonly model: Model; readonly effort: string | null },
  driver: HarnessDriver,
  defaults: SessionDefaultsFor,
  cap: PermissionMode,
  row: HarnessAvailability | null,
  usage: UsageIndex["Service"] | undefined
) {
  const harness = driver.kind;

  if (effort !== null && !model.efforts.includes(effort))
    return yield* rejection(
      "E-SUBAGENT-EFFORT",
      `${model.id} on ${harness} doesn't support "${effort}". Available efforts: ${model.efforts.join(", ") || "none"}.`,
      "Use one of the listed efforts or leave effort out."
    );

  const permissionMode = highestSupported(
    driver,
    capPermission(defaults(harness).permissionMode, cap),
    row?.permissionModes
  );

  if (permissionMode === undefined)
    return yield* rejection(
      "E-SUBAGENT-PERMISSION",
      `${harness} can't run ${model.id} at or below this session's permission mode.`,
      "Explicitly choose a Harness that can run within this session's permissions."
    );

  const quota = usage === undefined ? emptyQuota : yield* readQuota(usage);
  yield* refreshLimitsOf(usage, harness);
  const now = yield* Clock.currentTimeMillis;

  const { windows } = decideSeatQuota(
    { harness, model: model.id },
    undefined,
    quota,
    now,
    row?.connectedProviders
  );

  if (windows.length > 0) {
    const reset = resetOf(windows);

    return yield* rejection(
      "E-SUBAGENT-QUOTA",
      `${harness} has reached its usage limit for ${model.id}${reset === null ? "" : ` until ${reset}`}.`,
      "Wait for the limit to reset, or explicitly choose a different model and Harness."
    );
  }

  return { harness, model, effort, permissionMode };
});

export class SubagentSettingsPath extends Context.Reference<() => string>(
  "polaris/daemon/SubagentSettingsPath",
  { defaultValue: () => hostSettingsPath }
) {}

const preferenceAt = (path: string) =>
  Schema.decodeUnknownSync(SubagentHarnesses)(hostSettings(path).get(SUBAGENT_HARNESSES_KEY).value);

const requestedPick = (input: Selection) => {
  const variant = effortVariant(input);
  const base = variant?.baseId ?? input.model;
  const nickname = modelKey(base) === "daybreak";

  const pick = normalizeDaybreak({
    model: nickname ? DAYBREAK_DEFAULT_MODEL : base,
    daybreak: nickname || input.daybreak,
  });

  if (Result.isFailure(pick))
    return Effect.fail(
      rejection("E-SUBAGENT-MODEL", pick.failure.message, "Choose a supported Codex model.")
    );

  if (!pick.success.daybreak) return Effect.succeed(input);

  if (input.harness !== undefined && input.harness !== "codex")
    return Effect.fail(
      rejection(
        "E-SUBAGENT-HARNESS",
        "Only Codex supports Daybreak.",
        "Set harness to codex or turn off Daybreak."
      )
    );

  const chosen = { ...input, harness: "codex", model: pick.success.model ?? base, daybreak: true };

  return Effect.succeed(variant === undefined ? chosen : { ...chosen, effort: variant.effort });
};

export const subagentRouting = Effect.fnUntraced(function* (defaults: SessionDefaultsFor) {
  const settingsPath = yield* SubagentSettingsPath;
  const available = Option.getOrUndefined(yield* Effect.serviceOption(Availability));
  const usage = Option.getOrUndefined(yield* Effect.serviceOption(UsageIndex));
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(HarnessRegistry));

  const list = Option.getOrUndefined(yield* Effect.serviceOption(HarnessModelLists));

  const select = Effect.fnUntraced(function* (request: Selection, cap: PermissionMode) {
    const input = yield* requestedPick(request);
    const variant = effortVariant(input);

    const harness =
      input.harness ?? preferredHarness(input.model, preferenceAt(settingsPath()), variant?.baseId);

    const names = HARNESS_CATALOGUE.map(({ kind }) => kind).join(", ");

    if (harness === undefined)
      return yield* rejection(
        "E-SUBAGENT-NO-PREFERENCE",
        `The Host has no Harness preference for ${input.model}. Harness ids: ${names}.`,
        "Set harness to the id of the Harness that offers this model."
      );

    if (!isKnownHarness(harness))
      return yield* rejection(
        "E-SUBAGENT-HARNESS",
        `No Harness matches "${harness}". Available Harnesses: ${names}.`,
        "Use a listed Harness id or omit harness to use the Host's preference."
      );

    if (registry === undefined || list === undefined) return yield* missing(harness);
    const driver = yield* registry.get(harness).pipe(Effect.mapError(() => missing(harness)));
    const row = yield* availabilityOf(driver, available);

    const listing = yield* list({ harness, refresh: false }).pipe(
      Effect.mapError(() =>
        rejection(
          "E-SUBAGENT-AVAILABILITY",
          `${harness} couldn't list its models.`,
          `Ask the user to check ${harness} in Settings. ${chooseDifferent}`
        )
      )
    );

    const picked = yield* findModel(input, listing, variant);

    const selected = yield* validateSelection(picked, driver, defaults, cap, row, usage);

    return { ...selected, daybreak: input.daybreak === true };
  });

  return { select, checkFollowUp: checkFollowUp(registry) };
});

export type SubagentRouting = Effect.Success<ReturnType<typeof subagentRouting>>;
