import "../test/dom.testing.ts";
import { CrashSignature } from "@polaris/feedback/crashSignature";
import { AppVersion } from "@polaris/feedback/schema";
import { dismissToast } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import type { PolarisApi } from "../../shared/api.ts";
import { setKeybindingOverrides } from "../../shared/keybindingResolution.ts";
import { setClientPlatform } from "../../shared/platform.ts";
import {
  FEEDBACK_ACCOUNT_CHANGED,
  type FeedbackContextView,
  type FeedbackDraft,
} from "../../shared/feedbackContract.ts";
import { standInBridge } from "../features/bridge.ts";
import { feedbackShortcut } from "./FeedbackButton.tsx";
import { FeedbackDialog, sentMessage } from "./FeedbackDialog.tsx";
import {
  clearFeedback,
  closeFeedback,
  feedbackStore,
  openFeedback,
  submitFeedback,
} from "./store.ts";

afterEach(() => {
  dismissToast();
  cleanup();
  standInBridge(null);
  clearFeedback();
  setClientPlatform(null);
  setKeybindingOverrides({});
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
  account: { id: "acct_sam", label: "sam@example.dev" },
  diagnosticsFit: true,
};

type Answer =
  | { ok: true; value: unknown }
  | { ok: false; error: { code: string; message: string } };

const bridge = (
  view: FeedbackContextView | (() => Promise<Answer>),
  send: () => Answer | Promise<Answer>
) => {
  const sent: Array<unknown> = [];

  const context = (): Promise<Answer> =>
    Predicate.isFunction(view) ? view() : Promise.resolve({ ok: true, value: view });

  const api: PolarisApi = {
    request: async (method, input) => {
      if (method === "feedback.send") sent.push(input);

      // SAFETY: the dialog makes only these two requests, and each answer is that method's shape.
      return (await (method === "feedback.context" ? context() : send())) as never;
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
    client: "Desktop App",
    account: "sam@example.dev",
    "sent at": "the time you press Send",
    "proof of work": "a stamp this computer computes, no identity",
    format: "Feedback v1",
  });

  fireEvent.click(screen.getByLabelText(/Send anonymously/));
  fireEvent.click(screen.getByLabelText(/Include diagnostics/));

  expect(sentRows().account).toBe("anonymous");
  expect(sentRows().diagnostics).toBe(
    "recent Polaris log lines and crash signatures; paths, emails and hostnames removed"
  );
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

test("signed out, the send says anonymous explicitly", async () => {
  const sent = bridge({ ...signedIn, account: null }, () => ({
    ok: true,
    value: { id: "x", replyTo: null, diagnosticsMissing: null },
  }));

  await mount();
  type("Slow.");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });

  expect(sent).toEqual([
    { text: "Slow.", view: "review", includeDiagnostics: false, sender: { kind: "anonymous" } },
  ]);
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
      crashOrigin: "host",
      prefill: "Crashed",
    })
  );
  await mount();

  expect(sentRows().crash).toBe("7F3A·C21E · reported by a host");
  await act(async () => {
    fireEvent.keyDown(screen.getByLabelText("Feedback"), { key: "Enter", metaKey: true });
  });

  expect(sent).toEqual([
    {
      text: "Crashed",
      view: "review",
      includeDiagnostics: false,
      sender: { kind: "account", accountId: "acct_sam" },
      crashSignature: "7f3ac21e0011223344556677889900aa",
      crashOrigin: "host",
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

const deferred = <A,>() => {
  let resolve!: (value: A) => void;

  const promise = new Promise<A>((r) => {
    resolve = r;
  });

  return { promise, resolve };
};

const OK: Answer = { ok: true, value: { id: "x", replyTo: null, diagnosticsMissing: null } };

const sendButton = () => screen.getByRole("button", { name: /Send|Sending|Try again/ });

describe("until the context loads", () => {
  test("Send and ⌘↵ do nothing while it's loading, then work", async () => {
    const context = deferred<Answer>();

    const sent = bridge(
      () => context.promise,
      () => OK
    );

    act(() => openFeedback({ prefill: "Diffs jump." }));
    await mount();

    expect(sendButton().hasAttribute("disabled")).toBe(true);
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText("Feedback"), { key: "Enter", metaKey: true });
    });
    expect(sent).toHaveLength(0);

    await act(async () => context.resolve({ ok: true, value: signedIn }));
    expect(sendButton().hasAttribute("disabled")).toBe(false);
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText("Feedback"), { key: "Enter", metaKey: true });
    });
    expect(sent).toMatchObject([{ text: "Diffs jump." }]);
  });

  test("a failed context keeps Send off and says why", async () => {
    const sent = bridge(
      async () => ({ ok: false, error: { code: "Unavailable", message: "accounts are locked" } }),
      () => OK
    );

    act(() => openFeedback({ prefill: "Diffs jump." }));
    await mount();
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText("Feedback"), { key: "Enter", metaKey: true });
    });

    expect(sent).toHaveLength(0);
    expect(sendButton().hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(
      "Couldn't check what's sent: accounts are locked. Close and open it again."
    );
  });
});

test("an Account that changed is refused, and the dialog shows the new one to confirm", async () => {
  let contexts = 0;

  const kim: FeedbackContextView = {
    ...signedIn,
    account: { id: "acct_kim", label: "kim@example.dev" },
  };

  bridge(
    async () => {
      contexts += 1;

      return { ok: true, value: contexts === 1 ? signedIn : kim };
    },
    () => ({
      ok: false,
      error: { code: FEEDBACK_ACCOUNT_CHANGED, message: "the signed-in Account changed" },
    })
  );
  await mount();
  type("Diffs jump.");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });

  expect(contexts).toBe(2);
  expect(sentRows().account).toBe("kim@example.dev");
  expect(screen.getByRole("status").textContent).toContain("the signed-in Account changed");
});

test("a send still pending across a close and reopen goes once and keeps what's newer", async () => {
  const answer = deferred<Answer>();
  const sent = bridge(signedIn, () => answer.promise);

  await mount();
  type("First draft.");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });

  type("edited while sending");
  expect(feedbackStore.getState().text).toBe("First draft.");

  act(() => closeFeedback());
  cleanup();
  const crash = CrashSignature.make("7f3ac21e0011223344556677889900aa");

  act(() => openFeedback({ crashSignature: crash }));
  await mount();
  expect(screen.getByRole("button", { name: "Sending…" }).hasAttribute("disabled")).toBe(true);
  await act(async () => {
    fireEvent.keyDown(screen.getByLabelText("Feedback"), { key: "Enter", metaKey: true });
  });

  await act(async () => answer.resolve(OK));

  expect(sent).toHaveLength(1);
  expect(feedbackStore.getState()).toMatchObject({
    open: true,
    text: "",
    opening: { crashSignature: crash },
    pending: null,
  });
});

describe("shortcuts follow the platform and rebinding", () => {
  test.each([
    ["darwin", "⌥⌘/", "⌘↵", { metaKey: true }, { ctrlKey: true }],
    ["win32", "Ctrl+Shift+/", "Ctrl+Enter", { ctrlKey: true }, { metaKey: true }],
  ] as const)("on %s", async (platform, open, hint, sends, ignored) => {
    setClientPlatform(platform);
    const sent = bridge(signedIn, () => OK);

    expect(feedbackShortcut()).toBe(open);
    await mount();

    expect(screen.getByText(`To the Polaris team · ${hint} sends`)).not.toBeNull();
    type("Hi.");
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText("Feedback"), { key: "Enter", ...ignored });
    });
    expect(sent).toHaveLength(0);
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText("Feedback"), { key: "Enter", ...sends });
    });
    expect(sent).toHaveLength(1);
  });

  test("a rebinding shows in the tooltip, and none when unbound", () => {
    setClientPlatform("darwin");
    setKeybindingOverrides({ "feedback.open": "CmdOrCtrl+Alt+Shift+/" });
    expect(feedbackShortcut()).toBe("⌥⇧⌘/");

    setKeybindingOverrides({ "feedback.open": null });
    expect(feedbackShortcut()).toBeUndefined();
  });
});

test("a second submit while one is pending sends nothing", async () => {
  const answer = deferred<Answer>();
  const requests: Array<FeedbackDraft> = [];

  const request = (draft: FeedbackDraft) => {
    requests.push(draft);

    // SAFETY: the deferred answer is a send's answer shape.
    return answer.promise as never;
  };

  const draft = {
    text: "Once.",
    view: "review",
    includeDiagnostics: false,
    sender: { kind: "anonymous" },
  } as const;

  const first = submitFeedback(draft, request, () => undefined);

  await submitFeedback(draft, request, () => undefined);
  answer.resolve(OK);
  await first;

  expect(requests).toHaveLength(1);
});
