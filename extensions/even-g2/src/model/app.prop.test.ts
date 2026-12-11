import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { attentionRequests, type HostView } from "@polaris/sdk";
import { Match } from "effect";
import {
  type AppState,
  initialState,
  type Input,
  onHosts,
  onInput,
  onNotice,
  onTranscript,
  onVoiceFailed,
} from "./app.ts";
import { approval, entry, host, session } from "./fixtures.testing.ts";
import { findRow } from "./sessions.ts";

type StepOp =
  | {
      readonly kind: "hosts";
      readonly s1Present: boolean;
      readonly s2Present: boolean;
      readonly s1Approval: "none" | "cmd-1" | "q-1" | "q-2";
      readonly s2Approval: "none" | "cmd-2";
    }
  | { readonly kind: "input"; readonly input: Input }
  | {
      readonly kind: "transcript";
      readonly finalText: string;
      readonly interimText: string;
      readonly finished: boolean;
    }
  | { readonly kind: "voice-failed"; readonly error: string }
  | { readonly kind: "notice"; readonly text: string };

const buildHosts = (op: Extract<StepOp, { readonly kind: "hosts" }>): ReadonlyArray<HostView> => {
  const entries = [];

  if (op.s1Present) {
    const approvals = Match.value(op.s1Approval).pipe(
      Match.when("cmd-1", () => [approval("cmd-1", "s1", { kind: "command", opened: 1 })]),
      Match.when("q-1", () => [approval("q-1", "s1", { kind: "question", opened: 2 })]),
      Match.when("q-2", () => [approval("q-2", "s1", { kind: "question", opened: 3 })]),
      Match.when("none", () => []),
      Match.exhaustive
    );

    entries.push(entry(session("s1", "idle", { updated: 2 }), approvals));
  }

  if (op.s2Present) {
    const approvals =
      op.s2Approval === "cmd-2" ? [approval("cmd-2", "s2", { kind: "command", opened: 4 })] : [];

    entries.push(entry(session("s2", "idle", { updated: 1 }), approvals));
  }

  return [host("h1", entries)];
};

const inputGen = gen.oneOf<Input>([
  gen.record({ kind: gen.constant("click" as const), index: gen.int({ min: 0, max: 4 }) }),
  gen.constant({ kind: "double-click" } as const),
  gen.constant({ kind: "long-press" } as const),
  gen.constant({ kind: "long-press-release" } as const),
]);

const opGen = gen.oneOf<StepOp>([
  gen.record({
    kind: gen.constant("hosts" as const),
    s1Present: gen.bool(),
    s2Present: gen.bool(),
    s1Approval: gen.constantFrom("none" as const, "cmd-1" as const, "q-1" as const, "q-2" as const),
    s2Approval: gen.constantFrom("none" as const, "cmd-2" as const),
  }),
  gen.record({ kind: gen.constant("input" as const), input: inputGen }),
  gen.record({
    kind: gen.constant("transcript" as const),
    finalText: gen.constantFrom("", "   ", "hello", " ship it "),
    interimText: gen.constantFrom("", "hel"),
    finished: gen.bool(),
  }),
  gen.record({
    kind: gen.constant("voice-failed" as const),
    error: gen.constantFrom("Mic failed", "Offline"),
  }),
  gen.record({
    kind: gen.constant("notice" as const),
    text: gen.constantFrom("Approved", "Sent"),
  }),
]);

const leadingAttentionId = (state: AppState, key: { hostId: string; sessionId: string }) => {
  const row = findRow(state.hosts, key);

  return row === undefined ? undefined : attentionRequests(row.entry)[0]?.id;
};

const openQuestionId = (state: AppState, key: { hostId: string; sessionId: string }) => {
  const row = findRow(state.hosts, key);
  const first = row === undefined ? undefined : attentionRequests(row.entry)[0];

  return first?.kind === "question" ? first.id : null;
};

const applyHosts = (state: AppState, op: Extract<StepOp, { readonly kind: "hosts" }>): AppState => {
  const views = buildHosts(op);
  const next = onHosts(state, views);

  if (state.screen.kind === "voice" && findRow(views, state.screen.key) !== undefined) {
    expect(next.screen.kind, "voice-not-hijacked-by-hosts").toBe("voice");

    if (next.screen.kind === "voice")
      expect(next.screen.key, "voice-key-preserved").toEqual(state.screen.key);
  }

  if (
    state.screen.kind === "menu" &&
    leadingAttentionId(state, state.screen.key) !== leadingAttentionId(next, state.screen.key)
  )
    expect(next.screen.kind, "menu-closed-on-attention-change").not.toBe("menu");

  return next;
};

const applyInput = (state: AppState, input: Input): AppState => {
  const [next, act] = onInput(state, input);

  if (act?.kind === "send-voice") {
    expect(act.text.trim().length > 0, "send-voice-non-empty").toBe(true);
    expect(act.requestId, "send-voice-question-matches").toBe(openQuestionId(state, act.key));
  }

  return next;
};

const isRecording = (voice: { readonly phase: string }) =>
  voice.phase === "listening" || voice.phase === "finishing";

const applyTranscript = (
  state: AppState,
  op: Extract<StepOp, { readonly kind: "transcript" }>
): AppState => {
  const next = onTranscript(state, op);

  if (state.screen.kind === "voice" && !isRecording(state.screen.voice)) {
    expect(next.screen, "finished-voice-ignores-transcripts").toEqual(state.screen);

    return next;
  }

  if (state.screen.kind === "voice" && op.finished && next.screen.kind === "voice") {
    if (op.finalText.trim() === "") {
      expect(next.screen.voice.phase, "blank-transcript-fails").toBe("failed");
    } else {
      expect(next.screen.voice.phase, "nonempty-transcript-reviews").toBe("review");
      expect(next.screen.voice.interimText, "review-clears-interim").toBe("");
    }
  }

  return next;
};

const applyOp = (state: AppState, op: StepOp): AppState => {
  switch (op.kind) {
    case "hosts":
      return applyHosts(state, op);
    case "input":
      return applyInput(state, op.input);
    case "transcript":
      return applyTranscript(state, op);
    case "voice-failed":
      return onVoiceFailed(state, op.error);
    case "notice":
      return onNotice(state, op.text);
  }
};

propTest(
  "pure app reducer preserves screen validity, voice protection, menu stability and send-voice safety",
  property(gen.array(opGen, { minLength: 1, maxLength: 25 }), (ops) => {
    let state = initialState(true);

    for (const op of ops) {
      state = applyOp(state, op);

      if (state.screen.kind !== "sessions")
        expect(findRow(state.hosts, state.screen.key) !== undefined, "screen-target-exists").toBe(
          true
        );
    }
  })
);

propTest(
  "unpaired app stays on sessions screen across any input sequence",
  property(gen.array(inputGen, { minLength: 1, maxLength: 15 }), (inputs) => {
    let state = initialState(false);

    for (const input of inputs) {
      const [next, act] = onInput(state, input);
      expect(next.screen.kind, "unpaired-stays-on-sessions").toBe("sessions");

      if (input.kind === "double-click")
        expect(act, "unpaired-double-click-exits").toEqual({ kind: "exit" });
      else expect(act, "unpaired-other-inputs-noop").toBeNull();
      state = next;
    }
  })
);
