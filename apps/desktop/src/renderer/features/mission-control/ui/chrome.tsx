/** The card's header (rocket, banner, status line) and its key-hint footer. */
import { cn } from "@polaris/ui";
import { Fragment } from "react";
import { MISSION_CONTROL_COPY } from "./copy.ts";
import { FlightLane } from "./rocket.tsx";
import type { StatusPart } from "./status.ts";

export const Header = ({ status }: { readonly status: ReadonlyArray<StatusPart> }) => (
  <div className="flex shrink-0 items-center gap-3 pt-3 pr-5 pb-[11px] pl-[18px]">
    <FlightLane />
    <span className="mc-banner shrink-0" role="img" aria-label={MISSION_CONTROL_COPY.title} />
    <span className="min-w-0 flex-1" />
    <span
      className="text-text-subtle min-w-0 truncate font-mono text-[11px] leading-[14px] tracking-[0.04em] uppercase"
      data-testid="mission-control-status"
    >
      {status.map((part, i) => (
        <Fragment key={part.text}>
          {i > 0 ? " · " : null}
          <span className={cn(part.needsYou && "text-needs-you-text")}>{part.text}</span>
        </Fragment>
      ))}
    </span>
    <span className="text-text-faint shrink-0 pl-2 font-mono text-[11px] leading-[14px]">ESC</span>
  </div>
);

/** Keys on the left, prefixes on the right; P labels what it adds here. */
export const KEY_HINTS: ReadonlyArray<readonly [key: string, label: string]> = [
  ["↑↓", "move"],
  ["↵", "open"],
  ["tab", "look inside"],
  ["⌘1–9", "jump to row"],
];

export const PREFIX_HINTS: ReadonlyArray<readonly [key: string, label: string]> = [
  ["@", "host"],
  ["#", "workspace"],
  [">", "commands"],
  ["?", "all keys"],
];

const Hint = ({ hint }: { readonly hint: readonly [string, string] }) => (
  <span className="whitespace-nowrap">
    <span className="text-text-default">{hint[0]}</span> {hint[1]}
  </span>
);

export const Footer = ({
  keys = KEY_HINTS,
}: {
  readonly keys?: ReadonlyArray<readonly [string, string]>;
}) => (
  <div className="text-text-subtle flex shrink-0 items-center gap-4 overflow-hidden px-5 py-2.5 font-mono text-[11px] leading-[14px]">
    {keys.map((hint) => (
      <Hint key={hint[0]} hint={hint} />
    ))}
    <span className="min-w-0 flex-1" />
    <span className="flex gap-2">
      {PREFIX_HINTS.map((hint) => (
        <Hint key={hint[0]} hint={hint} />
      ))}
    </span>
  </div>
);
