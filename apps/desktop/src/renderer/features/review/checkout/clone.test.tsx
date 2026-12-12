import { TerminalId } from "@polaris/protocol";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Data } from "effect";
import type { TerminalItem } from "../../../../shared/api.ts";
import {
  click,
  type Harness,
  hostOf,
  modelWith,
  mount,
  settle,
  setUp,
  tearDown,
  withPlaces,
} from "./harness.testing.tsx";
import { cloneOn } from "./clone.ts";
import { CheckoutChip } from "./ui/CheckoutChip.tsx";

const Items = Data.taggedEnum<TerminalItem>();

let h: Harness;

beforeEach(async () => {
  h = setUp();
  h.bridge.answerOk("terminal.open", { terminalId: TerminalId.make("t-clone") });
  h.app.setState({ hosts: [hostOf("h1", "Studio")], hostModels: { h1: modelWith() } });
  await mount(h.app, <CheckoutChip subject={{ kind: "pull", pull: h.pull }} checkout={null} />);
  await click("checkout-chip-action");
  await click("checkout-clone-host");
});

afterEach(tearDown);

const chipState = () => screen.getByTestId("checkout-chip").dataset.state;

const gitFeed = () => {
  const [feed] = h.bridge.feeds("terminal");

  if (feed === undefined) throw new Error("the clone's terminal isn't followed");

  return feed.listener;
};

const exits = async (code: number) => {
  act(() => gitFeed().items([Items.Exit({ code })]));
  await settle();
};

describe("Clone on… (08-8)", () => {
  test("a cloned folder the Host won't add as a workspace says so, rather than cloning for good", async () => {
    h.bridge.refuse("dispatch", { code: "CommandRejected", message: "not a git repository" });
    expect(chipState()).toBe("cloning");

    await exits(0);

    expect(h.bridge.sent("dispatch").map(({ command }) => command._tag)).toEqual([
      "RegisterWorkspace",
    ]);
    expect(chipState()).toBe("clone-failed");
  });

  test("a failed clone is forgotten once a Workspace holds the repository", async () => {
    await exits(128);
    expect(chipState()).toBe("clone-failed");

    act(() => withPlaces(h.pull, "h1"));
    await settle();

    expect(chipState()).not.toBe("clone-failed");
    expect(chipState()).not.toBe("cloning");
  });

  test("losing the Host mid-clone ends 'Cloning', with Retry", async () => {
    act(() => gitFeed().end?.({ code: "Unavailable", message: "host went away" }));
    await settle();

    expect(chipState()).toBe("clone-failed");
    expect(screen.getByTestId("checkout-chip-action").textContent).toBe("Retry");
  });

  test("a Workspace that holds the repository before git exits isn't added a second time", async () => {
    act(() => withPlaces(h.pull, "h1"));
    await settle();

    await exits(0);

    expect(h.bridge.sent("dispatch").map(({ command }) => command._tag)).toEqual([]);
    expect(chipState()).not.toBe("cloning");
  });

  test("a Retry pressed twice looks for a free folder once, and reads as cloning while it looks", async () => {
    await exits(128);
    const stats: Array<() => void> = [];

    h.bridge.answer(
      "files.stat",
      () =>
        new Promise((resolve) =>
          stats.push(() => resolve({ ok: false, error: { code: "FileError", message: "missing" } }))
        )
    );
    const target = { hostKey: "h1", label: "Studio", homeDir: "/home/h1" };
    const before = h.bridge.sent("files.stat").length;

    void cloneOn(target, h.pull, "github.com");
    void cloneOn(target, h.pull, "github.com");
    await settle();

    expect(h.bridge.sent("files.stat").length - before).toBe(1);
    expect(chipState()).toBe("cloning");

    for (const resolve of stats.splice(0)) resolve();
    await settle();
    expect(h.bridge.sent("terminal.open")).toHaveLength(2);
  });
});
