import { TerminalId } from "@polaris/protocol";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { wellAround } from "../../../../test/wells.testing.ts";
import {
  blockedBy,
  checkoutOf,
  click,
  dirty,
  type Harness,
  hostOf,
  liveRun,
  loadDetail,
  modelWith,
  mount,
  setUp,
  tearDown,
  withPlaces,
} from "../harness.testing.tsx";
import { CheckoutChip } from "./CheckoutChip.tsx";

let h: Harness;

beforeEach(() => {
  h = setUp();
});

afterEach(tearDown);

const chip = () =>
  mount(h.app, <CheckoutChip subject={{ kind: "pull", pull: h.pull }} checkout={null} />);

const chipState = () => screen.getByTestId("checkout-chip").dataset.state;

const dispatched = () => h.bridge.sent("dispatch").map(({ command }) => command._tag);

describe("the chip and its menu (08-5)", () => {
  test("a run going in a checkout that gets new commits can still be stopped from the menu", async () => {
    const stale = checkoutOf(h.pull, { state: "stale", latestHead: "head2" });
    h.app.setState({ hosts: [hostOf("h1", "Studio")], hostModels: { h1: modelWith(stale) } });
    liveRun("h1", stale, "bun dev");
    await chip();

    expect(chipState()).toBe("new-commits");
    await click("checkout-chip-trigger");

    expect(screen.getByTestId("checkout-stop").textContent).toContain("bun dev");
    expect(screen.queryByTestId("checkout-run")).toBeNull();
  });

  test("before the pull request's detail is read, no Host under 'Check out on' can be picked", async () => {
    withPlaces(h.pull, "h1", "h2");
    const ready = checkoutOf(h.pull);
    h.app.setState({
      hosts: [hostOf("h1", "Studio"), hostOf("h2", "Pi")],
      hostModels: { h1: modelWith(ready) },
    });
    await chip();
    await click("checkout-chip-trigger");

    const pi = screen.getAllByTestId("checkout-host").find((row) => row.dataset.host === "h2");

    expect(pi?.hasAttribute("disabled")).toBe(true);
  });

  test("once it is read, another connected Host can be picked", async () => {
    withPlaces(h.pull, "h1", "h2");
    h.app.setState({
      hosts: [hostOf("h1", "Studio"), hostOf("h2", "Pi")],
      hostModels: { h1: modelWith(checkoutOf(h.pull)) },
    });
    await loadDetail(h.pull, h.bridge);
    await chip();
    await click("checkout-chip-trigger");

    const pi = screen.getAllByTestId("checkout-host").find((row) => row.dataset.host === "h2");

    expect(pi?.hasAttribute("disabled")).toBe(false);
  });

  test("an offline checkout offers another Host only once the detail is read", async () => {
    withPlaces(h.pull, "h1", "h2");
    h.app.setState({
      hosts: [hostOf("h1", "Studio", "offline"), hostOf("h2", "Pi")],
      hostModels: { h1: modelWith(checkoutOf(h.pull)) },
    });
    await chip();

    expect(chipState()).toBe("offline");
    expect(screen.queryByTestId("checkout-chip-action")).toBeNull();
  });

  test("a checkout on a Host no longer in the list reads as away, not as no workspace", async () => {
    h.app.setState({
      hosts: [hostOf("h2", "Pi")],
      hostModels: { h1: modelWith(checkoutOf(h.pull)) },
    });
    await chip();

    expect(chipState()).toBe("offline");
    await click("checkout-chip-trigger");
    expect(screen.queryByTestId("checkout-menu-clone")).toBeNull();
    expect(screen.getByTestId("checkout-path").textContent).toContain(`pr-${h.pull.number}`);
  });

  test("Run says nothing about package.json during a first checkout", async () => {
    h.app.setState({
      hosts: [hostOf("h1", "Studio")],
      hostModels: { h1: modelWith(checkoutOf(h.pull, { state: "fetching", head: null })) },
    });
    await chip();
    await click("checkout-chip-trigger");

    const run = screen.getByTestId("checkout-run");

    expect(run.hasAttribute("disabled")).toBe(true);
    expect(run.textContent).not.toContain("package.json");
    expect(run.textContent).not.toContain("no dev or start script");
  });
});

describe("the discard confirmation (08-6)", () => {
  const blockedByEdits = (at: string) =>
    checkoutOf(h.pull, {
      ...blockedBy("update", dirty(["src/a.ts", "src/b.ts"])),
      updatedAt: at,
    });

  const show = (checkout: ReturnType<typeof checkoutOf>) =>
    act(async () => {
      h.app.setState({ hostModels: { h1: modelWith(checkout) } });
    });

  beforeEach(() => {
    h.app.setState({
      hosts: [hostOf("h1", "Studio")],
      hostModels: { h1: modelWith(blockedByEdits("2026-10-01T00:00:00.000Z")) },
    });
  });

  test("after a confirmed discard, the next blocker opens at its fix, not at the question", async () => {
    await chip();
    await click("checkout-chip-action");
    expect(screen.getByText("Discard 2 changed files?")).toBeTruthy();

    await click("checkout-fix-confirm");
    expect(dispatched()).toEqual(["UpdateReviewCheckout"]);
    expect(screen.queryByTestId("checkout-menu")).toBeNull();

    await show(checkoutOf(h.pull, { state: "fetching", updatedAt: "2026-10-01T00:01:00.000Z" }));
    await show(blockedByEdits("2026-10-01T00:02:00.000Z"));
    await click("checkout-chip-trigger");

    expect(screen.getByTestId("checkout-fix")).toBeTruthy();
    expect(screen.queryByTestId("checkout-fix-confirm")).toBeNull();
  });

  test("the changed files' well is flat inside the menu (ENG-1316)", async () => {
    await chip();
    await click("checkout-chip-trigger");

    expect(wellAround(screen.getByText(/src\/a\.ts/))).toEqual({ outlined: false, raised: true });
  });

  test("after 'Keep them', the chip's action asks again rather than closing the menu", async () => {
    await chip();
    await click("checkout-chip-action");
    await act(async () => screen.getByText("Keep them").click());
    expect(screen.queryByTestId("checkout-fix-confirm")).toBeNull();

    await click("checkout-chip-action");

    expect(screen.getByTestId("checkout-menu")).toBeTruthy();
    expect(screen.getByTestId("checkout-fix-confirm")).toBeTruthy();
  });

  test("'Clone on…' never carries a question into a later blocker", async () => {
    h.app.setState({ hosts: [hostOf("h1", "Studio")], hostModels: { h1: modelWith() } });
    h.bridge.answerOk("terminal.open", { terminalId: TerminalId.make("t-clone") });
    await chip();
    expect(chipState()).toBe("none");

    await click("checkout-chip-action");
    await click("checkout-clone-host");
    expect(screen.queryByTestId("checkout-menu")).toBeNull();

    withPlaces(h.pull, "h1");
    await show(blockedByEdits("2026-10-01T00:03:00.000Z"));
    await click("checkout-chip-trigger");

    expect(screen.getByTestId("checkout-fix")).toBeTruthy();
    expect(screen.queryByTestId("checkout-fix-confirm")).toBeNull();
  });
});
