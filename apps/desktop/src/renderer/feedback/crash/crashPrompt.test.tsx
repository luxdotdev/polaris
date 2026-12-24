import "../../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { CrashSignature } from "@polaris/feedback/crashSignature";
import { dismissToast, Toaster } from "@polaris/ui";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { AppEvent, PolarisApi } from "../../../shared/api.ts";
import type { CrashPrompt } from "../../../shared/crashPrompt.ts";
import { clearFeedback, feedbackStore } from "../store.ts";
import { connectCrashPrompts } from "./index.tsx";

afterEach(() => {
  dismissToast();
  cleanup();
  clearFeedback();
});

const SIGNATURE = CrashSignature.make("7f3ac21e0011223344556677889900aa");

const daemonCrash: CrashPrompt = {
  hostLabel: "Linux VM",
  process: "daemon",
  signature: SIGNATURE,
  origin: "host",
  crashReports: false,
};

const harness = () => {
  let send: (event: AppEvent) => void = () => {};

  const requests: Array<string> = [];

  const api: Pick<PolarisApi, "onAppEvent" | "request"> = {
    request: (method) => {
      requests.push(method);

      // SAFETY: crashPrompt.optOut answers null and is the only request the toast makes.
      return Promise.resolve({ ok: true, value: null }) as never;
    },
    onAppEvent: (listener) => {
      send = listener;

      return () => {};
    },
  };

  const disconnect = connectCrashPrompts(api);
  const view = render(<Toaster />);

  /** The toast titled `title`. */
  const toastTitled = async (title: string) => {
    const heading = await view.findByText(title);
    const toast = heading.closest<HTMLElement>('[data-slot="toast"]');

    if (toast === null) throw new Error(`no toast around "${title}"`);

    return within(toast);
  };

  return {
    requests,
    disconnect,
    toastTitled,
    show: (prompt: CrashPrompt) => send({ kind: "crash-prompt", prompt }),
  };
};

test("a Daemon crash names its Host, its signature and whether telemetry is on", async () => {
  const { toastTitled, disconnect, show } = harness();

  try {
    show(daemonCrash);
    const toast = await toastTitled("The daemon on Linux VM stopped");
    expect(
      toast.getByText(
        "Polaris restarted it. If you tell us what you were doing, we can fix it sooner."
      )
    ).not.toBeNull();
    expect(toast.getByText(/7F3A·C21E/i).textContent).toContain("telemetry off");
  } finally {
    disconnect();
  }
});

test("Tell us opens the Feedback dialog with the Crash Signature attached", async () => {
  const { toastTitled, disconnect, show } = harness();

  try {
    show({ ...daemonCrash, hostLabel: "Build box" });
    const toast = await toastTitled("The daemon on Build box stopped");
    fireEvent.click(toast.getByRole("button", { name: "Tell us" }));
    expect(feedbackStore.getState().open).toBe(true);
    expect(feedbackStore.getState().opening).toEqual({
      crashSignature: SIGNATURE,
      crashOrigin: "host",
    });
  } finally {
    disconnect();
  }
});

test("Don't ask about crashes asks main to stop prompting and doesn't open the dialog", async () => {
  const { toastTitled, requests, disconnect, show } = harness();

  try {
    show({ ...daemonCrash, process: "client", crashReports: true });
    const toast = await toastTitled("The Desktop App hit an error");
    fireEvent.click(toast.getByRole("button", { name: "Don't ask about crashes" }));
    await waitFor(() => expect(requests).toEqual(["crashPrompt.optOut"]));
    expect(feedbackStore.getState().open).toBe(false);
  } finally {
    disconnect();
  }
});

test("an unavailable Host status omits the telemetry label", async () => {
  const { toastTitled, disconnect, show } = harness();

  try {
    show({ ...daemonCrash, hostLabel: "Offline VM", crashReports: undefined });
    const toast = await toastTitled("The daemon on Offline VM stopped");
    expect(toast.getByText(/7F3A·C21E/i).textContent).not.toContain("telemetry");
  } finally {
    disconnect();
  }
});
