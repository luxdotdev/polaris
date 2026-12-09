/**
 * The prompt line: `host › ▌ Go anywhere…`. P (ENG-1359) adds prefixes, number keys and the
 * Lead drill-in's breadcrumb through `parsePrompt`, `promptKeyDown` and `chip`.
 */
import { cn } from "@polaris/ui";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import type { MissionItem } from "../model/types.ts";
import { MISSION_CONTROL_COPY } from "./copy.ts";

export interface ParsedPrompt {
  /** What ranking searches for. */
  readonly text: string;
}

/** The query as typed, read for prefixes; P fills this in. */
export const parsePrompt = (raw: string): ParsedPrompt => ({ text: raw.trim() });

export interface PromptKeyContext {
  readonly query: string;
  readonly focused: MissionItem | null;
  readonly rows: ReadonlyArray<MissionItem>;
}

/** Keys before the list's own (Tab, ⌘1–9); true when handled. P fills this in. */
export const promptKeyDown = (
  _event: KeyboardEvent<HTMLInputElement>,
  _context: PromptKeyContext
): boolean => false;

interface PromptProps {
  readonly host: string;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly activeId: string | null;
  /** A breadcrumb before the field (the drill-in's `✦ Lead ›`). */
  readonly chip?: ReactNode;
  readonly placeholder?: string;
}

export const Prompt = ({
  host,
  query,
  onQuery,
  onKeyDown,
  inputRef,
  activeId,
  chip,
  placeholder = MISSION_CONTROL_COPY.placeholder,
}: PromptProps) => (
  <div className="border-hairline px-panel flex shrink-0 items-center gap-2.5 border-b py-3 font-mono">
    <span className="bg-text-default text-surface-sunken rounded-[3px] px-1.5 text-[12px] leading-[18px] font-medium">
      {host}
    </span>
    <span className="text-text-faint text-[14px] leading-5" aria-hidden>
      ›
    </span>
    {chip}
    <span className="relative flex min-w-0 flex-1 items-center">
      {query === "" ? (
        <span
          className="mc-cursor bg-starlight pointer-events-none absolute left-0 h-[18px] w-2"
          aria-hidden
        />
      ) : null}
      <input
        ref={inputRef}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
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
          query === "" && "pl-3.5 caret-transparent"
        )}
      />
    </span>
  </div>
);
