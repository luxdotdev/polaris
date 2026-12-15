import {
  HarnessSelection,
  normalizeDaybreak,
  TaskSweep,
  type TaskDefinition,
} from "@polaris/protocol";
import { Predicate, Result } from "effect";
import { finding, type GraphDecision } from "./decision.ts";

type PickFields = {
  readonly model?: string | null;
  readonly harness?: string;
  readonly daybreak?: boolean;
};

export const daybreakFinding = (choice: PickFields) => {
  const result = normalizeDaybreak({ model: choice.model ?? null, daybreak: choice.daybreak });

  if (Result.isFailure(result))
    return finding(
      "E-DAYBREAK",
      result.failure.message,
      "Choose a Model that takes Daybreak Blue."
    );

  if (result.success.daybreak && choice.harness !== undefined && choice.harness !== "codex")
    return finding(
      "E-DAYBREAK",
      `Daybreak isn't available on ${choice.harness}.`,
      "Choose codex or turn off Daybreak."
    );

  return null;
};

/** Also used at dispatch for plans written before ADR 0147. Red stays intact for refusal. */
export const normalizedPick = <T extends PickFields>(choice: T) => {
  const result = normalizeDaybreak({ model: choice.model ?? null, daybreak: choice.daybreak });

  if (
    Result.isFailure(result) ||
    result.success.model === null ||
    result.success.model === choice.model
  )
    return choice;

  return { ...choice, model: result.success.model, daybreak: true };
};

/** A Daybreak request cannot inherit an unrelated Host or Lead default. */
export const requestedHarness = (choice: HarnessSelection | null | undefined) => {
  if (choice == null || choice.harness !== undefined) return choice?.harness;

  return normalizedPick(choice).daybreak ? "codex" : undefined;
};

export const sameSelection = (a: PickFields, b: PickFields) => {
  const first = normalizedPick(a);
  const second = normalizedPick(b);

  return (
    first.harness === second.harness &&
    first.model === second.model &&
    Boolean(first.daybreak) === Boolean(second.daybreak)
  );
};

export const plannedSelection = (d: GraphDecision, choice: HarnessSelection | null) => {
  if (choice === null) return null;
  const problem = daybreakFinding(choice);

  if (problem !== null) d.reject(problem.code, problem.message, problem.fix);

  return new HarnessSelection(normalizedPick(choice));
};

export const plannedSweep = (sweep: TaskDefinition["sweep"]) =>
  Predicate.isTagged(sweep, "Paired")
    ? TaskSweep.cases.Paired.make({ scope: sweep.scope, pairs: sweep.pairs.map(normalizedPick) })
    : sweep;

export const pairLabel = (pair: PickFields) =>
  `${pair.harness} ${pair.model ?? "on its default Model"}${pair.daybreak ? " · Daybreak" : ""}`;
