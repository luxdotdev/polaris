/** 03-5: the Send pane's Data actions read the one Data Sources view, failures and Away too. */
import { ResourceView } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import type { SourcesView } from "../../../data/data/hooks.tsx";
import { FIXTURE_SOURCES } from "../../../data/preview/fixtures.ts";
import { NO_MATCH, READING, SendSource, sendSourceOf } from "./sendSource.ts";

const ERROR = { code: "Unavailable", message: "can't be read" };

const APP = FIXTURE_SOURCES.filter((s) => s.name === "app");

interface Case {
  readonly view: SourcesView;
  /** The list a view may look in, and the line it says when it has none. */
  readonly list: typeof APP | null;
  readonly unread: string;
}

const VIEWS: ReadonlyArray<Case> = [
  { view: ResourceView.Loading(), list: null, unread: READING },
  { view: ResourceView.Ready({ value: APP }), list: APP, unread: "" },
  { view: ResourceView.Empty(), list: [], unread: "" },
  {
    view: ResourceView.Failed({ error: ERROR, last: Option.none() }),
    list: null,
    unread: `Couldn't load data sources: ${ERROR.message}`,
  },
  { view: ResourceView.Failed({ error: ERROR, last: Option.some(APP) }), list: APP, unread: "" },
  {
    view: ResourceView.Away({ connection: "offline", last: Option.none() }),
    list: null,
    unread: "Host offline",
  },
  {
    view: ResourceView.Away({ connection: "reconnecting", last: Option.none() }),
    list: null,
    unread: "Reconnecting to the host…",
  },
  {
    view: ResourceView.Away({ connection: "needs-attention", last: Option.some(APP) }),
    list: APP,
    unread: "",
  },
];

describe("sendSourceOf (03-5)", () => {
  test("Found exactly when a list was read and holds the span's source; else the line says why", () => {
    forEveryCombination({ c: VIEWS, wants: ["app", "ghost"] }, ({ c, wants }) => {
      const shown = sendSourceOf(c.view, (list) => list.find((s) => s.name === wants) ?? null);
      const found = c.list?.find((s) => s.name === wants);

      if (found !== undefined) expect(shown).toEqual(SendSource.Found({ source: found }));
      else
        expect(shown).toEqual(SendSource.Missing({ line: c.list === null ? c.unread : NO_MATCH }));
    });
  });
});
