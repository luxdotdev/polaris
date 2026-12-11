import "../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as P from "@polaris/protocol";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { LanguagePanel } from "../ui/LanguagePanel.tsx";
import { coordinatorFixture } from "./coordinator.testing.ts";
import { LanguageQueries } from "./queries.ts";
import { languageNotice, languageStore } from "./state.ts";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

afterEach(cleanup);

const screen = () => within(document.body);

const failure = new P.LanguageError({
  reason: "server-failed",
  message: "Discovery failed",
  retryable: true,
});

describe("the language tooling and its panel (04-12)", () => {
  test("checking goes straight to ready: never through unavailable", async () => {
    const f = coordinatorFixture();
    const seen: string[] = [];

    const unwatch = languageStore.subscribe((state) => {
      const file = Object.values(state.files)[0];
      const tag = file === undefined ? "none" : file.tooling._tag;

      if (seen.at(-1) !== tag) seen.push(tag);
    });

    try {
      const file = f.open("order.ts");

      await f.settled(file);
      expect(seen.at(-1)).toBe("Ready");
      expect(seen.slice(seen.indexOf("Checking"))).not.toContain("NoTooling");
      expect(seen.slice(seen.indexOf("Checking"))).not.toContain("Failed");
    } finally {
      unwatch();
      f.coordinator.dispose();
    }
  });

  test("an open panel says tooling is unavailable when the check fails, not 'No results'", async () => {
    let fail = false;
    const f = coordinatorFixture(undefined, () => (fail ? failure : null));
    const queries = new LanguageQueries(f.coordinator);

    try {
      const file = f.open("fails.ts");

      await f.settled(file);
      await queries.run(file.key, "problems");
      render(<LanguagePanel hostKey="reuse" path={file.path} />);
      fail = true;
      await act(() => f.coordinator.recheck(file.key).catch(() => undefined));

      expect(screen().queryByText("Loading…")).toBeNull();
      expect(screen().queryByText(/No results for this document/)).toBeNull();
      expect(screen().getByText(/Language tooling is unavailable/)).toBeTruthy();
    } finally {
      queries.unwatch();
      f.coordinator.dispose();
    }
  });

  test("a notice panel closes on the next keystroke instead of standing empty", async () => {
    const f = coordinatorFixture();

    try {
      const file = f.open("notice.ts");

      await f.settled(file);
      render(<LanguagePanel hostKey="reuse" path={file.path} />);
      act(() =>
        languageNotice(file.key, "Edit acceptance", [
          { label: "Edit preparation failed.", detail: "No edits were applied." },
        ])
      );
      expect(screen().getByRole("region", { name: "Edit acceptance" })).toBeTruthy();
      act(() => file.lifetime.edited());

      expect(screen().queryByRole("region", { name: "Edit acceptance" })).toBeNull();
    } finally {
      f.coordinator.dispose();
    }
  });
});
