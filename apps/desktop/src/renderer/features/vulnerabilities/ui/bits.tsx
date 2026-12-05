/** Small pieces every part of the view shares: the section kicker, a runner, and a row's age. */
import { harnessHueSlug } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { age } from "../../../shell/copy.ts";
import { runnerLabel } from "../model/copy.ts";

/** A section's mono kicker, as Traces' span panel ("EVIDENCE · A REPRODUCTION"). */
export const KICKER =
  "text-text-subtle font-mono text-[11px] leading-[14px] tracking-[0.06em] uppercase";

export const Kicker = ({
  children,
  trailing,
}: {
  readonly children: ReactNode;
  readonly trailing?: ReactNode;
}) => (
  <div className="flex items-baseline gap-2">
    <h3 className={`${KICKER} min-w-0 flex-1 truncate`}>{children}</h3>
    {trailing}
  </div>
);

/** The Harness's hue as a small square; the faint ink for one without a hue, or an import. */
export const Hue = ({ harness }: { readonly harness: string | null }) => {
  const slug = harness === null ? null : harnessHueSlug(harness);

  return (
    <span
      aria-hidden="true"
      className="size-2 shrink-0 rounded-[2px]"
      style={{
        background: slug === null ? "var(--color-text-faint)" : `var(--color-harness-${slug})`,
      }}
    />
  );
};

/** The hue, then "claude · opus-5.5". */
export const Runner = ({
  harness,
  model,
}: {
  readonly harness: string | null;
  readonly model: string | null;
}) => (
  <span className="text-caption text-text-subtle inline-flex min-w-0 items-center gap-1.5">
    <Hue harness={harness} />
    <span className="min-w-0 truncate">{runnerLabel(harness, model)}</span>
  </span>
);

/** "now", "42m", "5h", "3d". */
export const Age = ({ at }: { readonly at: string }) => {
  const [now] = useState(() => Date.now());

  return (
    <span className="text-caption text-text-subtle tabular shrink-0" title={at}>
      {age(at, now)}
    </span>
  );
};
