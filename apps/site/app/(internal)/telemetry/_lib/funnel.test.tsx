import { expect, test } from "bun:test";
import type { OnboardingFunnelRow } from "@polaris/telemetry/query";
import { renderToStaticMarkup } from "react-dom/server";
import { OnboardingView } from "../_components/views/adoption";
import { fixtureSources } from "./sources";
import { funnelView } from "./views";

const stepsOf = (rows: ReadonlyArray<OnboardingFunnelRow>) => {
  const sources = fixtureSources([]);

  return funnelView(
    { ...sources, query: { ...sources.query, onboardingFunnel: async () => rows } },
    { rangeDays: 30, origin: "live" }
  );
};

test("unordered rows become every onboarding step in order, each a share of the step before and of installs", async () => {
  const steps = await stepsOf([
    { milestone: "first-session", hosts: 2 },
    { milestone: "installed", hosts: 8 },
    { milestone: "first-workspace", hosts: 4 },
    { milestone: "first-host", hosts: 8 },
  ]);

  expect(steps.map((s) => [s.milestone, s.hosts, s.fromPrevious, s.fromStart])).toEqual([
    ["installed", 8, 1, 1],
    ["first-host", 8, 1, 1],
    ["first-workspace", 4, 0.5, 0.5],
    ["first-session", 2, 0.5, 0.25],
    ["first-turn-completed", 0, 0, 0],
    ["returned-second-day", 0, null, 0],
  ]);
});

test("a step larger than its base has no share, and its bar stays within the track", async () => {
  const steps = await stepsOf([
    { milestone: "first-workspace", hosts: 3 },
    { milestone: "installed", hosts: 1 },
    { milestone: "first-host", hosts: 1 },
  ]);

  expect(steps[2]).toMatchObject({ hosts: 3, fromPrevious: null, fromStart: null });

  const html = renderToStaticMarkup(<OnboardingView steps={steps} />);
  const widths = [...html.matchAll(/width:([\d.]+)%/g)].map((match) => Number(match[1]));

  expect(Math.max(...widths)).toBe(100);
  expect(html).not.toContain("300%");
});
