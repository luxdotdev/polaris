import { HARNESS_CATALOGUE } from "@polaris/protocol";
import { DITHER_CELL, ditherFrameAt } from "@polaris/ui/dither";
import { harnessHueSlug } from "@polaris/ui/tokens";

/** Every Harness the catalogue lists, so the strip grows with the app. */
export function HarnessStrip() {
  return (
    <section
      aria-label="Supported agents"
      className="flex flex-col items-center gap-4 px-5 pt-10 md:gap-5 md:pt-12"
    >
      <p className="text-site-muted text-[15px] leading-[22px] md:text-[16px] md:leading-6">
        Works with the agents you already use
      </p>
      <ul className="grid grid-cols-2 gap-x-7 gap-y-4 md:grid-cols-3 md:gap-x-10 md:gap-y-5 xl:flex xl:justify-center">
        {HARNESS_CATALOGUE.map((harness) => (
          <Harness key={harness.kind} name={harness.name} slug={harnessHueSlug(harness.kind)} />
        ))}
      </ul>
    </section>
  );
}

/** Wash utilities by hue slug, spelled out so Tailwind sees them (globals.css). */
const WASH = new Map([
  ["claude-code", "wash-claude-code"],
  ["codex", "wash-codex"],
  ["opencode", "wash-opencode"],
  ["antigravity", "wash-antigravity"],
  ["cursor", "wash-cursor"],
]);

/** The still Working dither (frame 0), as the app's Harness tile shows it, in 2px cells. */
const STILL = ditherFrameAt({ width: 16, height: 16 }, 0);

/** The app's Harness mark: its hue-washed tile and still dither; an unhued Harness is neutral. */
function Harness({ name, slug }: { readonly name: string; readonly slug: string | null }) {
  const hue = slug === null ? "var(--color-text-subtle)" : `var(--color-harness-${slug})`;

  return (
    <li className="flex items-center gap-2.5 md:gap-3">
      <span
        aria-hidden="true"
        className={`bg-site-tile flex size-7 items-center justify-center rounded-[7px] bg-cover bg-center md:size-8 md:rounded-[8px] ${slug === null ? "" : (WASH.get(slug) ?? "")}`}
      >
        <svg viewBox="0 0 16 16" className="pixelated size-3.5 md:size-4" fill={hue}>
          {STILL.map((cell) => (
            <rect
              key={`${cell.x}-${cell.y}`}
              x={cell.x}
              y={cell.y}
              width={DITHER_CELL}
              height={DITHER_CELL}
              opacity={cell.alpha}
            />
          ))}
        </svg>
      </span>
      <span className="text-text-strong text-[16px] leading-[22px] font-medium md:text-[18px] md:leading-6">
        {name}
      </span>
    </li>
  );
}
