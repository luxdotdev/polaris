import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { NO_MODELS } from "../listings.ts";
import { ModelsView, modelsViewOf } from "./listing.ts";
import type { ModelData } from "./models.ts";

const MODEL: ModelData = {
  id: "gpt-6.2-sol",
  name: "GPT 6.2 Sol",
  description: null,
  efforts: [],
  defaultEffort: null,
  isDefault: true,
  security: false,
  gate: null,
};

const LAST = { ...NO_MODELS, models: [MODEL], loading: false };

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
      const entry = asked ? { last, error, asking } : undefined;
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
      if (ModelsView.$is("Listed")(view))
        expect(view).toEqual(
          ModelsView.Listed({ models: [MODEL], refreshing: asking, error: asking ? null : error })
        );

      if (ModelsView.$is("Blocked")(view)) expect(view.reason).toBe("A Turn is running");

      if (ModelsView.$is("Failed")(view)) expect(view.error).toBe("No answer");
    }
  );
});
