/** Requests' panel and sidebar lists (08-2) over every feed, open Request and Connection State. */
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { RequestsPanel, requestsPanelOf, SidebarList, sidebarListOf } from "./panel.ts";

const HOSTS = ["connected", "reconnecting", "offline", "needs-attention", undefined] as const;

const PANEL = {
  snapshot: ["loading", "failed", "no-files", "no-requests", "requests"] as const,
  host: HOSTS,
  open: [false, true],
};

const isAway = (host: (typeof HOSTS)[number]) => host !== undefined && host !== "connected";

test("the Host's away state shows exactly when nothing is open and no Request was read", () => {
  forEveryCombination(PANEL, (input) => {
    expect(RequestsPanel.$is("HostAway")(requestsPanelOf(input))).toBe(
      !input.open && input.snapshot !== "requests" && isAway(input.host)
    );
  });
});

test("asking an agent for Requests is offered exactly for an empty checkout on a connected Host", () => {
  forEveryCombination(PANEL, (input) => {
    expect(RequestsPanel.$is("EmptyCheckout")(requestsPanelOf(input))).toBe(
      !input.open && input.snapshot === "no-files" && !isAway(input.host)
    );
  });
});

test("'Pick a request' shows exactly when Requests were read and none is open", () => {
  forEveryCombination(PANEL, (input) => {
    expect(RequestsPanel.$is("NoneOpen")(requestsPanelOf(input))).toBe(
      !input.open && input.snapshot === "requests"
    );
  });
});

test("a failed read shows exactly when nothing is open, the Host is here and the watch failed", () => {
  forEveryCombination(PANEL, (input) => {
    expect(RequestsPanel.$is("Failed")(requestsPanelOf(input))).toBe(
      !input.open && input.snapshot === "failed" && !isAway(input.host)
    );
  });
});

test("an open Request sends exactly when the Host is here", () => {
  forEveryCombination(PANEL, (input) => {
    const panel = requestsPanelOf(input);

    expect(RequestsPanel.$is("Workbench")(panel)).toBe(input.open);

    if (RequestsPanel.$is("Workbench")(panel)) expect(panel.canSend).toBe(!isAway(input.host));
  });
});

const LIST = {
  status: ["loading", "ready", "failed"] as const,
  items: ["none", "no-match", "some"] as const,
  host: HOSTS,
};

test("a sidebar list waits on the Host exactly when nothing was read and it is away", () => {
  forEveryCombination(LIST, (input) => {
    expect(SidebarList.$is("Away")(sidebarListOf(input))).toBe(
      input.status !== "ready" && isAway(input.host)
    );
  });
});

test("a sidebar list shows its rows exactly when it was read and the filter keeps some", () => {
  forEveryCombination(LIST, (input) => {
    expect(SidebarList.$is("List")(sidebarListOf(input))).toBe(
      input.status === "ready" && input.items === "some"
    );
  });
});

test("a failure shows only while the Host is here", () => {
  forEveryCombination(LIST, (input) => {
    expect(SidebarList.$is("Failed")(sidebarListOf(input))).toBe(
      input.status === "failed" && !isAway(input.host)
    );
  });
});

test("the panel reads, or names a checkout with no Requests, exactly while the Host is here", () => {
  forEveryCombination(PANEL, (input) => {
    const panel = requestsPanelOf(input);
    const here = !input.open && !isAway(input.host);

    expect(RequestsPanel.$is("Reading")(panel)).toBe(here && input.snapshot === "loading");
    expect(RequestsPanel.$is("NoRequests")(panel)).toBe(here && input.snapshot === "no-requests");
  });
});

test("a sidebar list reads, is empty or matches nothing exactly as its read says", () => {
  forEveryCombination(LIST, (input) => {
    const list = sidebarListOf(input);
    const ready = input.status === "ready";

    expect(SidebarList.$is("Reading")(list)).toBe(
      input.status === "loading" && !isAway(input.host)
    );
    expect(SidebarList.$is("Empty")(list)).toBe(ready && input.items === "none");
    expect(SidebarList.$is("NoMatch")(list)).toBe(ready && input.items === "no-match");
  });
});
