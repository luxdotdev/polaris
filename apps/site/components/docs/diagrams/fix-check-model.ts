/**
 * The fix-verification figure's rule: `checkFix` and `compareModels` from
 * `@polaris/protocol` for one fix and one later sweep, kept small enough for the client bundle.
 * `fix-check-model.test.ts` holds it to the protocol's answers.
 */

export type FigureHarness = "claude" | "codex";

/** When the sweep ran, or that it was a scanner's report. */
export type SweepTiming = "after" | "before" | "imported";

export type FixVerdict =
  | "verified"
  | "imported"
  | "not-later"
  | "same-harness-and-model"
  | "unknown-model";

/** Each Harness's Models in the figure: versioned ids, an alias and the Harness's default. */
export const FIGURE_MODELS: Readonly<Record<FigureHarness, readonly string[]>> = {
  claude: ["claude-opus-5-5", "claude-sonnet-5-5", "opus", "default"],
  codex: ["gpt-6.1", "gpt-5.5", "default"],
};

const UNNAMED = new Set(["", "default", "auto"]);

const canonical = (model: string | null): string | null => {
  const name = (model ?? "")
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "");

  return UNNAMED.has(name) ? null : name;
};

const words = (name: string) => name.split(/[^a-z0-9]+/).filter((word) => word !== "");

const says = (a: string, b: string) => {
  const held = new Set(words(b));

  return words(a).every((word) => held.has(word));
};

/** How two Models on one Harness compare, failing closed, as `compareModels` does. */
export const compareFigureModels = (
  a: string | null,
  b: string | null
): "distinct" | "same" | "unknown" => {
  const [one, other] = [canonical(a), canonical(b)];

  if (one === null || other === null) return "unknown";

  if (says(one, other) || says(other, one)) return "same";

  return !/\d/.test(one) || !/\d/.test(other) ? "unknown" : "distinct";
};

export interface Runner {
  readonly harness: FigureHarness;
  readonly model: string;
}

/** Whether a sweep that no longer finds the flaw makes it Fixed, as `checkFix` decides. */
export const figureVerdict = (fix: Runner, sweep: Runner, timing: SweepTiming): FixVerdict => {
  if (timing === "imported") return "imported";

  if (timing === "before") return "not-later";

  if (fix.harness !== sweep.harness) return "verified";
  const models = compareFigureModels(fix.model, sweep.model);

  if (models === "same") return "same-harness-and-model";

  return models === "unknown" ? "unknown-model" : "verified";
};
