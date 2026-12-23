/**
 * The Settings nav's search (DESIGN.md, Settings): a field under the title whose results replace
 * the sections while it holds text. ↑↓ choose, ↵ opens, esc clears.
 */
import { cn, SearchIcon } from "@polaris/ui";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { currentKeyPlatform } from "../../../../shared/chord.ts";
import type { SettingsSection } from "../../../routes/selection.ts";
import { PLACES } from "../../mission-control/places/index.ts";
import { searchSettings, type SettingsMatch } from "../model/search.ts";
import { SECTION_ICONS } from "./sectionIcons.tsx";

const LIST_ID = "settings-search-results";

const optionId = (section: SettingsSection) => `settings-search-${section}`;

export interface NavSearch {
  readonly query: string;
  readonly searching: boolean;
  readonly matches: ReadonlyArray<SettingsMatch>;
  readonly active: SettingsMatch | null;
  readonly setQuery: (query: string) => void;
  readonly step: (by: 1 | -1) => void;
  readonly open: (section: SettingsSection) => void;
}

const isFindChord = (event: globalThis.KeyboardEvent) => {
  const mod = currentKeyPlatform() === "mac" ? event.metaKey : event.ctrlKey;

  return mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f";
};

export const useNavSearch = ({
  onOpen,
}: {
  readonly onOpen: (section: SettingsSection) => void;
}): NavSearch => {
  const [query, setQueryText] = useState("");
  const [at, setAt] = useState(0);
  const matches = useMemo(() => searchSettings(PLACES, query), [query]);

  return {
    query,
    searching: query.trim() !== "",
    matches,
    active: matches[at] ?? null,
    setQuery: (next) => {
      setQueryText(next);
      setAt(0);
    },
    step: (by) => setAt((i) => Math.max(0, Math.min(matches.length - 1, i + by))),
    open: (section) => {
      setAt(
        Math.max(
          0,
          matches.findIndex((match) => match.section === section)
        )
      );
      onOpen(section);
    },
  };
};

export const NavSearchField = ({
  search,
  blocked,
}: {
  readonly search: NavSearch;
  /** An open dialog, menu or shortcut recorder keeps ⌘F. */
  readonly blocked: () => boolean;
}) => {
  const { query, searching, active } = search;
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || !isFindChord(event)) return;

      if (document.activeElement !== input.current && blocked()) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [blocked]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === "Escape" && query !== "") search.setQuery("");
    else if (event.key === "ArrowDown" && searching) search.step(1);
    else if (event.key === "ArrowUp" && searching) search.step(-1);
    else if (event.key === "Enter" && active !== null) search.open(active.section);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <label className="bg-well ring-hairline focus-within:ring-starlight flex h-[30px] shrink-0 items-center gap-2 rounded-full px-2.5 ring-1 ring-inset focus-within:ring-2">
      <SearchIcon size={12} className="text-text-faint shrink-0" />
      <input
        ref={input}
        type="search"
        role="combobox"
        aria-label="Search settings"
        aria-autocomplete="list"
        aria-expanded={searching}
        aria-controls={searching ? LIST_ID : undefined}
        aria-activedescendant={active === null ? undefined : optionId(active.section)}
        data-searching={query === "" ? undefined : ""}
        value={query}
        onChange={(event) => search.setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Search settings"
        spellCheck={false}
        className="text-body text-text-default placeholder:text-text-faint min-w-0 flex-1 bg-transparent outline-none [&::-webkit-search-cancel-button]:hidden"
      />
    </label>
  );
};

const Result = ({
  match,
  active,
  current,
  onOpen,
}: {
  readonly match: SettingsMatch;
  readonly active: boolean;
  readonly current: boolean;
  readonly onOpen: () => void;
}) => {
  const row = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (active) row.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <button
      ref={row}
      type="button"
      tabIndex={-1}
      id={optionId(match.section)}
      role="option"
      aria-selected={active}
      aria-current={current ? "page" : undefined}
      // The field keeps the focus, so ↑↓ and esc go on working after a click.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onOpen}
      className={cn(
        "min-h-row px-row-x text-label rounded-row flex w-full shrink-0 cursor-default items-center gap-2.5 border py-1 text-left",
        current
          ? "bg-panel border-hairline text-text-strong"
          : "text-text-default hover:bg-fill-hover border-transparent [&>svg]:text-text-subtle",
        active && "bg-fill-selected border-hairline"
      )}
    >
      {SECTION_ICONS[match.section]}
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{match.name}</span>
        {match.setting === null ? null : (
          <span
            className="text-caption font-regular text-text-subtle truncate"
            title={match.setting}
          >
            {match.setting}
          </span>
        )}
      </span>
    </button>
  );
};

export const NavSearchResults = ({
  search,
  current,
}: {
  readonly search: NavSearch;
  readonly current: SettingsSection;
}) => (
  // As the sections: it fades out above the horizon, so no row sits on its moon.
  <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [mask-image:linear-gradient(to_bottom,black_calc(100%-96px),transparent_calc(100%-40px))] pb-20">
    <div id={LIST_ID} role="listbox" aria-label="Settings found" className="flex flex-col">
      {search.matches.map((match) => (
        <Result
          key={match.section}
          match={match}
          active={match === search.active}
          current={match.section === current}
          onOpen={() => search.open(match.section)}
        />
      ))}
    </div>
    <p role="status" className="text-caption text-text-subtle px-row-x break-words">
      {search.matches.length === 0 ? `No settings match “${search.query.trim()}”` : null}
    </p>
  </div>
);
