import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { type Done, type Poster, poster } from "../data/actions.ts";
import { clearPublishes } from "../data/publish.ts";
import { PublishButton } from "./Publish.tsx";

const PULL = { repo: { owner: "work-org", name: "app" }, number: 88 };

let held: Array<(done: Done) => void>;

const real = poster.current;

beforeEach(() => {
  installFakeBridge().refuse("github.pull.detail", { code: "Unavailable", message: "offline" });
  held = [];

  const fake: Poster = {
    command: () => Promise.resolve({ ok: true }),
    publish: () => new Promise<Done>((resolve) => held.push(resolve)),
    comment: () => Promise.resolve({ ok: true }),
  };

  poster.current = fake;
});

afterEach(() => {
  cleanup();
  clearPublishes();
  poster.current = real;
  standInBridge(null);
});

const show = () =>
  render(
    <PublishButton
      offer="publish"
      pull={PULL}
      pullId="PR_1"
      viewer="ada"
      head="4f2c1a9e3b7d"
      current=""
      body="The walkthrough"
    />
  );

const confirm = () => screen.queryByTestId("publish-confirm");

const click = (element: HTMLElement) =>
  act(() => {
    fireEvent.click(element);
  });

const answer = async (done: Done) => {
  await act(async () => {
    held.shift()?.(done);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const startPublish = () => {
  click(screen.getByTestId("publish-description"));
  click(screen.getByRole("button", { name: "Publish" }));
};

test("a publish under way can't be cancelled, and the popover says it is publishing", () => {
  show();
  startPublish();
  click(screen.getByRole("button", { name: "Cancel" }));

  expect(confirm()).not.toBeNull();
  expect(confirm()?.textContent).toContain("Publishing…");
});

test("a failure after a try to cancel is shown in the popover, not lost", async () => {
  show();
  startPublish();
  click(screen.getByRole("button", { name: "Cancel" }));
  await answer({ ok: false, message: "GitHub refused the edit" });

  expect(confirm()?.textContent).toContain("GitHub refused the edit");
});

test("a failure's message never greets the next open", async () => {
  show();
  startPublish();
  await answer({ ok: false, message: "GitHub refused the edit" });
  click(screen.getByRole("button", { name: "Cancel" }));
  click(screen.getByTestId("publish-description"));

  expect(confirm()?.textContent).not.toContain("GitHub refused the edit");
});

test("a publish outlives the popover's owner: remounted, it still says it is publishing", () => {
  const first = show();

  startPublish();
  first.unmount();
  show();

  expect(confirm()?.textContent).toContain("Publishing…");
  expect(held).toHaveLength(1);
});

test("a publish whose request throws says why in the popover, instead of publishing forever", async () => {
  poster.current = {
    ...poster.current,
    publish: () => Promise.reject(new Error("the bridge closed")),
  };
  show();
  startPublish();
  await answer({ ok: true });

  expect(confirm()?.textContent).toContain("the bridge closed");
  expect(confirm()?.textContent).not.toContain("Publishing…");
});
