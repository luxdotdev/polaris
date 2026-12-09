/** `?`: every key and prefix Mission Control takes, labelled (DESIGN.md, Mission Control: Footer). */
import { allKeys } from "./copy.ts";
import { PREFIXES } from "./prefix.ts";

const Line = ({ keys, label }: { readonly keys: string; readonly label: string }) => (
  <div className="px-row-x gap-gap flex items-baseline py-1 font-mono text-[11px] leading-[14px]">
    <span className="text-text-default w-28 shrink-0">{keys}</span>
    <span className="text-text-subtle">{label}</span>
  </div>
);

const Heading = ({ children }: { readonly children: string }) => (
  <div className="text-text-subtle px-row-x pt-2.5 pb-1 font-mono text-[11px] leading-[14px] tracking-[0.06em] uppercase">
    {children}
  </div>
);

export const KeysList = () => (
  <div
    id="mission-control-list"
    className="px-gap flex min-h-0 flex-col overflow-y-auto pt-1.5 pb-2.5"
    data-testid="mission-control-keys"
  >
    <Heading>Keys</Heading>
    {allKeys().map(([keys, label]) => (
      <Line key={keys} keys={keys} label={label} />
    ))}
    <Heading>Prefixes</Heading>
    {PREFIXES.map((p) => (
      <Line key={p.char} keys={p.char} label={p.label} />
    ))}
  </div>
);
