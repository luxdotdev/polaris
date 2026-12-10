/** A Polaris Subagent's model and Harness ("Gemini 4 Neon · Antigravity CLI"), on its card and tab. */
import type { HarnessKind, Subagent } from "@polaris/protocol";
import { cn } from "@polaris/ui";
import { modelLabel, useHarnessModels } from "../../harness/index.ts";
import { polarisSource } from "../model/polarisSubagent.ts";
import { harnessName } from "../model/polarisTools/words.ts";
import { useSessionTarget } from "./polarisTool/target.ts";

/** "Gemini 4 Neon · Antigravity CLI", the model as its Harness names it once listed; else its id. */
export const bylineText = (
  harness: HarnessKind,
  model: string | null,
  named: (model: string) => string = (m) => m
): string => (model === null ? harnessName(harness) : `${named(model)} · ${harnessName(harness)}`);

export const SubagentByline = ({
  subagent,
  className,
}: {
  readonly subagent: Subagent;
  readonly className?: string;
}) => {
  const source = polarisSource(subagent);
  const target = useSessionTarget();
  const harness = source?.harness ?? "claude";
  const listing = useHarnessModels(target?.hostKey ?? "", harness, "cached");

  if (source === null) return null;

  const text = bylineText(source.harness, subagent.model, (m) =>
    modelLabel(listing.models, m, null)
  );

  return (
    <span
      className={cn("text-caption text-text-subtle shrink-0 truncate", className)}
      data-testid="subagent-byline"
    >
      {text}
    </span>
  );
};
