import {
  type HostId,
  type LessonId,
  type LessonSearchResult,
  type LessonSummary,
  SHARED_MEMORY_LIMITS,
  type WorkspaceId,
} from "@polaris/protocol";
import { SettingsEmpty, SettingsSelect, SettingsWell, cn } from "@polaris/ui";
import { Predicate } from "effect";
import { useCallback, useState } from "react";
import type { HostView } from "../../../../shared/api.ts";
import type { RequestInput } from "../../../../shared/contract.ts";
import { polaris } from "../../bridge.ts";
import { LessonDetail } from "./LessonDetail.tsx";
import { ReadMessage, type Target } from "./ReadMessage.tsx";
import { useMemoryRead } from "./reads.ts";

type Sort = "recent" | "title";

const HOST_WIDE = "Host-wide lessons";

const WORKSPACE = "Workspace lessons";

const INPUT =
  "h-row px-gap rounded-row text-body bg-raised-control border border-hairline min-w-0 w-full";

const FileRow = ({
  name,
  note,
  selected,
  pick,
  disabled,
}: {
  readonly name: string;
  readonly note?: string;
  readonly disabled: boolean;
  readonly selected: boolean;
  readonly pick: () => void;
}) => (
  <li>
    <button
      type="button"
      aria-current={selected || undefined}
      disabled={disabled}
      onClick={pick}
      title={name}
      className={cn(
        "px-gap py-gap rounded-row flex w-full min-w-0 flex-col items-start text-left hover:bg-fill-hover",
        selected && "bg-fill-selected text-text-strong"
      )}
    >
      <span className="text-body block w-full truncate">{name}</span>
      {note !== undefined && <span className="text-caption text-text-subtle">{note}</span>}
    </button>
  </li>
);

const FileGroups = ({
  result,
  searching,
  sort,
  picked,
  pick,
  workspaceId,
  disabled,
}: {
  readonly result: LessonSearchResult;
  readonly searching: boolean;
  readonly disabled: boolean;
  readonly sort: Sort;
  readonly picked: LessonId | null;
  readonly pick: (id: LessonId) => void;
  readonly workspaceId: WorkspaceId | null;
}) => {
  if (result.lessons.length === 0)
    return (
      <SettingsEmpty>
        {searching ? "No lessons match this search." : "No lessons saved in this scope yet."}
      </SettingsEmpty>
    );

  const lessons = result.lessons.toSorted((a, b) =>
    sort === "title" ? a.title.localeCompare(b.title) : b.updatedAt.localeCompare(a.updatedAt)
  );

  const hostWide = lessons.filter((l) => Predicate.isTagged(l.scope, "Host"));

  const local = lessons.filter(
    (l) => Predicate.isTagged(l.scope, "Workspace") && l.scope.workspaceId === workspaceId
  );

  if (hostWide.length === 0 && local.length === 0)
    return (
      <SettingsEmpty>
        {searching ? "No lessons match this search." : "No lessons saved in this scope yet."}
      </SettingsEmpty>
    );

  return (
    <>
      <FileGroup
        title={HOST_WIDE}
        lessons={hostWide}
        picked={picked}
        pick={pick}
        disabled={disabled}
      />
      <FileGroup
        title={WORKSPACE}
        lessons={local}
        picked={picked}
        pick={pick}
        disabled={disabled}
      />
      {result.truncated && (
        <p className="px-gap text-caption text-text-subtle">
          Showing up to {SHARED_MEMORY_LIMITS.results} matches. Narrow the search to find more.
        </p>
      )}
    </>
  );
};

const FileGroup = ({
  title,
  lessons,
  picked,
  pick,
  disabled,
}: {
  readonly title: string;
  readonly lessons: ReadonlyArray<LessonSummary>;
  readonly disabled: boolean;
  readonly picked: LessonId | null;
  readonly pick: (id: LessonId) => void;
}) =>
  lessons.length === 0 ? null : (
    <section className="mt-gap">
      <h3 className="px-gap text-caption text-text-subtle">{title}</h3>
      <ul>
        {lessons.map((l) => (
          <FileRow
            key={l.id}
            name={l.title}
            note={l.id}
            selected={picked === l.id}
            pick={() => pick(l.id)}
            disabled={disabled}
          />
        ))}
      </ul>
    </section>
  );

const Preview = ({
  target,
  keyForRead,
  connected,
  retry,
  generation,
  onAccessDenied,
}: {
  readonly target: Target;
  readonly keyForRead: string | null;
  readonly generation: number;
  readonly onAccessDenied: () => void;
  readonly connected: boolean;
  readonly retry: () => void;
}) => {
  const { hostKey, hostId, epoch, workspaceId } = target;

  const load = useCallback(
    () => polaris().request("memory.preview", { hostKey, hostId, epoch, workspaceId }),
    [hostKey, hostId, epoch, workspaceId]
  );

  const { value, last } = useMemoryRead(keyForRead, load, {
    retain: String(generation),
    onAccessDenied,
  });

  return (
    <div className="p-panel gap-gap flex min-w-0 flex-col">
      <h3 className="text-body text-text-strong font-mono">MEMORY.md</h3>
      <p className="text-caption text-text-subtle">
        The generated brief for fresh, eligible agent sessions in this scope. Edit the lessons, not
        this file.
      </p>
      <ReadMessage
        reading={value}
        last={last}
        connected={connected}
        loading="Generating preview…"
        retry={retry}
        render={({ markdown }) =>
          markdown.length === 0 ? (
            <SettingsEmpty>The startup brief is empty.</SettingsEmpty>
          ) : (
            <pre
              className="text-caption wrap-anywhere whitespace-pre-wrap select-text"
              aria-label="Generated MEMORY.md"
            >
              {markdown}
            </pre>
          )
        }
      />
    </div>
  );
};

export const Navigator = ({
  host,
  hostId,
  workspaceId,
  connected,
  writable,
  onAccessDenied,
}: {
  readonly host: HostView;
  readonly hostId: HostId;
  readonly workspaceId: WorkspaceId | null;
  readonly connected: boolean;
  readonly writable: boolean;
  readonly onAccessDenied: () => void;
}) => {
  const [selection, setSelection] = useState<{
    readonly id: LessonId;
    readonly version: number;
  } | null>(null);

  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const [generation, setGeneration] = useState(0);
  const hostKey = host.key;
  const { epoch } = host.status;
  const target = { hostKey, hostId, epoch, workspaceId };
  const term = query.trim();
  const key = connected ? `${epoch}/${generation}` : null;

  const load = useCallback(() => {
    const input: RequestInput<"memory.search"> = {
      hostKey,
      hostId,
      epoch,
      workspaceId,
      limit: SHARED_MEMORY_LIMITS.results,
    };

    return polaris().request("memory.search", term === "" ? input : { ...input, query: term });
  }, [hostKey, hostId, epoch, workspaceId, term]);

  const { value, last } = useMemoryRead(key === null ? null : `${key}/${term}`, load, {
    delay: term === "" ? 0 : 200,
    retain: `${generation}/${term}`,
    onAccessDenied,
  });

  const pick = (id: LessonId | null) =>
    setSelection((current) => {
      if (id === null) return null;

      return current?.id === id ? current : { id, version: 0 };
    });

  const reload = (id: LessonId, forgotten = false) => {
    setGeneration((n) => n + 1);
    setSelection((current) => {
      if (current?.id !== id) return current;

      return forgotten ? null : { id, version: current.version + 1 };
    });
  };

  const picked = selection?.id ?? null;

  // A Retry reads this navigator's list, brief and lesson again, never the Host's setting.
  const retry = () => (selection === null ? setGeneration((n) => n + 1) : reload(selection.id));

  return (
    <SettingsWell rows={false} className="@container grid min-w-0">
      <div
        className={cn(
          "grid min-w-0 @min-[560px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
          !connected && "opacity-70"
        )}
      >
        <nav
          aria-label="Memory files"
          className="p-gap border-hairline min-w-0 border-b @min-[560px]:border-r @min-[560px]:border-b-0"
        >
          <ul>
            <FileRow
              name="MEMORY.md"
              note="Generated brief"
              selected={picked === null}
              pick={() => pick(null)}
              disabled={!connected}
            />
          </ul>
          <div className="p-gap gap-gap flex min-w-0 flex-wrap items-center">
            <input
              type="search"
              aria-label="Find lessons"
              placeholder="Find lessons"
              className={INPUT}
              value={query}
              maxLength={SHARED_MEMORY_LIMITS.query}
              disabled={!connected}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
            <SettingsSelect
              label="Sort lessons"
              value={sort}
              options={[
                { value: "recent", label: "Recently updated" },
                { value: "title", label: "Title A–Z" },
              ]}
              onChange={(next) => setSort(next === "title" ? "title" : "recent")}
            />
          </div>
          <ReadMessage
            reading={value}
            last={last}
            connected={connected}
            loading="Finding lessons…"
            retry={retry}
            render={(result) => (
              <FileGroups
                result={result}
                searching={term !== ""}
                sort={sort}
                picked={picked}
                pick={pick}
                workspaceId={workspaceId}
                disabled={!connected}
              />
            )}
          />
        </nav>
        {selection === null ? (
          <Preview
            generation={generation}
            target={target}
            keyForRead={key}
            connected={connected}
            retry={retry}
            onAccessDenied={onAccessDenied}
          />
        ) : (
          <LessonDetail
            generation={selection.version}
            key={selection.id}
            id={selection.id}
            target={target}
            hostLabel={host.label}
            keyForRead={connected ? `${epoch}/${selection.version}` : null}
            connected={connected}
            writable={writable}
            reload={() => reload(selection.id)}
            refresh={retry}
            changed={(forgotten) => reload(selection.id, forgotten)}
            onAccessDenied={onAccessDenied}
          />
        )}
      </div>
    </SettingsWell>
  );
};
