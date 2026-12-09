/** The preview pane's shared pieces: the kicker, a well, the counts line and an action button. */
import { Button, cn } from "@polaris/ui";
import { Fragment, type ReactNode } from "react";
import type { Count } from "./model.ts";

/** "CONSTELLATION · LEAD", "CLAIM · HANDED TO YOU": mono, uppercase. */
export const Kicker = ({
  children,
  needsYou = false,
}: {
  readonly children: ReactNode;
  readonly needsYou?: boolean;
}) => (
  <p
    className={cn(
      "font-mono text-[11px] leading-[14px] tracking-[0.06em] uppercase",
      needsYou ? "text-needs-you-text" : "text-text-subtle"
    )}
  >
    {children}
  </p>
);

/** A mono caption line: "Claude Code · billing-api · 118 tasks". */
export const Meta = ({ children }: { readonly children: ReactNode }) => (
  <p className="text-text-subtle truncate font-mono text-[11px] leading-[14px]">{children}</p>
);

export const Well = ({
  children,
  testId,
}: {
  readonly children: ReactNode;
  readonly testId?: string;
}) => (
  <div
    className="rounded-row border-hairline bg-surface-raised p-panel gap-gap flex flex-col border"
    data-testid={testId}
  >
    {children}
  </div>
);

const COUNT_TONE: Partial<Record<Count["tone"], string>> = {
  "needs-you": "text-needs-you-text",
  accepted: "text-accepted-text",
};

/** "2 need you · 3 in review · 14 working": needs you and done in their own tones. */
export const Counts = ({ counts }: { readonly counts: ReadonlyArray<Count> }) => (
  <span className="text-text-subtle truncate font-mono text-[11px] leading-[14px]">
    {counts.map((c, i) => (
      <Fragment key={c.tone}>
        {i > 0 ? " · " : null}
        <span className={COUNT_TONE[c.tone]}>{c.text}</span>
      </Fragment>
    ))}
  </span>
);

/** A button with the key that also runs it ("Approve ⌘↵"); no key when none is bound. */
export const Action = ({
  label,
  keys,
  primary = false,
  onClick,
  testId,
}: {
  readonly label: string;
  readonly keys?: string;
  readonly primary?: boolean;
  readonly onClick: () => void;
  readonly testId?: string;
}) => (
  <Button
    size="sm"
    variant={primary ? "primary" : "secondary"}
    onClick={onClick}
    // Keep the prompt focused: the list's keys still work after a click.
    onMouseDown={(event) => event.preventDefault()}
    data-testid={testId}
  >
    {label}
    {keys === undefined ? null : (
      <span className={cn("font-mono text-[11px]", primary ? "opacity-70" : "text-text-subtle")}>
        {keys}
      </span>
    )}
  </Button>
);

export const Actions = ({ children }: { readonly children: ReactNode }) => (
  <div className="gap-gap flex flex-wrap items-center">{children}</div>
);
