/** Exhaustive enumeration of Exposure's workbench view across feed, Host and snapshot states. */
import type { ExposureRoute, ExposureService, ExposureSnapshot } from "@polaris/protocol";
import { type AwayState, feedEnd, feedStart, feedValue, resourceOf } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Option } from "effect";
import { expect, test } from "bun:test";
import type { IpcError } from "../../../../shared/api.ts";
import {
  exposureErrorFact,
  exposureViewOf,
  ExposureWorkbenchView,
  sidebarOf,
  type TaggedSnapshot,
} from "./view.ts";

const ROUTE: ExposureRoute = {
  method: "GET",
  path: "/health",
  handler: { file: "src/app.ts", line: 12 },
  signIn: "public",
  reason: "No sign-in middleware",
  probe: null,
};

const makeService = (routes: boolean, origin: boolean): ExposureService => ({
  id: "apps/api",
  name: "api",
  kind: "api",
  frameworks: ["hono"],
  dockerfile: null,
  origin: origin ? "http://localhost:4000" : null,
  originSource: origin ? "inferred" : null,
  originVariable: "API_ORIGIN",
  probedAt: null,
  incomplete: [],
  routes: routes ? [ROUTE] : [],
});

const makeSnapshot = (
  services: "none" | "empty-routes" | "with-routes",
  origin: boolean
): ExposureSnapshot => ({
  scannedAt: 1_700_000_000_000,
  listingTruncated: false,
  services: services === "none" ? [] : [makeService(services === "with-routes", origin)],
});

const ERROR: IpcError = { code: "Internal", message: "Watch failed" };

const checkAway = (view: ExposureWorkbenchView, connection: AwayState, hasSnapshot: boolean) => {
  if (!hasSnapshot) {
    expect(view).toEqual(ExposureWorkbenchView.AwayEmpty({ connection }));

    return;
  }

  ExposureWorkbenchView.$match(view, {
    Loading: () => {
      throw new Error("unreachable");
    },
    AwayEmpty: () => {
      throw new Error("unreachable");
    },
    Failed: () => {
      throw new Error("unreachable");
    },
    NoServices: ({ away }) => expect(Option.getOrNull(away)).toBe(connection),
    NoRoutes: ({ away }) => expect(Option.getOrNull(away)).toBe(connection),
    Routes: ({ away, canProbe }) => {
      expect(Option.getOrNull(away)).toBe(connection);
      expect(canProbe).toBe(false);
    },
  });
};

const checkConnected = (
  view: ExposureWorkbenchView,
  input: {
    readonly hasSnapshot: boolean;
    readonly envMatches: boolean;
    readonly end: "open" | "clean" | "error";
    readonly services: "none" | "empty-routes" | "with-routes";
    readonly hasOrigin: boolean;
  }
) => {
  if (input.end === "error") {
    expect(ExposureWorkbenchView.$is("Failed")(view)).toBe(true);
    expect(sidebarOf(view).snapshot !== null).toBe(input.hasSnapshot);

    return;
  }

  if (!input.hasSnapshot) {
    expect(view._tag).toBe(input.end === "clean" ? "NoServices" : "Loading");

    return;
  }

  if (input.services === "none") {
    expect(ExposureWorkbenchView.$is("NoServices")(view)).toBe(true);

    return;
  }

  if (input.services === "empty-routes") {
    expect(ExposureWorkbenchView.$is("NoRoutes")(view)).toBe(true);

    return;
  }

  expect(ExposureWorkbenchView.$is("Routes")(view)).toBe(true);

  if (ExposureWorkbenchView.$is("Routes")(view)) {
    expect(view.current).toBe(input.envMatches);
    expect(view.canProbe).toBe(input.envMatches && input.hasOrigin);
  }
};

test("exposureViewOf covers every combination of Host, feed, environment and snapshot", () => {
  const checked = forEveryCombination(
    {
      connection: ["connected", "reconnecting", "needs-attention", "offline"],
      hasSnapshot: [false, true],
      envMatches: [false, true],
      end: ["open", "clean", "error"],
      services: ["none", "empty-routes", "with-routes"],
      hasOrigin: [false, true],
    },
    (input) => {
      let feed = feedStart<TaggedSnapshot, IpcError>();

      if (input.hasSnapshot) {
        feed = feedValue(feed, {
          value: makeSnapshot(input.services, input.hasOrigin),
          environment: input.envMatches ? "staging" : null,
        });
      }

      if (input.end === "clean") feed = feedEnd(feed, null);
      else if (input.end === "error") feed = feedEnd(feed, ERROR);

      const resource = resourceOf(feed, input.connection, {
        isEmpty: (s) => s.value.services.length === 0,
      });

      const view = exposureViewOf({
        resource,
        environment: "staging",
        selectedServiceId: null,
      });

      if (input.connection !== "connected") checkAway(view, input.connection, input.hasSnapshot);
      else checkConnected(view, input);
    }
  );

  expect(checked).toBe(288);
});

test("exposureErrorFact only tells the user to update the daemon for Unsupported", () => {
  expect(exposureErrorFact({ code: "Unsupported", message: "Old daemon" })).toBe(
    "Update the daemon in Settings → Hosts to map this checkout"
  );
  expect(
    exposureErrorFact({ code: "BadEnv", message: "Bad env", fix: "Check http-client.env.json" })
  ).toBe("Check http-client.env.json");
  expect(exposureErrorFact({ code: "Disconnected", message: "Closed" })).toBe("Disconnected");
});
