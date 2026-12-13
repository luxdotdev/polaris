/**
 * The checkout's Data Sources as every view reads them (03-5): a list that couldn't be read, with
 * no tab, with a Table tab, a SQL tab whose source isn't in the list, a list that failed after one
 * was read, and the Host offline before any list.
 */
import type { DataApi } from "../../data/api.ts";
import { openSqlTab, openTable } from "../../model/store.ts";
import type { AppState } from "../../../../store/store.ts";
import { fixtureDataApi } from "../fixtureApi.ts";
import { FIXTURE_SOURCES } from "../fixtures.ts";
import { DATA_HOST_KEY } from "../scene.ts";
import type { DataScene } from "./scene.ts";

/** The fixture's api, its sources watch ending with an error before any list. */
const unreadable = (): DataApi => ({
  ...fixtureDataApi(),
  watchSources: (_at, on) => {
    on.end?.({
      code: "Unavailable",
      message: "The checkout's data sources can't be read right now",
    });

    return () => undefined;
  },
});

/** A list read once, then a watch that fails: every view keeps the list and the sidebar says so. */
const failsAfterAList = (): DataApi => ({
  ...fixtureDataApi(),
  watchSources: (_at, on) => {
    on.next(FIXTURE_SOURCES);
    on.end?.({ code: "Unavailable", message: "The daemon stopped answering for this checkout" });

    return () => undefined;
  },
});

/** A sources watch that never answers, as while the Host is away. */
const silent = (): DataApi => ({ ...fixtureDataApi(), watchSources: () => () => undefined });

const offline = (base: AppState): AppState => ({
  ...base,
  hosts: base.hosts.map((h) =>
    h.key === DATA_HOST_KEY ? { ...h, status: { ...h.status, state: "offline" as const } } : h
  ),
});

export const SOURCES_SCENES = {
  "sources-failed": { api: unreadable },
  "sources-failed-table": {
    api: unreadable,
    play: (at) => openTable("app", { schema: "public", name: "invoices" }, at),
  },
  "sources-failed-after-list": { api: failsAfterAList },
  "sources-away-table": {
    api: silent,
    state: offline,
    play: (at) => openTable("app", { schema: "public", name: "invoices" }, at),
  },
  "sources-away-sql": {
    api: silent,
    state: offline,
    play: (at) => openSqlTab("select count(*) from invoices", "app", at),
  },
  "sql-unlisted": {
    play: (at) => openSqlTab("select count(*) from page_views", "warehouse-old", at),
  },
} satisfies Record<string, DataScene>;
