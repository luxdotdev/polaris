/**
 * The prompt line: `host › ▌ Go anywhere…`, a prefix's inverse chip (`@ host`), or inside a row
 * its breadcrumb chip, `✦ Lead name ›` and "Find a task in this constellation" (MC4-C2).
 */
import { Celestial, cn, sessionCelestial } from "@polaris/ui";
import type { KeyboardEvent, RefObject } from "react";
import { useApp } from "../../../../shell/hooks.ts";
import { MISSION_CONTROL_COPY } from "../copy.ts";
import { DRILL_PLACEHOLDER } from "./copy.ts";
import { prefixFor, SCOPE_PLACEHOLDER } from "./prefix.ts";
import {
  drillPath,
  type DrillTarget,
  type LeadTarget,
  type PromptState,
  type SessionTarget,
} from "./state.ts";

const Chevron = () => (
  <span className="text-text-faint text-[14px] leading-5" aria-hidden>
    ›
  </span>
);

const SessionStar = ({ target }: { readonly target: LeadTarget | SessionTarget }) => {
  const session = useApp((s) => s.hostModels[target.hostKey]?.sessions.get(target.sessionId));

  if (session === undefined) return null;

  return (
    <Celestial
      body={sessionCelestial(session.session.celestial, target.kind === "lead")}
      harness={session.session.harness}
      size={16}
      className="-my-px"
    />
  );
};

/** `✦ Lead name ›`: where the drill-in is, and that ⇧Tab or ⌫ leaves it. */
const DrillChip = ({ target }: { readonly target: DrillTarget }) => (
  <>
    <span
      className="border-hairline rounded-control text-text-strong flex max-w-[30%] min-w-0 shrink-0 items-center gap-1.5 border px-1.5 text-[12px] leading-[18px]"
      data-testid="mission-control-drill-chip"
    >
      {target.kind === "workspace" ? (
        <span className="text-text-subtle" aria-hidden>
          #
        </span>
      ) : (
        <SessionStar target={target} />
      )}
      <span className="truncate">{target.title}</span>
    </span>
    <Chevron />
  </>
);

/** A prefix as an inverse chip: `@ host`. */
const ScopeChip = ({ scope }: { readonly scope: NonNullable<PromptState["scope"]> }) => {
  const prefix = prefixFor(scope);

  return (
    <span
      className="bg-text-default text-surface-sunken rounded-control shrink-0 px-1.5 text-[12px] leading-[18px] font-medium"
      data-testid="mission-control-scope-chip"
    >
      {prefix.char} {prefix.label}
    </span>
  );
};

export const placeholderOf = (state: PromptState): string => {
  if (state.drill !== null) return DRILL_PLACEHOLDER[state.drill.kind];

  return state.scope === null ? MISSION_CONTROL_COPY.placeholder : SCOPE_PLACEHOLDER[state.scope];
};

interface PromptProps {
  readonly host: string;
  readonly state: PromptState;
  readonly onInput: (value: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly activeId: string | null;
}

export const Prompt = ({ host, state, onInput, onKeyDown, inputRef, activeId }: PromptProps) => {
  const placeholder = placeholderOf(state);
  const { text } = state;

  return (
    <div className="border-hairline px-panel gap-gap flex shrink-0 items-center border-b py-3 font-mono">
      <span className="bg-text-default text-surface-sunken rounded-control px-1.5 text-[12px] leading-[18px] font-medium">
        {host}
      </span>
      <Chevron />
      {drillPath(state).map((target) => (
        <DrillChip key={target.rowId} target={target} />
      ))}
      {state.scope === null ? null : <ScopeChip scope={state.scope} />}
      <span className="relative flex min-w-0 flex-1 items-center">
        {text === "" ? (
          <span
            className="mc-cursor bg-starlight pointer-events-none absolute left-0 h-[18px] w-2"
            aria-hidden
          />
        ) : null}
        <input
          ref={inputRef}
          value={text}
          onChange={(event) => onInput(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          aria-label={placeholder}
          role="combobox"
          aria-expanded
          aria-controls="mission-control-list"
          aria-activedescendant={activeId ?? undefined}
          autoComplete="off"
          spellCheck={false}
          data-testid="mission-control-input"
          className={cn(
            "text-code text-text-strong placeholder:text-text-subtle caret-starlight min-w-0 flex-1 bg-transparent outline-none",
            text === "" && "pl-3.5 caret-transparent"
          )}
        />
      </span>
    </div>
  );
};
