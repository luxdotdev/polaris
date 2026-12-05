"use client";

/** A stepped walk through app screens: the screen in one well, the step's words and ticks in the other. */
import { Kicker } from "@polaris/ui";
import type { ReactNode } from "react";
import { InstrumentFigure, StepButtons, TickMeter, useStepper, WellBody } from "./instrument";

export type TourStep = {
  /** The tick's name and the kicker's second part. */
  readonly name: string;
  readonly title: string;
  readonly text: ReactNode;
  /** The footer's status line. */
  readonly status: string;
  readonly screen: (go: (next: number) => void) => ReactNode;
};

export function StepTour({
  label,
  title,
  mark,
  steps,
}: {
  readonly label: string;
  readonly title: ReactNode;
  readonly mark?: ReactNode;
  readonly steps: readonly TourStep[];
}) {
  const { index, last, go, onKeyDown } = useStepper(steps.length);
  // SAFETY: useStepper clamps index to the steps' range.
  const step = steps[index] as TourStep;

  return (
    <section
      aria-roledescription="stepper"
      aria-label={`${label}. Use the left and right arrow keys to step.`}
      onKeyDown={onKeyDown}
    >
      <InstrumentFigure
        label={label}
        className="@container"
        header={{ mark, title, state: `${index + 1}/${steps.length}` }}
        wells={[
          <div key="screen" className="@container">
            {step.screen(go)}
          </div>,
          <WellBody key="text">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Kicker parts={[`step ${index + 1} of ${steps.length}`, step.name]} />
              <StepButtons index={index} last={last} go={go} />
            </div>
            <TickMeter
              count={steps.length}
              filled={index + 1}
              label="Steps"
              names={steps.map((s) => s.name)}
              onPick={go}
            />
            <div aria-live="polite" className="flex flex-col gap-1 pt-1">
              <p className="text-label text-text-strong">{step.title}</p>
              <p className="text-body text-text-default">{step.text}</p>
            </div>
          </WellBody>,
        ]}
        footer={{ status: step.status }}
      />
    </section>
  );
}

/** A stage's heading as the app sets it over the scene: the Starlight kicker, the headline, one line. */
export function StageTitle({
  kicker,
  title,
  line,
}: {
  readonly kicker: string;
  readonly title: string;
  readonly line?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-2 text-center">
      <p className="text-caption text-starlight-text font-medium tracking-[0.02em]">{kicker}</p>
      <p className="text-heading text-text-strong @[520px]:text-title tracking-[-0.01em]">
        {title}
      </p>
      {line === undefined ? null : (
        <p className="text-caption text-text-default @[520px]:text-body">{line}</p>
      )}
    </div>
  );
}
