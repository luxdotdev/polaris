/**
 * The header's flight lane: the 45° pixel rocket (design/assets/mission-control/rocket45d-*.svg)
 * over drifting stars and passing streaks. The motion lives in mission-control.css.
 */
import type { ReactNode } from "react";

/** rocket45d on its 22×22 grid: # outline, . hull, s shade, b starlight, w window, F/Y flame. */
const ROCKET = [
  "",
  "",
  "",
  "                 #",
  "              ###.#",
  "            ##...#",
  "           #.....#",
  "          #.....s#",
  "         #.....s#",
  "        #..ww.ss#",
  "     ###...wwss#",
  "  ###bb.....ss#",
  " #bbbb.....ss#",
  " #bbb#....ss#",
  "  #b#FF..ss#",
  "   # FYFssb#",
  "    FYFF#bb#",
  "    FF #bb#",
  "   F  #bbb#",
  "       #bb#",
  "        ##",
];

const BODY_CLASS = {
  "#": "mc-px-outline",
  ".": "mc-px-hull",
  s: "mc-px-shade",
  b: "mc-px-accent",
  w: "mc-px-window",
} satisfies Readonly<Record<string, string>>;

/** The flame's second frame swaps its two colours; a steps(1) opacity swap shows it. */
const FLAME_CLASS: Readonly<Record<"a" | "b", Readonly<Record<string, string>>>> = {
  a: { F: "mc-px-flame", Y: "mc-px-core" },
  b: { F: "mc-px-core", Y: "mc-px-flame" },
};

const pixels = (classes: Readonly<Partial<Record<string, string>>>): ReadonlyArray<ReactNode> =>
  ROCKET.flatMap((row, y) =>
    row.split("").flatMap((cell, x) => {
      const className = classes[cell];

      return className === undefined
        ? []
        : [<rect key={`${x}.${y}`} x={x} y={y} width={1} height={1} className={className} />];
    })
  );

const BODY = pixels(BODY_CLASS);

const FLAME_A = pixels(FLAME_CLASS.a);

const FLAME_B = pixels(FLAME_CLASS.b);

const Art = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className: string;
}) => (
  <svg viewBox="0 0 22 22" width={44} height={44} className={`mc-art ${className}`} aria-hidden>
    {children}
  </svg>
);

/** Three groups of pixel streaks, each a short dash along the line of flight. */
const STREAKS = [
  { left: 92, top: 4, length: 3 },
  { left: 18, top: 10, length: 2 },
  { left: 108, top: 22, length: 2 },
] as const;

const Streak = ({ length }: { readonly length: number }) => (
  <svg width={length * 2} height={length * 2} className="mc-art" aria-hidden>
    {Array.from({ length }, (_, i) => (
      <rect key={i} x={i * 2} y={(length - 1 - i) * 2} width={2} height={2} />
    ))}
  </svg>
);

export const FlightLane = () => (
  <div className="mc-lane" data-testid="mission-control-rocket" aria-hidden>
    <div className="mc-stars" />
    {STREAKS.map((streak, i) => (
      <span
        key={i}
        className="mc-streak"
        data-streak={i}
        style={{ left: streak.left, top: streak.top }}
      >
        <Streak length={streak.length} />
      </span>
    ))}
    <div className="mc-rocket">
      <Art className="mc-rocket-body">{BODY}</Art>
      <Art className="mc-flame">{FLAME_A}</Art>
      <Art className="mc-flame mc-flame-alt">{FLAME_B}</Art>
    </div>
  </div>
);
