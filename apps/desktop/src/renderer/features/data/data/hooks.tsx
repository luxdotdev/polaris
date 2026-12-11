/**
 * The hooks Data's views read through, over whichever `DataApi` the nearest `DataLayer`
 * provides: the live IPC one by default, fixtures in previews and tests.
 */
import type { DataSource, QueryLogEntry, SchemaTree, TableDetail } from "@polaris/protocol";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AwayState,
  type FeedState,
  feedEnd,
  feedReopen,
  feedStart,
  feedValue,
  ResourceView,
  resourceOf,
} from "@polaris/view-state";
import { Data, Option } from "effect";
import { useApp } from "../../../shell/hooks.ts";
import { useHostDeveloperMode } from "../../settings/hostDeveloperModes.ts";
import {
  daemonSwitchShown,
  setDaemonSwitch,
  shownSources,
  useDaemonSwitch,
} from "../model/daemon.ts";
import type { IpcError } from "../../../../shared/api.ts";
import { markListed, useSourcesGeneration } from "../model/refresh.ts";
import { type DataSessionKey, dataSessionKey } from "../model/store.ts";
import {
  type DataApi,
  type DescribeInput,
  liveDataApi,
  type Snapshots,
  type TableChange,
  type TraceOf,
} from "./api.ts";

const ApiContext = createContext<DataApi>(liveDataApi);

export const DataLayer = ({ api, children }: { api: DataApi; children: ReactNode }) => (
  <ApiContext.Provider value={api}>{children}</ApiContext.Provider>
);

/** For actions (Run, re-run): the api the views read through. */
export const useDataApi = () => useContext(ApiContext);

export type Loaded<A> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: A }
  | { readonly status: "failed"; readonly error: IpcError };

const LOADING = { status: "loading" } as const;

type Feed<A> = FeedState<ReadonlyArray<A>, IpcError>;

interface Watched<A> {
  readonly key: string;
  readonly generation: number;
  readonly feed: Feed<A>;
}

/** Another session's watch starts empty; a new generation of the same one keeps what it had. */
const feedFor = <A,>(watched: Watched<A>, key: string, generation: number): Feed<A> => {
  if (watched.key !== key) return feedStart();

  return watched.generation === generation ? watched.feed : feedReopen(watched.feed);
};

/**
 * One watch folded into a feed: a new `generation` re-subscribes and keeps the last snapshot
 * until the fresh one arrives; `enabled` false subscribes to nothing.
 */
const useFeed = <A,>(
  at: DataSessionKey,
  watch: (api: DataApi) => (at: DataSessionKey, on: Snapshots<A>) => () => void,
  generation = 0,
  onListed?: (at: DataSessionKey, generation: number) => void,
  enabled = true
): Feed<A> => {
  const api = useDataApi();
  const { hostKey, sessionId } = at;
  const key = dataSessionKey({ hostKey, sessionId });

  const [watched, setWatched] = useState<Watched<A>>(() => ({
    key,
    generation,
    feed: feedStart(),
  }));

  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;

    const step = (next: (feed: Feed<A>) => Feed<A>) =>
      setWatched((w) => ({ key, generation, feed: next(feedFor(w, key, generation)) }));

    step((feed) => feed);

    const stop = watch(api)(
      { hostKey, sessionId },
      {
        next: (value) => {
          if (!live) return;
          step((feed) => feedValue(feed, value));
          onListed?.({ hostKey, sessionId }, generation);
        },
        end: (error) => {
          if (live) step((feed) => feedEnd(feed, error));
        },
      }
    );

    return () => {
      live = false;
      stop();
    };
  }, [api, watch, key, hostKey, sessionId, generation, onListed, enabled]);

  return useMemo(() => feedFor(watched, key, generation), [watched, key, generation]);
};

/** A feed as a list: the last snapshot until it ends with an error. */
const loadedOf = <A,>(feed: Feed<A>): Loaded<ReadonlyArray<A>> => {
  const error = Option.flatten(feed.end);

  if (Option.isSome(error)) return { status: "failed", error: error.value };

  return Option.isSome(feed.value) ? { status: "ready", value: feed.value.value } : LOADING;
};

const useWatch = <A,>(
  at: DataSessionKey,
  watch: (api: DataApi) => (at: DataSessionKey, on: Snapshots<A>) => () => void,
  enabled = true
): Loaded<ReadonlyArray<A>> => {
  const feed = useFeed(at, watch, 0, undefined, enabled);

  return useMemo(() => loadedOf(feed), [feed]);
};

const sources = (api: DataApi) => api.watchSources;

const queryLog = (api: DataApi) => api.watchQueryLog;

/** The checkout's Data Sources as Data shows them, with the Host's Connection State (03-5). */
export type SourcesView = ResourceView<ReadonlyArray<DataSource>, IpcError>;

/** The list to look in: the current one, else the last one read; null when none was. */
export const sourcesIn = (view: SourcesView): ReadonlyArray<DataSource> | null =>
  ResourceView.$match(view, {
    Loading: () => null,
    Ready: ({ value }) => value,
    Empty: () => [],
    Failed: ({ last }) => Option.getOrNull(last),
    Away: ({ last }) => Option.getOrNull(last),
  });

export type SourceLookup = Data.TaggedEnum<{
  /** No list read yet. */
  Looking: Record<never, never>;
  /** The list couldn't be read, and none was before. */
  Unlisted: { readonly error: IpcError };
  /** The Host is away and no list was read: nothing is being looked for until it's back. */
  Away: { readonly connection: AwayState };
  /** No source chosen (a SQL tab's empty pick). */
  Unchosen: Record<never, never>;
  Listed: { readonly source: DataSource };
  /** The list is read and has no source by this name. */
  Gone: { readonly name: string };
}>;

export const SourceLookup = Data.taggedEnum<SourceLookup>();

/** What a tab's source name finds: every view of Data decides from this one lookup. */
export const sourceLookupOf = (view: SourcesView, name: string): SourceLookup => {
  const list = sourcesIn(view);

  if (list === null && ResourceView.$is("Failed")(view))
    return SourceLookup.Unlisted({ error: view.error });

  if (list === null && ResourceView.$is("Away")(view))
    return SourceLookup.Away({ connection: view.connection });

  if (name === "") return SourceLookup.Unchosen();

  if (list === null) return SourceLookup.Looking();
  const source = list.find((s) => s.name === name);

  return source === undefined ? SourceLookup.Gone({ name }) : SourceLookup.Listed({ source });
};

/** As the sidebar reports it: a failure says so even over the last list, which other views keep. */
const reportedOf = (view: SourcesView): Loaded<ReadonlyArray<DataSource>> =>
  ResourceView.$is("Failed")(view) ? { status: "failed", error: view.error } : listedOf(view);

/** As a list: the last one read stays through a failure or the Host going away. */
const listedOf = (view: SourcesView): Loaded<ReadonlyArray<DataSource>> => {
  const list = sourcesIn(view);

  if (list !== null) return { status: "ready", value: list };

  return ResourceView.$is("Failed")(view) ? { status: "failed", error: view.error } : LOADING;
};

export interface DataSourcesView {
  /** As the sidebar shows them: loading, the list, or why it couldn't be read. */
  readonly sources: Loaded<ReadonlyArray<DataSource>>;
  readonly view: SourcesView;
  /** The Polaris switch for Daemon Sources, where it shows. */
  readonly polaris?: { readonly on: boolean; readonly set: (on: boolean) => void };
}

/** The checkout's Data Sources as Data shows them, live, and the Polaris switch if it shows. */
export const useDataSourcesView = (at: DataSessionKey): DataSourcesView => {
  const feed = useFeed(at, sources, useSourcesGeneration(at), markListed);
  const mode = useHostDeveloperMode(at.hostKey);
  const on = useDaemonSwitch(at.hostKey);
  const { hostKey } = at;
  const connection = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.status.state);

  return useMemo(() => {
    const shown = Option.match(feed.value, {
      onNone: () => false,
      onSome: (listed) => daemonSwitchShown(listed, mode),
    });

    const value = Option.map(feed.value, (listed) => shownSources(listed, shown, on));
    const view = resourceOf({ ...feed, value }, connection);
    const read = { sources: reportedOf(view), view };

    if (!shown) return read;

    return { ...read, polaris: { on, set: (next: boolean) => setDaemonSwitch(hostKey, next) } };
  }, [feed, mode, on, hostKey, connection]);
};

/** The checkout's Data Sources, live, the last list kept through a failure; `refreshSources` re-lists them. */
export const useDataSources = (at: DataSessionKey): Loaded<ReadonlyArray<DataSource>> => {
  const { view } = useDataSourcesView(at);

  return useMemo(() => listedOf(view), [view]);
};

/** The checkout's Query Log, newest last, live; nothing is watched while `enabled` is false. */
export const useQueryLog = (
  at: DataSessionKey,
  enabled = true
): Loaded<ReadonlyArray<QueryLogEntry>> => useWatch(at, queryLog, enabled);

const tableChanges = (api: DataApi) => api.watchTableChanges;

/** Tables agents added or changed this Turn, live. */
export const useTableChanges = (at: DataSessionKey): Loaded<ReadonlyArray<TableChange>> =>
  useWatch(at, tableChanges);

/**
 * A Data Source's schema tree, or one table's detail when `table` is given. A new `generation`
 * reads it again and keeps the last answer until the fresh one arrives; another input reads loading.
 */
export const useDescribe = (
  at: DataSessionKey,
  input: DescribeInput | null,
  generation: string | number = 0,
  trace?: TraceOf
): Loaded<SchemaTree | TableDetail> => {
  const api = useDataApi();
  const { hostKey, sessionId } = at;
  const source = input?.source;
  const table = input?.table;
  const sample = input?.sample;
  const key = [hostKey, sessionId, source, table, sample].join("\u0000");
  const [state, setState] = useState<Described>({ key: null, loaded: LOADING });
  const traceOf = useRef(trace);

  traceOf.current = trace;

  useEffect(() => {
    if (source === undefined) return;
    let live = true;
    const context = traceOf.current?.();
    const options = context === undefined ? undefined : { trace: context };

    void api.describe({ hostKey, sessionId }, { source, table, sample }, options).then((result) => {
      if (!live) return;
      setState({
        key,
        loaded: result.ok
          ? { status: "ready", value: result.value }
          : { status: "failed", error: result.error },
      });
    });

    return () => {
      live = false;
    };
  }, [api, key, hostKey, sessionId, source, table, sample, generation]);

  // An answer for another input (the tab before a switch) never shows, not even for one render.
  return source === undefined || state.key !== key ? LOADING : state.loaded;
};

interface Described {
  readonly key: string | null;
  readonly loaded: Loaded<SchemaTree | TableDetail>;
}
