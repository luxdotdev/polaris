"use client";

import { cn, Kicker, SegmentedControl } from "@polaris/ui";
import { useState } from "react";
import {
  FIGURE_MODELS,
  type FigureHarness,
  type FixVerdict,
  figureVerdict,
  type Runner,
  type SweepTiming,
} from "./fix-check-model";
import { InstrumentFigure, WellBody } from "./instrument";

const HARNESS_OPTIONS = [
  { value: "claude", label: "Claude Code" },
  { value: "codex", label: "Codex" },
] as const;

const TIMING_OPTIONS = [
  { value: "after", label: "After the fix" },
  { value: "before", label: "Before it" },
  { value: "imported", label: "Imported" },
] as const;

const HUE: Readonly<Record<FigureHarness, string>> = {
  claude: "var(--color-harness-claude-code)",
  codex: "var(--color-harness-codex)",
};

/** "claude · claude-opus-5-5", as the Vulnerabilities view names a runner. */
const runnerLabel = (runner: Runner) =>
  `${runner.harness} · ${runner.model === "default" ? "default model" : runner.model}`;

const MODEL_NOTES = new Map([
  ["opus", "an alias"],
  ["default", "the harness picks"],
]);

const CHIP =
  "flex items-center gap-1.5 rounded-[8px] border px-2 py-1 font-mono text-[12px] leading-4 transition-[border-color,background-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-starlight disabled:opacity-(--opacity-dimmed)";

function Side({
  title,
  runner,
  disabled,
  onChange,
}: {
  readonly title: string;
  readonly runner: Runner;
  readonly disabled?: boolean;
  readonly onChange: (runner: Runner) => void;
}) {
  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-2">
      <legend className="contents">
        <Kicker>{title}</Kicker>
      </legend>
      <SegmentedControl<FigureHarness>
        aria-label={`${title}: harness`}
        variant="fill"
        value={disabled === true ? null : runner.harness}
        onValueChange={(harness) =>
          onChange({ harness, model: FIGURE_MODELS[harness][0] ?? "default" })
        }
        options={HARNESS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
      />
      <div role="group" aria-label={`${title}: model`} className="flex flex-wrap gap-1.5">
        {FIGURE_MODELS[runner.harness].map((model) => {
          const on = disabled !== true && model === runner.model;

          return (
            <button
              key={model}
              type="button"
              aria-pressed={on}
              onClick={() => onChange({ harness: runner.harness, model })}
              className={cn(
                CHIP,
                on
                  ? "border-starlight bg-raised-control text-text-strong"
                  : "border-hairline bg-raised-control text-text-default hover:bg-fill-hover"
              )}
            >
              {model}
              {MODEL_NOTES.has(model) ? (
                <span className="text-text-subtle font-sans">{MODEL_NOTES.get(model)}</span>
              ) : null}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

const counts = (verdict: FixVerdict) => verdict === "verified";

/** Why the re-check counts or doesn't, in the words of the view's history. */
const why = (verdict: FixVerdict, fix: Runner, sweep: Runner): string => {
  const fixed = runnerLabel(fix);

  switch (verdict) {
    case "verified":
      return fix.harness === sweep.harness
        ? `S6 ran on ${runnerLabel(sweep)}, a different model from the fix's ${fixed}, so its re-check counts.`
        : `S6 ran on ${runnerLabel(sweep)}, a different harness from the fix's ${fixed}, so its re-check counts.`;
    case "same-harness-and-model":
      return `S6 ran on ${runnerLabel(sweep)}, the same model as the fix. An agent checking its own fix isn't an independent check.`;
    case "unknown-model":
      return `S6 ran on ${runnerLabel(sweep)}; its model can't be told apart from the fix's ${fixed}. An alias or a default may name the same model, so Polaris fails closed.`;
    case "not-later":
      return "S6 started before the fix was recorded, so it looked at the code before the fix.";
    case "imported":
      return "S6 is a scanner's report. An imported sweep never confirms a fix: a pattern matcher stops flagging code that was only reshaped.";
  }
};

/** Pick the fix's runner and the later sweep's, and see whether the re-check makes V-7 Fixed. */
export function FixCheck() {
  const [fix, setFix] = useState<Runner>({ harness: "claude", model: "claude-opus-5-5" });
  const [sweep, setSweep] = useState<Runner>({ harness: "codex", model: "gpt-6.1" });
  const [timing, setTiming] = useState<SweepTiming>("after");
  const verdict = figureVerdict(fix, sweep, timing);
  const ok = counts(verdict);

  return (
    <InstrumentFigure
      label="Fix verification: whether a later sweep that no longer finds a flaw makes it Fixed"
      header={{ title: "Does the re-check count?", state: ok ? "fixed" : "stays open" }}
      wells={[
        <WellBody key="pick" className="@container gap-4">
          <div className="grid gap-4 @min-[34rem]:grid-cols-2">
            <Side title="The fix" runner={fix} onChange={setFix} />
            <Side
              title="The later sweep"
              runner={sweep}
              disabled={timing === "imported"}
              onChange={setSweep}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Kicker>When the sweep started</Kicker>
            <SegmentedControl<SweepTiming>
              aria-label="When the sweep started"
              variant="fill"
              value={timing}
              onValueChange={setTiming}
              options={TIMING_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            />
          </div>
        </WellBody>,
        <WellBody key="verdict">
          <div aria-live="polite" className="flex flex-col gap-1.5">
            <p className="text-label text-text-strong flex items-center gap-2">
              <span
                aria-hidden="true"
                className={cn(
                  "size-[7px] shrink-0 rounded-full",
                  ok ? "bg-text-strong" : "border-text-subtle border"
                )}
              />
              {ok ? "S6 no longer finds it · Fixed" : "S6 no longer finds it · doesn't count"}
            </p>
            <p className="text-body text-text-default">{why(verdict, fix, sweep)}</p>
            <p className="text-caption text-text-subtle flex flex-col gap-1">
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-[2px]"
                  style={{ background: HUE[fix.harness] }}
                />
                fix on {runnerLabel(fix)}
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2 rounded-[2px]"
                  style={{
                    background:
                      timing === "imported" ? "var(--color-text-faint)" : HUE[sweep.harness],
                  }}
                />
                {timing === "imported" ? "a scanner, no harness" : `sweep on ${runnerLabel(sweep)}`}
              </span>
            </p>
          </div>
        </WellBody>,
      ]}
      footer={{ status: `V-7 · ${ok ? "fixed" : "open"} · decided at sweep_finish` }}
    />
  );
}
