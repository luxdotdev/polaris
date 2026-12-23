import { setDefaultTimeout, test } from "bun:test";
import { MessageTarget } from "../../../protocol/src/constellation/commands.ts";
import { ApprovalDecision } from "../../../protocol/src/domain.ts";
import { DomainEvent } from "../../../protocol/src/events.ts";
import { RequestId, TurnId } from "../../../protocol/src/ids.ts";
import { expectVerdicts } from "./harness.testing.ts";
import {
  attached,
  batch,
  ceiling,
  direct,
  graph,
  lead,
  navigator,
  started,
  time,
  trace,
  turn,
  watch,
} from "./navigator.testing.ts";

const E = DomainEvent.cases;

interface PageFields {
  more?: true;
}

setDefaultTimeout(600_000);

test("previewless apparent questions wake without admitting a routine digest end", async () => {
  const ended = E.TurnEnded.make({
    replyPreviewKnown: true,
    replyWithoutPreview: true,
    turn: turn("question", lead, null, time),
  });

  const detected = E.OperatorMessageSent.make({
    ...graph,
    id: "detected",
    authority: "conversation",
    target: MessageTarget.cases.Navigator.make({}),
    text: "Which option do you want?",
    detectedQuestion: { turnId: ended.turn.id, endedAt: time },
  });

  const start = batch([...started, attached]);

  await expectVerdicts([
    [
      "candidate alone is not eligible",
      trace([start, batch([ended]), batch(watch("early", []))]),
      false,
    ],
    [
      "detected question wakes",
      trace([
        start,
        batch([ended]),
        batch([detected]),
        batch(watch("question-watch", [], true, time)),
      ]),
      true,
    ],
  ]);
});

test("an internal re-ask supplies a Watch signal without a Lead question", async () => {
  const reask = E.OperatorMessageSent.make({
    ...graph,
    id: "navigator-reask",
    authority: "conversation",
    target: MessageTarget.cases.Navigator.make({}),
    text: "Use message_user with structured options.",
    navigatorReask: true,
  });

  const start = batch([...started, attached]);
  const receipt = batch(watch("correction", [], true, time));

  await expectVerdicts([
    ["no trigger", trace([start, receipt]), false],
    ["re-ask note", trace([start, batch([reask]), receipt]), true],
  ]);
});

test("late Navigator receipts only promote the matching empty Lead end", async () => {
  const empty = E.TurnEnded.make({
    replyPreviewKnown: true,
    turn: turn("empty", lead, null, time),
  });

  const input = E.OperatorMessageSent.make({
    ...graph,
    id: "nav-input",
    authority: "conversation",
    target: MessageTarget.cases.Lead.make({}),
    text: "Check this alternative.",
    by: "navigator",
  });

  const fields = { ...graph, id: input.id, sessionId: lead, at: time };

  const receipt = (turnId: string) =>
    E.WorkerInputDelivered.make({ ...fields, turnId: TurnId.make(turnId) });

  const queued = [batch([...started, attached]), batch([input]), batch([empty])];

  await expectVerdicts([
    [
      "an unrelated end cannot join before a receipt",
      trace([...queued, batch([direct]), batch(watch("early", ["empty"], true, time))]),
      false,
    ],
    [
      "an unrelated receipt leaves the digest empty",
      trace([
        ...queued,
        batch([receipt("other")]),
        batch([direct]),
        batch(watch("other", [], true, time)),
      ]),
      true,
    ],
    [
      "a legacy receipt cannot retroactively promote an empty end",
      trace([
        ...queued,
        batch([E.WorkerInputDelivered.make(fields)]),
        batch([direct]),
        batch(watch("legacy", [], true, time)),
      ]),
      true,
    ],
    [
      "an exact receipt promotes and wakes",
      trace([...queued, batch([receipt("empty")]), batch(watch("reply", ["empty"], true, time))]),
      true,
    ],
  ]);
});

test("only a checked, readable previewless end gives a routine Watch its original ceiling", async () => {
  const ended = (id: string) =>
    E.TurnEnded.make({
      replyPreviewKnown: true,
      replyWithoutPreview: true,
      turn: turn(id, lead, null, time),
    });

  const empty = ended("rule");
  const reply = ended("reply");
  const queued = [batch([...started, attached]), batch([empty, reply])];

  const checked = E.LeadProseChecked.make({
    ...graph,
    ends: [
      { turnId: empty.turn.id, endedAt: time, readableWithoutPreview: false },
      { turnId: reply.turn.id, endedAt: time, readableWithoutPreview: true },
    ],
  });

  await expectVerdicts([
    [
      "unchecked reply is not yet a ceiling",
      trace([...queued, batch(watch("unchecked", ["reply"]))]),
      false,
    ],
    [
      "checked reply still cannot wake before its ceiling",
      trace([...queued, batch([checked]), batch(watch("early", ["reply"], true, time))]),
      false,
    ],
    [
      "checked reply wakes at the original ceiling without the empty end",
      trace([...queued, batch([checked]), batch(watch("on-time", ["reply"], true, ceiling))]),
      true,
    ],
  ]);
});

test("a page preserves unreceipted signals for the next Watch", async () => {
  const firstSignal = E.OperatorMessageSent.make({ ...direct, id: "signal-a", revision: 2 });
  const secondSignal = E.OperatorMessageSent.make({ ...direct, id: "signal-b", revision: 3 });

  const page = (id: string, snapshotRevision: number, signalRevisions: number[], more: boolean) =>
    batch(
      watch(id, [], true, time).map((event) => {
        if (!DomainEvent.guards.NavigatorWatched(event)) return event;

        const fields: PageFields = {};

        if (more) fields.more = true;

        return E.NavigatorWatched.make({
          ...event,
          ...fields,
          revision: snapshotRevision + 1,
          prefix: { snapshotRevision, turnEnds: [], questionKeys: [], signalRevisions },
        });
      })
    );

  const queued = [batch([...started, attached]), batch([firstSignal, secondSignal])];
  const first = page("first-page", 3, [2], true);

  await expectVerdicts([
    [
      "remaining signal survives first receipt",
      trace([...queued, first, page("second-page", 4, [3], false)]),
      true,
    ],
    [
      "receipt cannot erase unrendered remainder",
      trace([...queued, page("only-page", 3, [2], false)]),
      false,
    ],
    [
      "receipt cannot name a revision that sent no signal",
      trace([...queued, page("forged-page", 3, [1], true)]),
      false,
    ],
    [
      "receipt cannot name a signal a page already covered",
      trace([...queued, first, page("stale-page", 4, [2], false)]),
      false,
    ],
  ]);
});

test("a Harness question settled before its Watch is no longer owed (ENG-1375)", async () => {
  const requestId = RequestId.make("which-bucket");

  const asked = E.OperatorMessageSent.make({
    ...direct,
    id: "harness-question",
    revision: 2,
    harnessRequestId: requestId,
  });

  const answered = E.ApprovalResolved.make({
    sessionId: lead,
    requestId,
    decision: ApprovalDecision.cases.Answer.make({ text: "staging" }),
    resolvedBy: "desktop",
  });

  const start = [batch([...started, attached]), batch([asked])];
  const receipt = batch(watch("question-watch", [], true, time));

  const other = E.ApprovalResolved.make({ ...answered, requestId: RequestId.make("other") });

  await expectVerdicts([
    ["a pending question wakes", trace([...start, receipt]), true],
    ["an answered one does not", trace([...start, batch([answered]), receipt]), false],
    ["another request's answer changes nothing", trace([...start, batch([other]), receipt]), true],
  ]);
});

test("a steer prepares only the signals it names, by revision", async () => {
  const queued = [
    batch([...started, attached]),
    batch([E.TurnStarted.make({ turn: turn("in-flight", navigator) })]),
    batch([
      E.OperatorMessageSent.make({ ...direct, id: "signal-a", revision: 2 }),
      E.OperatorMessageSent.make({ ...direct, id: "signal-b", revision: 3 }),
    ]),
  ];

  const receipt = (revision: number) => ({
    ...graph,
    revision,
    navigatorSessionId: navigator,
    turnId: TurnId.make("in-flight"),
    leadTurnIds: [],
    steered: true,
    at: time,
  });

  const steer = (revision: number, signalRevisions: number[], more: boolean) => {
    const prepared = {
      ...receipt(revision),
      phase: "prepared" as const,
      prefix: {
        snapshotRevision: revision - 1,
        turnEnds: [],
        questionKeys: [],
        signalRevisions,
      },
    };

    return [
      batch([E.NavigatorWatched.make(more ? { ...prepared, more } : prepared)]),
      batch([E.NavigatorWatched.make({ ...receipt(revision + 1), preparedRevision: revision })]),
    ];
  };

  const first = steer(4, [2], true);

  await expectVerdicts([
    ["the pages cover both signals", trace([...queued, ...first, ...steer(6, [3], false)]), true],
    ["a forged revision", trace([...queued, ...steer(4, [1], true)]), false],
    ["a covered signal again", trace([...queued, ...first, ...steer(6, [2], false)]), false],
  ]);
});
