import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Struct } from "effect";
import { type ReactNode, useState } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { dismissToast } from "@polaris/ui";
import {
  installConstellationClient,
  ipcConstellationClient,
  type Outcome,
  type ReviewInput,
} from "../client.ts";
import { merged } from "../model/fold.ts";
import {
  type AttemptData,
  buildRail,
  type ConstellationRecord,
  plainFacts,
  type TaskData,
  type TaskRow,
} from "../model/index.ts";
import { c1Record, handedUpAttempts } from "../preview/graph.ts";
import type { ReviewMode } from "../state.ts";
import { ClaimCard } from "./claim.tsx";
import { approveClaim, placeOf } from "./claimActions.ts";
import { claimReviews } from "./claimReview.ts";
import { type RowHandlers, RowView } from "./rows.tsx";

beforeEach(() => {
  claimReviews.clear();
});

afterEach(() => {
  cleanup();
  claimReviews.clear();
  installConstellationClient(ipcConstellationClient);
  dismissToast();
});

const appStore = createStore<AppState>(() => initialState);

const Provider = ({ children }: { readonly children: ReactNode }) => (
  <AppProvider
    value={{
      connection: {
        store: appStore,
        openSession: () => () => undefined,
        setDensity: () => undefined,
        setAppearance: () => undefined,
      },
      navigation: createNavigation({ app: appStore, storage: null }),
      commands: createCommandRegistry({ platform: "mac" }),
    }}
  >
    {children}
  </AppProvider>
);

const fixture = (
  options: {
    readonly paused?: boolean;
    readonly handed?: boolean;
    readonly approved?: boolean;
  } = {}
) => {
  const state = options.paused === true ? "paused" : "running";

  const record =
    options.handed === true
      ? c1Record({ state, attempts: handedUpAttempts(options.approved === true) })
      : c1Record({ state });

  const row = buildRail(record, plainFacts()).rows.find(
    (r): r is TaskRow => r.kind === "task" && r.task.id === "B1"
  );

  if (row?.attempt == null) throw new Error("B1 has a Claim in review");

  return { record, task: row.task, attempt: row.attempt };
};

const ControlledCard = ({
  record,
  task,
  attempt,
  handed,
  paused,
  initialReview = null,
}: {
  readonly record: ConstellationRecord;
  readonly task: TaskData;
  readonly attempt: AttemptData;
  readonly handed: boolean;
  readonly paused: boolean;
  readonly initialReview?: ReviewMode | null;
}) => {
  const [review, setReview] = useState<ReviewMode | null>(initialReview);

  return (
    <Provider>
      <ClaimCard
        hostKey="local"
        record={record}
        task={task}
        attempt={attempt}
        facts={plainFacts()}
        handed={handed}
        paused={paused}
        review={review}
        onReview={setReview}
        onOpenInReview={() => undefined}
        menu={null}
        leadMark={null}
      />
    </Provider>
  );
};

const installDeferredReview = () => {
  const sent: Array<ReviewInput> = [];
  const pending: Array<(outcome: Outcome) => void> = [];
  const refuse = () => Promise.resolve<Outcome>({ ok: false, message: "", fix: null });

  installConstellationClient({
    review: (_host, input) => {
      sent.push(input);

      return new Promise<Outcome>((resolve) => {
        pending.push(resolve);
      });
    },
    dispatch: refuse,
    answer: refuse,
    message: refuse,
    setState: refuse,
    loop: refuse,
    note: refuse,
    startWorker: refuse,
  });

  return { sent, pending };
};

describe("02-4 · Claim card review form (ENG-1523)", () => {
  test("Cancel closes the Send back form when the Constellation is paused", () => {
    const { record, task, attempt } = fixture({ paused: true });

    const { container } = render(
      <ControlledCard record={record} task={task} attempt={attempt} handed={false} paused />
    );

    expect(within(container).queryByRole("button", { name: "Send back to B1" }) !== null).toBe(
      true
    );

    fireEvent.click(within(container).getByRole("button", { name: "Cancel" }));

    expect(within(container).queryByRole("button", { name: "Send back to B1" }) !== null).toBe(
      false
    );
    expect(within(container).queryByText("The lead is reviewing") !== null).toBe(true);
  });

  test("Cancel closes the Approve form on a handed-up Claim", () => {
    const { record, task, attempt } = fixture({ handed: true });

    const { container } = render(
      <ControlledCard record={record} task={task} attempt={attempt} handed paused={false} />
    );

    expect(within(container).queryByTestId("claim-approve") !== null).toBe(true);

    fireEvent.click(within(container).getByRole("button", { name: "Cancel" }));

    expect(within(container).queryByTestId("claim-approve") !== null).toBe(false);
    expect(within(container).queryByText("The lead is reviewing") !== null).toBe(true);
  });

  test("Approve disables while in flight and ignores a second click", async () => {
    const { sent, pending } = installDeferredReview();
    const { record, task, attempt } = fixture({ handed: true });

    const { container } = render(
      <ControlledCard record={record} task={task} attempt={attempt} handed paused={false} />
    );

    const button = within(container).getByRole("button", { name: "Approve B1" });

    fireEvent.click(button);
    fireEvent.click(button);

    expect(sent).toHaveLength(1);
    expect(button.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      pending[0]?.({ ok: true, summary: "approved" });
      await Promise.resolve();
    });
  });

  test("after Approve succeeds, the form stays closed before the ClaimApproved event folds", async () => {
    const { pending } = installDeferredReview();
    const { record, task, attempt } = fixture({ handed: true });

    const { container } = render(
      <ControlledCard record={record} task={task} attempt={attempt} handed paused={false} />
    );

    fireEvent.click(within(container).getByRole("button", { name: "Approve B1" }));

    await act(async () => {
      pending[0]?.({ ok: true, summary: "approved" });
      await Promise.resolve();
    });

    // attempt.approvedByUserAt is still null (event not folded yet), yet the form must stay closed.
    expect(attempt.approvedByUserAt).toBeNull();
    expect(within(container).queryByTestId("claim-approve") !== null).toBe(false);
    expect(
      within(container).queryByText("You approved · the lead merges and accepts") !== null
    ).toBe(true);
  });

  test("a handed-up Claim the user already approved does not open Send back when paused", () => {
    const { record, task, attempt } = fixture({ handed: true, approved: true, paused: true });

    expect(attempt.approvedByUserAt).not.toBeNull();

    const { container } = render(
      <ControlledCard record={record} task={task} attempt={attempt} handed paused />
    );

    expect(within(container).queryByRole("button", { name: "Send back to B1" }) !== null).toBe(
      false
    );
    expect(
      within(container).queryByText("You approved · the lead merges and accepts") !== null
    ).toBe(true);
  });

  test("Accept hides a stale refusal once the worker amends its Claim to a new head", async () => {
    const { pending } = installDeferredReview();
    const { record, task, attempt } = fixture({ paused: true });

    const { container, rerender } = render(
      <ControlledCard
        record={record}
        task={task}
        attempt={attempt}
        handed={false}
        paused
        initialReview="accept"
      />
    );

    fireEvent.click(within(container).getByRole("button", { name: "Accept B1" }));

    await act(async () => {
      pending[0]?.({ ok: false, message: "Merge failed on old head", fix: null });
      await Promise.resolve();
    });

    expect(within(container).queryByTestId("claim-refused") !== null).toBe(true);

    const amended = merged(attempt, {
      revision: attempt.revision + 1,
      claim: Struct.assign(attempt.claim!, { head: "9999aaaa00" }),
    });

    rerender(
      <ControlledCard
        record={record}
        task={task}
        attempt={amended}
        handed={false}
        paused
        initialReview="accept"
      />
    );

    expect(within(container).queryByText(/amended its claim/) !== null).toBe(true);
    expect(within(container).queryByTestId("claim-refused") !== null).toBe(false);
  });

  test("switching to another Attempt resets SendBack's reason and base", () => {
    const { record, task, attempt } = fixture({ paused: true });

    const b4Row = buildRail(record, plainFacts()).rows.find(
      (r): r is TaskRow => r.kind === "task" && r.task.id === "B4"
    );

    if (b4Row?.attempt == null) throw new Error("B4 has a Claim in review");

    const b4Attempt = merged(b4Row.attempt, { base: "b4-unique-base" });

    const { container, rerender } = render(
      <ControlledCard record={record} task={task} attempt={attempt} handed={false} paused />
    );

    const textarea = within(container).getByLabelText<HTMLTextAreaElement>("Reason");

    fireEvent.change(textarea, { target: { value: "Fix B1's trace" } });
    expect(textarea.value).toBe("Fix B1's trace");

    rerender(
      <ControlledCard record={record} task={b4Row.task} attempt={b4Attempt} handed={false} paused />
    );

    const nextTextarea = within(container).getByLabelText<HTMLTextAreaElement>("Reason");

    expect(nextTextarea.value).toBe("");
    expect(within(container).queryByText("b4-unique-base") !== null).toBe(true);
  });

  test("Accept ignores a second click while in flight and disables Cancel", async () => {
    const { sent, pending } = installDeferredReview();
    const { record, task, attempt } = fixture({ paused: true });

    const { container } = render(
      <ControlledCard
        record={record}
        task={task}
        attempt={attempt}
        handed={false}
        paused
        initialReview="accept"
      />
    );

    const accept = within(container).getByRole("button", { name: "Accept B1" });

    fireEvent.click(accept);
    fireEvent.click(accept);

    expect(sent).toHaveLength(1);
    expect(accept.hasAttribute("disabled")).toBe(true);
    expect(within(container).getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(
      true
    );

    await act(async () => {
      pending[0]?.({ ok: true, summary: "accepted" });
      await Promise.resolve();
    });

    expect(within(container).queryByRole("button", { name: "Accept B1" }) === null).toBe(true);
  });

  test("Send back ignores a second click while in flight and disables Cancel", async () => {
    const { sent, pending } = installDeferredReview();
    const { record, task, attempt } = fixture({ paused: true });

    const { container } = render(
      <ControlledCard record={record} task={task} attempt={attempt} handed={false} paused />
    );

    fireEvent.change(within(container).getByLabelText("Reason"), {
      target: { value: "Add a regression test" },
    });

    const sendButton = within(container).getByRole("button", { name: "Send back to B1" });
    const cancelButton = within(container).getByRole("button", { name: "Cancel" });

    fireEvent.click(sendButton);
    fireEvent.click(sendButton);

    expect(sent).toHaveLength(1);
    expect(sendButton.hasAttribute("disabled")).toBe(true);
    expect(cancelButton.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      pending[0]?.({ ok: true, summary: "sent back" });
      await Promise.resolve();
    });

    // After Daemon took Send back, form stays closed before AttemptRejected folds.
    expect(within(container).queryByRole("button", { name: "Send back to B1" }) !== null).toBe(
      false
    );
  });

  test("pending state survives unmounting and remounting ClaimCard", async () => {
    const { sent, pending } = installDeferredReview();
    const { record, task, attempt } = fixture({ handed: true });

    const first = render(
      <ControlledCard record={record} task={task} attempt={attempt} handed paused={false} />
    );

    fireEvent.click(within(first.container).getByRole("button", { name: "Approve B1" }));
    expect(sent).toHaveLength(1);
    first.unmount();

    const second = render(
      <ControlledCard record={record} task={task} attempt={attempt} handed paused={false} />
    );

    const button = within(second.container).getByRole("button", { name: "Approve B1" });

    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(sent).toHaveLength(1);

    await act(async () => {
      pending[0]?.({ ok: true, summary: "approved" });
      await Promise.resolve();
    });
  });

  test("row-level Approve disables while in flight, ignores a second click, and shows Approved once taken", async () => {
    const { sent, pending } = installDeferredReview();
    const { record } = fixture({ handed: true });

    const row = buildRail(record, plainFacts()).rows.find(
      (r): r is TaskRow => r.kind === "task" && r.task.id === "B1"
    );

    if (row?.attempt == null) throw new Error("B1 has a handed-up Claim");

    const noop = () => undefined;

    const handlers: RowHandlers = {
      onToggleGroup: noop,
      onFocus: noop,
      onReview: noop,
      onApprove: (r) => {
        if (r.attempt !== null)
          void approveClaim("local", record, r.attempt, placeOf(r.attempt, null));
      },
      onRetrySetup: noop,
      onStartWorker: noop,
      onProposal: noop,
      onHandover: noop,
      onRound: noop,
      onLoop: noop,
      endConfirm: null,
      onConfirmEnd: noop,
      menu: () => null,
    };

    const { container } = render(<RowView row={row} on={handlers} large={false} step={16} />);

    const approveBtn = within(container).getByRole("button", { name: "Approve" });

    fireEvent.click(approveBtn);
    fireEvent.click(approveBtn);

    expect(sent).toHaveLength(1);
    expect(approveBtn.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      pending[0]?.({ ok: true, summary: "approved" });
      await Promise.resolve();
    });

    const afterBtn = within(container).getByRole("button", { name: "Approved" });

    expect(afterBtn.hasAttribute("disabled")).toBe(true);
  });
});
