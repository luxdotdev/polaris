import "../test/dom.testing.ts";
import { CrashSignature } from "@polaris/feedback/crashSignature";
import { AppVersion } from "@polaris/feedback/schema";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { PolarisApi } from "../../shared/api.ts";
import type { FeedbackContextView } from "../../shared/feedbackContract.ts";
import { standInBridge } from "../features/bridge.ts";
import { FeedbackDialog, sentMessage } from "./FeedbackDialog.tsx";
import { clearFeedback, feedbackStore, openFeedback } from "./store.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
  clearFeedback();
});

const signedIn: FeedbackContextView = {
  context: {
    appVersion: AppVersion.make("0.14.0"),
    channel: "nightly",
    client: "desktop",
    os: "darwin",
    arch: "arm64",
    performanceClass: "high",
  },
  account: { label: "sam@example.dev" },
  diagnosticsFit: true,
};

type Answer =
  | { ok: true; value: unknown }
  | { ok: false; error: { code: string; message: string } };

const bridge = (view: FeedbackContextView, send: () => Answer) => {
  const sent: Array<unknown> = [];

  const api: PolarisApi = {
    request: async (method, input) => {
      if (method === "feedback.send") sent.push(input);

      // SAFETY: the dialog makes only these two requests, and each answer is that method's shape.
      return (method === "feedback.context" ? { ok: true, value: view } : send()) as never;
    },
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  };

  standInBridge(api);

  return sent;
};

const mount = async () => {
  render(<FeedbackDialog view="review" onClose={() => undefined} />);
  await act(async () => {});
};

const sentRows = () =>
  Object.fromEntries(
    within(screen.getByLabelText("What's sent"))
      .getAllByRole("term")
      .map((dt) => [dt.textContent, dt.nextElementSibling?.textContent])
  );

const type = (text: string) =>
  fireEvent.change(screen.getByLabelText("Feedback"), { target: { value: text } });

test("What's sent follows the choices as they change", async () => {
  bridge(signedIn, () => ({
    ok: true,
    value: { id: "x", replyTo: null, diagnosticsMissing: null },
  }));
  await mount();
  type("Diffs jump.");

  expect(sentRows()).toEqual({
    message: "your text, 11 characters",
    polaris: "0.14.0 · Nightly",
    system: "macOS · arm64 · high",
    view: "Review",
    account: "sam@example.dev",
  });

  fireEvent.click(screen.getByLabelText(/Send anonymously/));
  fireEvent.click(screen.getByLabelText(/Include diagnostics/));

  expect(sentRows().account).toBe("anonymous");
  expect(sentRows().diagnostics).toBe("recent logs and crash signatures, paths removed");
});

test("signed out, it says it is sent anonymously and offers no choice", async () => {
  bridge({ ...signedIn, account: null }, () => ({
    ok: true,
    value: { id: "x", replyTo: null, diagnosticsMissing: null },
  }));
  await mount();

  expect(screen.getByText("Sent anonymously; sign in to get a reply")).not.toBeNull();
  expect(screen.queryByLabelText(/Send anonymously/)).toBeNull();
  expect(sentRows().account).toBe("anonymous");
});

test("a failed send keeps the text, says why, and Send becomes Try again", async () => {
  const sent = bridge(signedIn, () => ({
    ok: false,
    error: { code: "FeedbackUnavailableError", message: "Polaris can't reach polaris.lux.dev" },
  }));

  await mount();
  type("Diffs jump.");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });

  expect(sent).toHaveLength(1);
  expect(screen.getByRole("status").textContent).toBe(
    "Couldn't send: Polaris can't reach polaris.lux.dev. Your text is kept."
  );
  expect(screen.getByLabelText("Feedback")).toBe(screen.getByDisplayValue("Diffs jump."));
  expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
});

test("⌘↵ sends what was written with the crash it opened from, then clears it", async () => {
  const sent = bridge(signedIn, () => ({
    ok: true,
    value: { id: "x", replyTo: "sam@example.dev", diagnosticsMissing: null },
  }));

  act(() =>
    openFeedback({
      crashSignature: CrashSignature.make("7f3ac21e0011223344556677889900aa"),
      prefill: "Crashed",
    })
  );
  await mount();

  expect(sentRows().crash).toBe("7F3A·C21E");
  await act(async () => {
    fireEvent.keyDown(screen.getByLabelText("Feedback"), { key: "Enter", metaKey: true });
  });

  expect(sent).toEqual([
    {
      text: "Crashed",
      view: "review",
      includeDiagnostics: false,
      anonymous: false,
      crashSignature: "7f3ac21e0011223344556677889900aa",
    },
  ]);
  expect(feedbackStore.getState()).toMatchObject({ open: false, text: "" });
});

test("Send is disabled while there's nothing written", async () => {
  bridge(signedIn, () => ({
    ok: true,
    value: { id: "x", replyTo: null, diagnosticsMissing: null },
  }));
  await mount();
  type("   ");

  expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
});

test("a send whose diagnostics couldn't go says so in the sent toast", () => {
  expect(
    sentMessage({
      id: "x",
      replyTo: "sam@example.dev",
      diagnosticsMissing: "polaris.lux.dev answered 503",
    })
  ).toBe(
    "If we need more, we'll write to sam@example.dev. Diagnostics weren't attached: polaris.lux.dev answered 503."
  );
  expect(sentMessage({ id: "x", replyTo: null, diagnosticsMissing: null })).toBeUndefined();
});

test("ticking diagnostics too large to send says they won't be attached", async () => {
  bridge({ ...signedIn, diagnosticsFit: false }, () => ({
    ok: true,
    value: { id: "x", replyTo: null, diagnosticsMissing: null },
  }));
  await mount();
  type("Slow.");
  act(() => {
    fireEvent.click(screen.getByLabelText(/Include diagnostics/));
  });

  expect(sentRows().diagnostics).toBe("not attached: over 2 MB");
});
