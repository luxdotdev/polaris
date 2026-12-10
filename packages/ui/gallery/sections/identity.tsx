import { useState } from "react";

import {
  Button,
  GIT_STATUSES,
  GIT_TINTS,
  GitStatusLetter,
  HarnessMark,
  HarnessPicker,
  harnessTextVar,
  HUED_HARNESS_KINDS,
  hueVar,
  PixelHandIcon,
  PixelPolarisIcon,
  SESSION_STATES,
  SEVERITIES,
  STATE_LABELS,
  SeverityBadge,
  SeverityGlyph,
  StateIcon,
  Tile,
  type CssVars,
  type TileSize,
  WorkingStrip,
} from "../../src";
import { Section, Swatch } from "./layout";

const TILE_SIZES: readonly TileSize[] = [24, 32, 40];

export function IdentitySection() {
  return (
    <Section title="Tiles and harness marks">
      <div className="flex flex-wrap items-end gap-4">
        {HUED_HARNESS_KINDS.flatMap((kind) =>
          TILE_SIZES.map((size) => (
            <Swatch key={`${kind}-${size}`} label={`${kind} ${size}`}>
              <HarnessMark harness={kind} size={size} />
            </Swatch>
          ))
        )}
        <Swatch label="starlight 32">
          <Tile hue="starlight" size={32}>
            <PixelPolarisIcon className="text-starlight" />
          </Tile>
        </Swatch>
        <Swatch label="needs-you 32">
          <Tile hue="needs-you" size={32}>
            <PixelHandIcon className="text-needs-you" />
          </Tile>
        </Swatch>
        <Swatch label="neutral 32">
          <Tile hue="neutral" size={32} />
        </Swatch>
        <Swatch label="dormant 28">
          <HarnessMark harness="claude" size={28} state="dormant" />
        </Swatch>
      </div>
      <div className="flex items-center gap-6">
        {HUED_HARNESS_KINDS.map((kind) => (
          <HarnessMark key={kind} harness={kind} named />
        ))}
        <HarnessMark harness="aider" named />
        <HarnessMark harness="cursor" named state="working" />
        <HarnessMark harness="fx" named state="working" />
        <HarnessMark harness="claude" named state="working" />
      </div>
      <div className="flex flex-col gap-2" data-testid="harness-identity-compare">
        {["fx", "copilot", "codex", "muse", "aider"].map((kind) => (
          <WorkingRow key={kind} kind={kind} />
        ))}
      </div>
    </Section>
  );
}

/** A Harness's Working strip and picker chip beside body text, to compare identities. */
function WorkingRow({ kind }: { readonly kind: string }) {
  const vars: CssVars = { "--harness": hueVar(kind), "--harness-text": harnessTextVar(kind) };

  return (
    <div className="flex items-center gap-4" style={vars}>
      <div className="bg-surface-raised w-[420px] rounded-md">
        <WorkingStrip harness={kind} elapsed="1m 12s" detail="2 commands running" />
      </div>
      <HarnessPicker harness={kind} model="Bench Large" working />
      <span className="text-body text-text-default">Body text beside it</span>
    </div>
  );
}

function WorkingToggle() {
  const [working, setWorking] = useState(true);
  const state = working ? "working" : "idle";

  return (
    <div className="flex items-center gap-3">
      <HarnessMark harness="claude" size={32} state={state} />
      <StateIcon state={state} harness="codex" />
      <Button size="sm" data-testid="toggle-working" onClick={() => setWorking(!working)}>
        {working ? "Stop working" : "Start working"}
      </Button>
      <span className="text-caption text-text-subtle">the dither fades in and out over 200ms</span>
    </div>
  );
}

export function SignalSection() {
  return (
    <Section title="Session states (glyphs, never labels) and severities (badges, always labelled)">
      <WorkingToggle />
      <div className="grid grid-cols-8 gap-2">
        {SESSION_STATES.map((state) => (
          <Swatch key={state} label={STATE_LABELS[state].toLowerCase()}>
            <div className="flex items-center gap-2">
              <StateIcon state={state} harness="claude" />
              <StateIcon state={state} harness="codex" />
            </div>
            <HarnessMark
              harness={state === "starting" ? "codex" : "claude"}
              size={28}
              state={state}
            />
          </Swatch>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {SEVERITIES.map((severity) => (
          <SeverityBadge key={severity} severity={severity} />
        ))}
        <span className="w-2" />
        {SEVERITIES.map((severity) => (
          <SeverityBadge key={`count-${severity}`} severity={severity} count={1} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-caption text-text-subtle">under 50% confidence:</span>
        {SEVERITIES.map((severity) => (
          <SeverityBadge key={`low-${severity}`} severity={severity} lowConfidence />
        ))}
        <span className="text-caption text-text-subtle">critical never dims</span>
      </div>
      <div className="text-code-inline flex items-center gap-3 font-mono">
        {SEVERITIES.map((severity) => (
          <span key={`glyph-${severity}`} className="text-text-subtle flex items-center gap-1">
            <SeverityGlyph severity={severity} /> 2
          </span>
        ))}
      </div>
      <div className="flex flex-col">
        {GIT_STATUSES.map((status) => (
          <div key={status} className="h-tree-row gap-gap px-row-x flex items-center">
            <span
              className={`text-label flex-1 truncate ${GIT_TINTS[status]} ${status === "deleted" ? "line-through" : ""}`}
            >
              src/{status}.ts
            </span>
            <GitStatusLetter status={status} />
          </div>
        ))}
      </div>
    </Section>
  );
}
