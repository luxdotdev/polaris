/** Exhaustive enumeration of Vulnerabilities' workbench and detail-pane views (15-7). */
import { VulnerabilityId } from "@polaris/protocol";
import { type AwayState, feedEnd, feedStart, feedValue, resourceOf } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { Option } from "effect";
import { expect, test } from "bun:test";
import type { IpcError } from "../../../../shared/api.ts";
import { fixtureSweeps, fixtureVulnerabilities } from "../preview/records.ts";
import { EMPTY_BOOK, type VulnerabilityBook } from "./feed.ts";
import {
  BOOK_SCOPES,
  type BookScope,
  bookOf,
  detailPaneOf,
  isNarrowed,
  DetailPaneView,
  isBookEmpty,
  sidebarOf,
  vulnerabilitiesErrorFact,
  vulnerabilitiesViewOf,
  VulnerabilitiesWorkbenchView,
} from "./view.ts";

const RECORDED_BOOK: VulnerabilityBook = {
  ...EMPTY_BOOK,
  vulnerabilities: fixtureVulnerabilities(1_700_000_000_000).slice(0, 1),
  sweeps: fixtureSweeps(1_700_000_000_000).slice(0, 1),
};

/** Part 0 of a parted snapshot that held nothing; more parts are coming. */
const WAITING_BOOK: VulnerabilityBook = { ...EMPTY_BOOK, partsRemaining: 2 };

const SAMPLE_RECORD = RECORDED_BOOK.vulnerabilities[0]!;

const ERROR: IpcError = { code: "Internal", message: "Watch failed" };

type BookKind = "none" | "waiting" | "empty" | "recorded";

const checkAway = (
  view: VulnerabilitiesWorkbenchView,
  connection: AwayState,
  bookKind: BookKind,
  scope: BookScope
) => {
  if (bookKind === "none" || bookKind === "waiting") {
    expect(view).toEqual(VulnerabilitiesWorkbenchView.AwayEmpty({ connection }));
    expect(sidebarOf(view)).toEqual({ book: null, recorded: false, canAct: false });

    return;
  }

  VulnerabilitiesWorkbenchView.$match(view, {
    Loading: () => {
      throw new Error("unreachable");
    },
    AwayEmpty: () => {
      throw new Error("unreachable");
    },
    FailedEmpty: () => {
      throw new Error("unreachable");
    },
    Empty: ({ away, error }) => {
      expect([bookKind, isNarrowed(scope)]).toEqual(["empty", false]);
      expect(Option.getOrNull(away)).toBe(connection);
      expect(Option.isNone(error)).toBe(true);
    },
    EmptyBook: ({ away, scope: shown }) => {
      expect([bookKind, isNarrowed(scope), shown]).toEqual(["empty", true, scope]);
      expect(Option.getOrNull(away)).toBe(connection);
    },
    Tab: ({ away, error }) => {
      expect(bookKind).toBe("recorded");
      expect(Option.getOrNull(away)).toBe(connection);
      expect(Option.isNone(error)).toBe(true);
    },
  });

  // Nothing can reach an away Host: no dismiss, reopen or new sweep is offered.
  expect(sidebarOf(view).canAct).toBe(false);
};

const checkConnected = (
  view: VulnerabilitiesWorkbenchView,
  input: {
    readonly bookKind: BookKind;
    readonly end: "open" | "clean" | "error";
    readonly tab: "vulnerabilities" | "sweeps";
    readonly scope: BookScope;
  }
) => {
  // A selected book or Loop that holds nothing never offers the Workspace's first sweep.
  const empty = isNarrowed(input.scope) ? "EmptyBook" : "Empty";

  // An empty first part with more to come reads as loading, never as an empty book.
  if (input.bookKind === "waiting") {
    if (input.end === "error")
      expect(view).toEqual(
        VulnerabilitiesWorkbenchView.FailedEmpty({ error: ERROR, scope: input.scope })
      );
    else expect(VulnerabilitiesWorkbenchView.$is("Loading")(view)).toBe(true);

    return;
  }

  if (input.bookKind === "none") {
    if (input.end === "error")
      expect(view).toEqual(
        VulnerabilitiesWorkbenchView.FailedEmpty({ error: ERROR, scope: input.scope })
      );
    else if (input.end === "clean") expect(view._tag).toBe(empty);
    else expect(VulnerabilitiesWorkbenchView.$is("Loading")(view)).toBe(true);

    return;
  }

  if (input.bookKind === "empty") {
    expect(view._tag).toBe(empty);
    expect(sidebarOf(view)).toEqual({ book: EMPTY_BOOK, recorded: false, canAct: true });

    if (VulnerabilitiesWorkbenchView.$is("Empty")(view)) {
      expect(Option.isNone(view.away)).toBe(true);
      expect(Option.isSome(view.error)).toBe(input.end === "error");
      expect(view.canAct).toBe(true);
    }

    return;
  }

  // A recorded book stays mounted even if the watch later fails while connected.
  expect(VulnerabilitiesWorkbenchView.$is("Tab")(view)).toBe(true);

  if (VulnerabilitiesWorkbenchView.$is("Tab")(view)) {
    expect(view.tab).toBe(input.tab);
    expect(Option.isNone(view.away)).toBe(true);
    expect(Option.isSome(view.error)).toBe(input.end === "error");
    // A failed watch on a connected Host still lets changes through.
    expect(view.canAct).toBe(true);
  }
};

test("vulnerabilitiesViewOf covers every combination of Host, feed, book, tab and selection", () => {
  const checked = forEveryCombination(
    {
      connection: ["connected", "reconnecting", "needs-attention", "offline", undefined],
      bookKind: ["none", "waiting", "empty", "recorded"],
      end: ["open", "clean", "error"],
      tab: ["vulnerabilities", "sweeps"],
      scope: BOOK_SCOPES,
    },
    (input) => {
      let feed = feedStart<VulnerabilityBook, IpcError>();

      if (input.bookKind === "empty") feed = feedValue(feed, EMPTY_BOOK);
      else if (input.bookKind === "waiting") feed = feedValue(feed, WAITING_BOOK);
      else if (input.bookKind === "recorded") feed = feedValue(feed, RECORDED_BOOK);

      if (input.end === "clean") feed = feedEnd(feed, null);
      else if (input.end === "error") feed = feedEnd(feed, ERROR);

      const resource = resourceOf(feed, input.connection, { isEmpty: isBookEmpty });
      const view = vulnerabilitiesViewOf({ resource, tab: input.tab, scope: input.scope });

      if (input.connection !== "connected")
        checkAway(view, input.connection ?? "offline", input.bookKind, input.scope);
      else checkConnected(view, input);

      if (input.bookKind === "recorded") expect(bookOf(resource)).toBe(RECORDED_BOOK);
    }
  );

  expect(checked).toBe(720);
});

test("detailPaneOf covers every combination of missing id and open record", () => {
  const checked = forEveryCombination(
    {
      missing: [null, VulnerabilityId.make("V-404")],
      hasOpen: [false, true],
    },
    ({ missing, hasOpen }) => {
      const view = detailPaneOf({ missing, open: hasOpen ? SAMPLE_RECORD : undefined });

      if (missing !== null) expect(view).toEqual(DetailPaneView.Missing({ id: missing }));
      else if (hasOpen) expect(view).toEqual(DetailPaneView.Record({ v: SAMPLE_RECORD }));
      else expect(view).toEqual(DetailPaneView.NoMatch());
    }
  );

  expect(checked).toBe(4);
});

test("vulnerabilitiesErrorFact tells the user to update the daemon only for Unsupported, never shows a raw code", () => {
  expect(vulnerabilitiesErrorFact({ code: "Unsupported", message: "Old daemon" })).toBe(
    "Update the daemon in Settings → Hosts to see this workspace’s vulnerabilities"
  );
  expect(
    vulnerabilitiesErrorFact({ code: "Refused", message: "Refused", fix: "Check permissions" })
  ).toBe("Check permissions");

  for (const code of ["Internal", "Disconnected"])
    expect(vulnerabilitiesErrorFact({ code, message: "Boom" })).toBe(
      "Polaris couldn’t read this workspace’s vulnerabilities from its host. Retry to read them again."
    );
});
