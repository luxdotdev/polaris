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

const makeService = (id: string, routes: boolean, origin: boolean): ExposureService => ({
  id,
  name: id.split("/")[1] ?? id,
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

type Services = "none" | "empty-routes" | "with-routes";

const makeSnapshot = (services: Services, origin: boolean): ExposureSnapshot => ({
  scannedAt: 1_700_000_000_000,
  listingTruncated: false,
  services:
    services === "none"
      ? []
      : ["apps/api", "apps/web"].map((id) => makeService(id, services === "with-routes", origin)),
});

const ERROR: IpcError = { code: "Internal", message: "Watch failed" };

interface Input {
  readonly connection: "connected" | AwayState | undefined;
  readonly hasSnapshot: boolean;
  readonly envMatches: boolean;
  readonly chosen: string | null;
  readonly end: "open" | "clean" | "error";
  readonly error: "Internal" | "Unsupported";
  readonly services: Services;
  readonly hasOrigin: boolean;
  readonly selected: string | null;
}

/** The Service a snapshot shows: the selected one while it exists, else the first. */
const expectedService = (selected: string | null) =>
  selected === "apps/web" ? "apps/web" : "apps/api";

const checkShown = (view: ExposureWorkbenchView, input: Input) => {
  const sidebar = sidebarOf(view);

  if (sidebar.snapshot === null || input.services === "none") return;

  // Every arm that shows a Service shows the chosen one and says whether it is current.
  expect(sidebar.selected?.id).toBe(expectedService(input.selected));
  expect(sidebar.current).toBe(input.envMatches);
};

const checkAway = (view: ExposureWorkbenchView, connection: AwayState, input: Input) => {
  if (!input.hasSnapshot) {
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

const checkFailed = (view: ExposureWorkbenchView, input: Input) => {
  if (!ExposureWorkbenchView.$is("Failed")(view))
    throw new Error(`expected Failed, got ${view._tag}`);

  expect(view.sidebar.snapshot !== null).toBe(input.hasSnapshot);
  // A way out even with nothing kept: retry, and back to no environment once one is chosen.
  expect(view.canRetry).toBe(input.error !== "Unsupported");
  expect(view.canClearEnvironment).toBe(input.chosen !== null);
};

const checkConnected = (view: ExposureWorkbenchView, input: Input) => {
  if (input.end === "error") return checkFailed(view, input);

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

  if (ExposureWorkbenchView.$is("Routes")(view))
    expect(view.canProbe).toBe(input.envMatches && input.hasOrigin);
};

test("exposureViewOf covers every combination of Host, feed, environment, selection and snapshot", () => {
  const checked = forEveryCombination(
    {
      connection: ["connected", "reconnecting", "needs-attention", "offline", undefined],
      hasSnapshot: [false, true],
      envMatches: [false, true],
      chosen: [null, "staging"],
      end: ["open", "clean", "error"],
      error: ["Internal", "Unsupported"],
      services: ["none", "empty-routes", "with-routes"],
      hasOrigin: [false, true],
      selected: [null, "apps/web", "apps/gone"],
    },
    (input: Input) => {
      let feed = feedStart<TaggedSnapshot, IpcError>();
      const other = input.chosen === null ? "staging" : null;

      if (input.hasSnapshot) {
        feed = feedValue(feed, {
          value: makeSnapshot(input.services, input.hasOrigin),
          environment: input.envMatches ? input.chosen : other,
        });
      }

      if (input.end === "clean") feed = feedEnd(feed, null);
      else if (input.end === "error") feed = feedEnd(feed, { ...ERROR, code: input.error });

      const resource = resourceOf(feed, input.connection, {
        isEmpty: (s) => s.value.services.length === 0,
      });

      const view = exposureViewOf({
        resource,
        environment: input.chosen,
        selectedServiceId: input.selected,
      });

      if (input.connection === "connected") checkConnected(view, input);
      else checkAway(view, input.connection ?? "offline", input);

      checkShown(view, input);
    }
  );

  expect(checked).toBe(4320);
});

test("exposureErrorFact tells the user to update the daemon only for Unsupported, never shows a raw code", () => {
  expect(exposureErrorFact({ code: "Unsupported", message: "Old daemon" })).toBe(
    "Update the daemon in Settings → Hosts to map this checkout"
  );
  expect(
    exposureErrorFact({ code: "BadEnv", message: "Bad env", fix: "Check http-client.env.json" })
  ).toBe("Check http-client.env.json");

  for (const code of ["Disconnected", "Internal"])
    expect(exposureErrorFact({ code, message: "Closed" })).toBe(
      "Polaris couldn’t map this checkout’s services. Retry to map them again."
    );
});
