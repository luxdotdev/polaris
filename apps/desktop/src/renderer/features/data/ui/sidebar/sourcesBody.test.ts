/** 03-5: the sidebar's Sources list over every Data Sources view, both ways. */
import { ResourceView } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Option } from "effect";
import type { SourcesView } from "../../data/hooks.tsx";
import { FIXTURE_SOURCES } from "../../preview/fixtures.ts";
import { SourcesBody, sourcesBodyOf } from "./sourcesBody.ts";

const ERROR = { code: "Unavailable", message: "can't be read" };

const LISTS = [Option.none(), Option.some([]), Option.some(FIXTURE_SOURCES)] as const;

const views = (last: (typeof LISTS)[number]): ReadonlyArray<SourcesView> => [
  ...Option.match(last, {
    onNone: () => [ResourceView.Loading()],
    onSome: (value) =>
      value.length === 0 ? [ResourceView.Empty()] : [ResourceView.Ready({ value })],
  }),
  ResourceView.Failed({ error: ERROR, last }),
  ResourceView.Away({ connection: "offline", last }),
];

test("the last list read always shows; a failure says so over it, and Away never reads as Looking", () => {
  forEveryCombination({ last: LISTS }, ({ last }) => {
    for (const view of views(last)) {
      const failed = ResourceView.$is("Failed")(view);
      const away = ResourceView.$is("Away")(view);

      const expected = Option.match(last, {
        onNone: () => {
          if (failed) return SourcesBody.Failed({ message: ERROR.message });

          return away ? SourcesBody.Away({ connection: "offline" }) : SourcesBody.Looking();
        },
        onSome: (sources) =>
          sources.length === 0
            ? SourcesBody.None()
            : SourcesBody.Listed({ sources, problem: failed ? ERROR.message : null }),
      });

      expect(sourcesBodyOf(view)).toEqual(expected);
    }
  });
});
