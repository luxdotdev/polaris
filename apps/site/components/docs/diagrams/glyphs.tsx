/** The small state glyphs the app draws, redrawn at 12px for diagrams (DESIGN.md, Session State indicators). */
export type Glyph =
  | "dither"
  | "dither-faint"
  | "dot"
  | "hollow"
  | "hand"
  | "failed"
  | "hourglass"
  | "terminal"
  | "archive"
  | "check"
  | "ring"
  | "blocked"
  | "square"
  | "star"
  | "plug";

const strong = "var(--color-text-strong)";

const subtle = "var(--color-text-subtle)";

const faint = "var(--color-text-faint)";

function Dither({ opacity = 1 }: { readonly opacity?: number }) {
  const cells: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [2, 0],
    [4, 0],
    [1, 1],
    [3, 1],
    [5, 1],
    [0, 2],
    [2, 2],
    [4, 2],
    [1, 3],
    [3, 3],
    [5, 3],
    [0, 4],
    [2, 4],
    [4, 4],
    [1, 5],
    [3, 5],
    [5, 5],
  ];

  return (
    <g style={{ fill: "var(--color-harness-claude-code)" }} opacity={opacity}>
      {cells.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x * 2} y={y * 2} width="2" height="2" />
      ))}
    </g>
  );
}

function GlyphArt({ glyph }: { readonly glyph: Glyph }) {
  switch (glyph) {
    case "dither":
      return <Dither />;
    case "dither-faint":
      return <Dither opacity={0.45} />;
    case "dot":
      return <circle cx="6" cy="6" r="3.5" style={{ fill: subtle }} />;
    case "hollow":
      return (
        <circle cx="6" cy="6" r="3.2" fill="none" strokeWidth="1.3" style={{ stroke: faint }} />
      );
    case "hand":
      return (
        <path
          d="M3 6V3.5h1.5V6M4.5 5V2h1.5v3M6 5V2.5h1.5V5.5M7.5 5.5V4H9v4.5L7.5 11h-3L3 9V6"
          fill="none"
          strokeWidth="1.2"
          strokeLinejoin="round"
          style={{ stroke: "var(--color-needs-you)" }}
        />
      );
    case "failed":
      return (
        <path
          d="M3 3l6 6M9 3l-6 6"
          strokeWidth="1.8"
          strokeLinecap="square"
          style={{ stroke: "var(--color-failed)" }}
        />
      );
    case "hourglass":
      return (
        <path
          d="M3 1.5h6M3 10.5h6M3.5 1.5c0 3 5 3 5 4.5s-5 1.5-5 4.5M8.5 1.5c0 3-5 3-5 4.5"
          fill="none"
          strokeWidth="1.2"
          style={{ stroke: subtle }}
        />
      );
    case "terminal":
      return (
        <path
          d="M2 3l3 3-3 3M6.5 9.5H10"
          fill="none"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ stroke: subtle }}
        />
      );
    case "archive":
      return (
        <path
          d="M1.5 2.5h9v2.5h-9zM2.5 5v5h7V5M4.8 7h2.4"
          fill="none"
          strokeWidth="1.1"
          style={{ stroke: faint }}
        />
      );
    case "check":
      return (
        <path
          d="M2.5 6.3L5 8.8L9.8 3.6"
          fill="none"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ stroke: subtle }}
        />
      );
    case "ring":
      return (
        <>
          <circle cx="6" cy="6" r="4" fill="none" strokeWidth="1.3" style={{ stroke: strong }} />
          <circle cx="6" cy="6" r="1.4" style={{ fill: strong }} />
        </>
      );
    case "blocked":
      return (
        <>
          <circle cx="6" cy="6" r="4" fill="none" strokeWidth="1.3" style={{ stroke: subtle }} />
          <path d="M3.2 8.8L8.8 3.2" strokeWidth="1.3" style={{ stroke: subtle }} />
        </>
      );
    case "square":
      return (
        <rect
          x="2.5"
          y="2.5"
          width="7"
          height="7"
          fill="none"
          strokeWidth="1.3"
          style={{ stroke: subtle }}
        />
      );
    case "star":
      return (
        <path
          d="M6 0.5L7 5L11.5 6L7 7L6 11.5L5 7L0.5 6L5 5Z"
          style={{ fill: "var(--color-starlight)" }}
        />
      );
    case "plug":
      return (
        <path
          d="M4 1.5V4M8 1.5V4M2.5 4h7v2a3.5 3.5 0 01-7 0zM6 9.5V11"
          fill="none"
          strokeWidth="1.2"
          style={{ stroke: subtle }}
        />
      );
  }
}

export function GlyphIcon({ glyph }: { readonly glyph: Glyph }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0">
      <GlyphArt glyph={glyph} />
    </svg>
  );
}
