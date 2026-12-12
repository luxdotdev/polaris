/**
 * The Profile's states before it has a flame chart (DESIGN.md, Traces → Profile; Paper P3):
 * recording, reading over skeleton rows that hold the layout, the Host away, and failed with its
 * cause and fix.
 */
import type { ConnectionState } from "@polaris/protocol";
import { Match } from "effect";
import type { ReactNode } from "react";

const Centered = ({
  testId,
  children,
}: {
  readonly testId: string;
  readonly children: ReactNode;
}) => (
  <div
    className="flex min-h-[170px] flex-1 flex-col items-center justify-center gap-1.5 px-10 text-center"
    data-testid={testId}
  >
    {children}
  </div>
);

export const Recording = ({ name }: { readonly name: string }) => (
  <Centered testId="profile-recording">
    <p className="text-text-default text-[13px] leading-[18px]">
      The flame chart shows once the process stops and its profile is written
    </p>
    <p className="text-caption text-text-subtle">{`Stop ${name} to write it.`}</p>
  </Centered>
);

/** The failed glyph: the one signal in the state, in `failed-text`. */
const FailedGlyph = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="text-failed-text">
    <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <path
      d="M8 4.5v4.2M8 10.8v.6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

export const Failed = ({
  message,
  fix,
}: {
  readonly message: string;
  readonly fix: string | undefined;
}) => (
  <Centered testId="profile-failed">
    <FailedGlyph />
    <p className="text-text-default text-[13px] leading-[18px]">{message}</p>
    {fix === undefined ? null : <p className="text-caption text-text-subtle">{fix}</p>}
  </Centered>
);

/** Widths of the skeleton's frames per level, in percent, as a flame chart's shape. */
const SKELETON: ReadonlyArray<ReadonlyArray<readonly [left: number, width: number]>> = [
  [
    [0, 19],
    [21, 25],
    [48, 14],
    [64, 33],
  ],
  [
    [0, 32],
    [34, 26],
    [62, 15],
    [79, 16],
  ],
  [
    [0, 30],
    [32, 29],
    [63, 17],
    [82, 9],
  ],
  [
    [2, 26],
    [34, 20],
    [56, 18],
    [80, 6],
  ],
];

/** "Reading the profile…" in a minimap-sized well, over skeleton rows that hold the layout. */
export const Reading = ({
  minimap,
  rowHeight,
}: {
  readonly minimap: number;
  readonly rowHeight: number;
}) => (
  <div className="px-panel pb-panel flex flex-col gap-4" data-testid="profile-reading">
    <div
      className="bg-well ring-hairline rounded-control grid shrink-0 place-items-center ring-1 ring-inset"
      style={{ height: minimap }}
    >
      <p className="text-caption text-text-subtle">Reading the profile…</p>
    </div>
    <div className="flex flex-col gap-0.5" aria-hidden>
      {SKELETON.map((level, i) => (
        <div key={i} className="relative" style={{ height: rowHeight }}>
          {level.map(([left, width]) => (
            <span
              key={left}
              className="bg-hairline absolute inset-y-0 rounded-[3px]"
              style={{ left: `${left}%`, width: `${width}%` }}
            />
          ))}
        </div>
      ))}
    </div>
  </div>
);

/** What the Host's own Connection State promises: only Reconnecting comes back by itself. */
const awayCopy = (host: string, state: Exclude<ConnectionState, "connected">) =>
  Match.value(state).pipe(
    Match.when("reconnecting", () => ({
      title: `Reconnecting to ${host}…`,
      fact: "The profile is read once it reconnects.",
    })),
    Match.when("offline", () => ({
      title: `${host} is offline`,
      fact: "Polaris keeps trying; the profile is read once its daemon answers.",
    })),
    Match.when("needs-attention", () => ({
      title: `${host} needs attention`,
      fact: "Settings → Hosts says what happened; the profile is read once it’s connected.",
    })),
    Match.exhaustive
  );

/** A read that waits for the Host: nothing failed, so no failed glyph. */
export const Away = ({
  host,
  state,
}: {
  readonly host: string;
  readonly state: Exclude<ConnectionState, "connected">;
}) => {
  const { title, fact } = awayCopy(host, state);

  return (
    <Centered testId="profile-away">
      <p className="text-text-default text-[13px] leading-[18px]">{title}</p>
      <p className="text-caption text-text-subtle">{fact}</p>
    </Centered>
  );
};
