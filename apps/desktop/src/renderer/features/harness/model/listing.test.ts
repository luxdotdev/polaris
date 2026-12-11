import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { NO_MODELS } from "../listings.ts";
import { ModelsView, modelsViewOf } from "./listing.ts";

const LAST = { ...NO_MODELS, loading: false };

test("the Models list shows one line for one state (06-11)", () => {
  forEveryCombination(
    {
      blocked: [undefined, "A Turn is running"],
      asked: [false, true],
      last: [null, LAST],
      error: [null, "No answer"],
      asking: [false, true],
    },
    ({ blocked, asked, last, error, asking }) => {
      const entry = asked ? { last, error, asking, latest: null } : undefined;
      const view = modelsViewOf({ blocked, entry });
      const tag = view._tag;
      const free = blocked === undefined;

      expect(tag === "Blocked").toBe(!free);
      expect(tag === "Listed").toBe(free && asked && last !== null);
      expect(tag === "Failed").toBe(free && asked && last === null && !asking && error !== null);
      expect(tag === "Loading").toBe(
        free && (!asked || (last === null && (asking || error === null)))
      );

      // An error never shows while it's being asked again.
      if (ModelsView.$is("Listed")(view)) expect(view.error).toBe(asking ? null : error);
    }
  );
});
