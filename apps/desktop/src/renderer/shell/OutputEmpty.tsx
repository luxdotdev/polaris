/**
 * The empty state of every Output tab (ENG-1246): DESIGN.md's Pane tier, centred in the tab's
 * body, so Changes, Browser, Simulator, Aside and Constellation look and sit alike.
 */
import { EmptyState, PixelSparkleIcon, type TintHue } from "@polaris/ui";
import type { ReactNode } from "react";

export interface OutputEmptyProps {
  readonly title: ReactNode;
  readonly fact?: ReactNode | undefined;
  /** A 24px icon; the pixel sparkle when absent. */
  readonly icon?: ReactNode | undefined;
  /** Neutral for a failure; Starlight otherwise. */
  readonly hue?: TintHue | undefined;
  /** The tab's actions, secondary first, in one row under the fact. */
  readonly action?: ReactNode | undefined;
  readonly testId: string;
}

export const OutputEmpty = ({ title, fact, icon, hue, action, testId }: OutputEmptyProps) => (
  <div
    className="grid h-full min-h-0 flex-1 place-items-center overflow-y-auto"
    data-testid={testId}
  >
    <EmptyState
      hue={hue ?? "starlight"}
      icon={icon ?? <PixelSparkleIcon size={24} className="text-text-strong" />}
      title={title}
      fact={fact}
      action={action}
    />
  </div>
);
