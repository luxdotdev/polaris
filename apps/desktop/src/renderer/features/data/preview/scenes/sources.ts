/**
 * The checkout's Data Sources as every view reads them (03-5): a list that couldn't be read, with
 * no tab, with a Table tab, and a SQL tab whose source isn't in the list.
 */
import type { DataApi } from "../../data/api.ts";
import { openSqlTab, openTable } from "../../model/store.ts";
import { fixtureDataApi } from "../fixtureApi.ts";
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

export const SOURCES_SCENES = {
  "sources-failed": { api: unreadable },
  "sources-failed-table": {
    api: unreadable,
    play: (at) => openTable("app", { schema: "public", name: "invoices" }, at),
  },
  "sql-unlisted": {
    play: (at) => openSqlTab("select count(*) from page_views", "warehouse-old", at),
  },
} satisfies Record<string, DataScene>;
