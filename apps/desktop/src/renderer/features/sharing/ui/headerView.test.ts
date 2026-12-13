import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Option } from "effect";
import { headerShareOf, HeaderShareView } from "./headerView.ts";

const DOMAINS = {
  own: [true, false],
  shared: [true, false],
  role: [undefined, "contributor", "commenter"] as const,
};

test("14-6: Share shows exactly on a Host of yours that nobody shared with you", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(HeaderShareView.$is("Owner")(headerShareOf(input))).toBe(input.own && !input.shared);
  });
});

test("14-6: a shared Host shows the role exactly when the feed names it, never Share", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = headerShareOf(input);

    const role = HeaderShareView.$is("Teammate")(view)
      ? Option.getOrUndefined(view.role)
      : undefined;

    expect(HeaderShareView.$is("Teammate")(view)).toBe(input.shared);
    expect(role).toBe(input.shared ? input.role : undefined);
  });
});
