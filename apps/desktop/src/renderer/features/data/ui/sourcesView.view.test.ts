/** 03-5: the one Data Sources lookup and the views built on it, over every combination. */
import { forEveryCombination } from "@polaris/view-state/testing";
import { ResourceView } from "@polaris/view-state";
import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { SourceLookup, sourceLookupOf, type SourcesView } from "../data/hooks.tsx";
import type { DataTab } from "../model/tabs.ts";
import { FIXTURE_SOURCES } from "../preview/fixtures.ts";
import { BarView, barOf } from "./ConnectionBar.tsx";
import { NoTabView, noTabOf } from "./DataMode.tsx";

const ERROR = { code: "Unavailable", message: "can't be read" };

const APP = FIXTURE_SOURCES.filter((s) => s.name === "app");

/** Each view with what the test knows of it: the list a view may look in, and whether it failed. */
interface Case {
  readonly name: string;
  readonly view: SourcesView;
  readonly list: ReadonlyArray<{ readonly name: string }> | null;
  readonly failed: boolean;
}

const VIEWS: ReadonlyArray<Case> = [
  { name: "loading", view: ResourceView.Loading(), list: null, failed: false },
  { name: "ready", view: ResourceView.Ready({ value: APP }), list: APP, failed: false },
  { name: "ready, none", view: ResourceView.Ready({ value: [] }), list: [], failed: false },
  { name: "ended clean", view: ResourceView.Empty(), list: [], failed: false },
  {
    name: "failed first",
    view: ResourceView.Failed({ error: ERROR, last: Option.none() }),
    list: null,
    failed: true,
  },
  {
    name: "failed after a list",
    view: ResourceView.Failed({ error: ERROR, last: Option.some(APP) }),
    list: APP,
    failed: true,
  },
  {
    name: "away, nothing read",
    view: ResourceView.Away({ connection: "offline", last: Option.none() }),
    list: null,
    failed: false,
  },
  {
    name: "away with a list",
    view: ResourceView.Away({ connection: "reconnecting", last: Option.some(APP) }),
    list: APP,
    failed: false,
  },
];

const table = (sourceId: string): DataTab => ({
  kind: "table",
  id: `t-${sourceId}`,
  sourceId,
  table: "invoices",
  ref: { schema: "public", name: "invoices" },
});

const sql = (sourceId: string): DataTab => ({
  kind: "sql",
  id: `q-${sourceId}`,
  sourceId,
  sql: "select 1",
  params: [],
  title: "Query 1",
});

const domains = {
  view: VIEWS,
  active: [null, table("app"), table("gone"), sql("app"), sql("")],
  sqlSource: [null, "app", "gone", ""],
};

/** The name the bar looks up: a SQL tab's pick, else the tab's source, else the first listed. */
const wanted = (c: Case, active: DataTab | null, sqlSource: string | null) =>
  active === null ? (c.list?.[0]?.name ?? "") : (sqlSource ?? active.sourceId);

describe("sourceLookupOf (03-5)", () => {
  test("Listed exactly when a list was read and has the name; Unlisted exactly when none could be", () => {
    forEveryCombination({ view: VIEWS, name: ["app", "gone", ""] }, ({ view: c, name }) => {
      const lookup = sourceLookupOf(c.view, name);

      expect(SourceLookup.$is("Listed")(lookup)).toBe(
        c.list?.some((s) => s.name === name) === true
      );
      expect(SourceLookup.$is("Unlisted")(lookup)).toBe(c.list === null && c.failed);
      expect(SourceLookup.$is("Gone")(lookup)).toBe(
        c.list !== null && name !== "" && !c.list.some((s) => s.name === name)
      );
    });
  });
});

describe("barOf (03-5)", () => {
  test("it says the list couldn't be read exactly when none was and the watch failed", () => {
    forEveryCombination(domains, ({ view: c, active, sqlSource }) => {
      expect(BarView.$is("Failed")(barOf(c.view, active, sqlSource))).toBe(
        c.list === null && c.failed
      );
    });
  });

  test("it shows a source exactly when the name it looks for is listed, and only that one", () => {
    forEveryCombination(domains, ({ view: c, active, sqlSource }) => {
      const bar = barOf(c.view, active, sqlSource);
      const name = wanted(c, active, sqlSource);

      expect(BarView.$is("Shown")(bar)).toBe(c.list?.some((s) => s.name === name) === true);

      if (BarView.$is("Shown")(bar)) expect(bar.source.name).toBe(name);
    });
  });

  test("it says a tab's source is gone exactly when a list was read without it", () => {
    forEveryCombination(domains, ({ view: c, active, sqlSource }) => {
      const name = wanted(c, active, sqlSource);

      expect(BarView.$is("Gone")(barOf(c.view, active, sqlSource))).toBe(
        active !== null && c.list !== null && !c.list.some((s) => s.name === name)
      );
    });
  });
});

describe("noTabOf (03-5)", () => {
  test("New SQL tab exactly when a source is listed; why not exactly when the list couldn't be read", () => {
    forEveryCombination({ view: VIEWS }, ({ view: c }) => {
      const shown = noTabOf(c.view);

      expect(NoTabView.$is("Offer")(shown)).toBe((c.list?.length ?? 0) > 0);
      expect(NoTabView.$is("Failed")(shown)).toBe(c.list === null && c.failed);
    });
  });
});
