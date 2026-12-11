/**
 * Constellation items in the Needs You inbox (Paper C5): one group per Lead, headed by the
 * Constellation mark and the Lead's name, its cards in the decided priority order (spec §5).
 */
import {
  AnswerAction,
  type AttemptId,
  type HarnessKind,
  MessageTarget,
  ReviewAction,
  SetConstellationStateAction,
  WorkerPlacement,
} from "@polaris/protocol";
import { Button, CodeWell, PixelHandIcon, Textarea, Tile } from "@polaris/ui";
import { Option } from "effect";
import { type ReactNode, useState } from "react";
import { age } from "../../../shell/copy.ts";
import { openSessionReview } from "../../../routes/review.ts";
import { useShellActions } from "../../../shell/hooks.ts";
import { ConstellationMark } from "../../sessions/glyphs.tsx";
import { sendConstellation } from "../../sessions/constellationApi.ts";
import {
  retrySetup,
  type SetupFact,
  setupExit,
  useConstellationActions,
} from "../../sessions/source.ts";
import type { ConstellationGroup, ConstellationItem } from "../model/constellation.ts";
import {
  type Answerable,
  cardOf,
  ConstellationCard,
  type Reach,
  type WorkerAttempt,
} from "../model/constellationCard.ts";
import { runCardAction, useCardBusy } from "../cardActions.ts";
import { offersAlwaysAllow } from "../../data/approval/decide.ts";
import { useOnSharedHost } from "../../sharing/index.ts";
import { approve, deny } from "../respond.ts";

interface CardProps {
  readonly harness: HarnessKind;
  readonly title: string;
  readonly since: string;
  readonly now: number;
  readonly kind: ConstellationItem["kind"];
  readonly children?: ReactNode;
}

const Card = ({ harness, title, since, now, kind, children }: CardProps) => (
  <div
    data-testid="constellation-card"
    data-kind={kind}
    className="rounded-card border-hairline bg-surface-raised flex flex-col gap-2.5 border p-3"
  >
    <div className="flex items-center gap-2.5">
      <Tile hue={harness} size={28}>
        <PixelHandIcon size={14} className="text-needs-you" />
      </Tile>
      <p className="text-label text-text-strong min-w-0 flex-1">{title}</p>
      <span className="text-caption text-text-subtle tabular shrink-0 self-start pt-0.5">
        {age(since, now)}
      </span>
    </div>
    {children}
  </div>
);

const Body = ({ children }: { readonly children: ReactNode }) => (
  <p className="text-caption text-text-default leading-[17px]">{children}</p>
);

const Actions = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex items-center gap-1.5">{children}</div>
);

/** A context meter: neutral, never a signal colour (rule/context-is-quiet). */
const Meter = ({ share }: { readonly share: number }) => (
  <div className="flex items-center gap-2.5">
    <span className="bg-fill-selected h-1 flex-1 overflow-clip rounded-full">
      <span
        className="bg-text-subtle block h-full rounded-full"
        style={{ width: `${Math.min(100, Math.round(share * 100))}%` }}
      />
    </span>
    <span className="text-caption text-text-default tabular">{Math.round(share * 100)}%</span>
  </div>
);

interface ItemProps {
  readonly group: ConstellationGroup;
  readonly item: ConstellationItem;
  readonly now: number;
}

const who = (item: ConstellationItem) => {
  if (item.kind === "navigator") return "The navigator";

  return item.taskId === null ? "The lead" : item.taskId;
};

/** Opens the Lead, focused on the item's Task; the Navigator's items open the Navigator. */
export const useOpen = (group: ConstellationGroup, item: ConstellationItem) => {
  const { selectSession } = useShellActions();
  const { focusTask } = useConstellationActions();
  const leadSessionId = group.view.constellation.leadSessionId;
  const navigatorId = item.kind === "navigator" ? (item.entry?.session.id ?? null) : null;

  return () => {
    selectSession({ hostKey: group.leadHostKey, sessionId: navigatorId ?? leadSessionId });

    if (item.taskId !== null)
      focusTask({ hostKey: group.leadHostKey, leadSessionId, taskId: item.taskId });
  };
};

/** Sends the worker back to a fresh session in the same worktree (spec §4, Send-back). */
const restartFresh = (group: ConstellationGroup, attempt: WorkerAttempt, reason: string) =>
  sendConstellation(
    group.leadHostKey,
    "constellation.review",
    {
      constellationId: group.view.constellation.id,
      attemptId: attempt.id,
      revision: attempt.revision,
      action: ReviewAction.cases.SendBack.make({
        reason,
        worker: WorkerPlacement.cases.New.make({
          hostId: attempt.hostId,
          worktree: attempt.worktree,
          branch: attempt.branch,
        }),
      }),
    },
    "Couldn't restart it"
  );

interface CardActionProps extends ItemProps {
  /** Runs the card's action unless one is in flight; true when it landed. */
  readonly act: (task: () => Promise<boolean>) => Promise<boolean>;
  readonly busy: boolean;
}

const Approval = ({
  item,
  now,
  act,
  busy,
  hostKey,
  sessionId,
  request,
}: CardActionProps & Reach & { readonly request: ConstellationItem["request"] & object }) => {
  const { selectSession } = useShellActions();
  const theirs = useOnSharedHost(hostKey);
  const target = { hostKey, sessionId, request };

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "claude"}
      title={`${who(item)} wants to run`}
      since={item.since}
      now={now}
    >
      <CodeWell size="sm" className="border-transparent">
        {request.detail ?? request.title}
      </CodeWell>
      <Actions>
        <Button
          variant="primary"
          size="xs"
          disabled={busy}
          onClick={() => void act(() => approve(target, false, () => selectSession(target)))}
        >
          Approve
        </Button>
        {offersAlwaysAllow(request, theirs) ? (
          <Button
            size="xs"
            className="px-2"
            disabled={busy}
            onClick={() => void act(() => approve(target, true))}
          >
            Always here
          </Button>
        ) : null}
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="xs"
          className="px-1.5"
          disabled={busy}
          onClick={() => void act(() => deny(target, () => selectSession(target)))}
        >
          Deny
        </Button>
      </Actions>
    </Card>
  );
};

/** A Secret Request: its label, and the session whose card takes the value (ADR 0089). */
const Secret = ({
  item,
  now,
  hostKey,
  sessionId,
  request,
}: ItemProps & Reach & { readonly request: ConstellationItem["request"] & object }) => {
  const { selectSession } = useShellActions();

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "claude"}
      title={`${who(item)} is asking for a secret`}
      since={item.since}
      now={now}
    >
      <Body>{request.title}</Body>
      <Actions>
        <Button size="xs" onClick={() => selectSession({ hostKey, sessionId })}>
          Answer in the conversation
        </Button>
      </Actions>
    </Card>
  );
};

const AnswerField = ({
  group,
  item,
  act,
  busy,
  answer,
  onDone,
}: CardActionProps & { readonly answer: Answerable; readonly onDone: () => void }) => {
  const [text, setText] = useState("");

  const send = async () => {
    const sent = await act(() =>
      sendConstellation(
        group.leadHostKey,
        "constellation.answer",
        {
          constellationId: group.view.constellation.id,
          action: AnswerAction.cases.Question.make({
            attemptId: answer.attemptId,
            questionId: answer.question.id,
            text: text.trim(),
          }),
        },
        "Couldn't answer"
      )
    );

    if (sent) onDone();
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Textarea
        autoFocus
        aria-label={`Answer ${who(item)}`}
        value={text}
        readOnly={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim() !== "") void send();
        }}
        className="text-caption min-h-[56px]"
      />
      <Actions>
        <Button
          variant="primary"
          size="xs"
          disabled={busy || text.trim() === ""}
          onClick={() => void send()}
        >
          Send to {who(item)}
        </Button>
        <Button variant="ghost" size="xs" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
        <span className="text-caption text-text-subtle ml-auto">the lead is told</span>
      </Actions>
    </div>
  );
};

const fromClaim = (item: ConstellationItem) =>
  item.worker?.attempt.claim?.questions.some((q) => q.id === item.question?.id) === true;

const Question = (
  props: CardActionProps & { readonly text: string; readonly answer: Option.Option<Answerable> }
) => {
  const { group, item, now, text, answer } = props;
  const open = useOpen(group, item);
  // The question being answered, by id: a new question never opens with the last one's field.
  const [answering, setAnswering] = useState<string | null>(null);
  const field = Option.filter(answer, (a) => a.question.id === answering);

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "claude"}
      title={`${who(item)} asks you`}
      since={item.since}
      now={now}
    >
      <p className="text-label text-text-default">{text}</p>
      {Option.isSome(field) ? (
        <AnswerField
          key={field.value.question.id}
          {...props}
          answer={field.value}
          onDone={() => setAnswering(null)}
        />
      ) : (
        <Actions>
          {Option.isNone(answer) ? (
            <Button size="xs" onClick={open}>
              Open {who(item)}
            </Button>
          ) : (
            <Button size="xs" onClick={() => setAnswering(answer.value.question.id)}>
              Answer
            </Button>
          )}
          {fromClaim(item) ? (
            <span className="text-caption text-text-subtle">from {who(item)}'s claim</span>
          ) : null}
        </Actions>
      )}
    </Card>
  );
};

const Unclaimed = ({
  group,
  item,
  now,
  act,
  busy,
  restart,
}: CardActionProps & { readonly restart: Option.Option<WorkerAttempt> }) => {
  const open = useOpen(group, item);

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "claude"}
      title={`${who(item)} stopped without reporting back`}
      since={item.since}
      now={now}
    >
      <Body>Reminded once, then ended again. The lead knows.</Body>
      <Actions>
        <Button size="xs" onClick={open}>
          Open {who(item)}
        </Button>
        {Option.match(restart, {
          onNone: () => null,
          onSome: (attempt) => (
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() =>
                void act(() =>
                  restartFresh(group, attempt, "Stopped without reporting back; start again fresh.")
                )
              }
            >
              Restart fresh
            </Button>
          ),
        })}
      </Actions>
    </Card>
  );
};

/** Worktree setup failed before the Attempt (it ranks with "stopped without reporting back"). */
const SetupFailed = ({
  group,
  item,
  now,
  act,
  busy,
  setup,
}: CardActionProps & { readonly setup: SetupFact }) => {
  const open = useOpen(group, item);

  const retry = () =>
    void act(() =>
      sendConstellation(
        group.leadHostKey,
        "constellation.dispatch",
        retrySetup(setup, group.view.constellation.hostId),
        `Couldn't retry ${who(item)}`
      )
    );

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "codex"}
      title={`${who(item)} setup failed`}
      since={item.since}
      now={now}
    >
      <Body>
        <span className="font-mono">{setup.run.command}</span> {setupExit(setup.run)}
        {setup.remoteHost === null ? null : (
          <span className="text-text-subtle"> · on {setup.remoteHost}</span>
        )}
        . No worker slot was used.
      </Body>
      <Actions>
        <Button size="xs" disabled={busy} onClick={retry}>
          Retry
        </Button>
        <Button variant="ghost" size="xs" onClick={open}>
          Open the log
        </Button>
      </Actions>
    </Card>
  );
};

/** A worker holding its slot with no first Turn (ENG-264): Start sends its brief, once. */
const Stalled = ({
  group,
  item,
  now,
  act,
  busy,
  start,
}: CardActionProps & {
  readonly start: Option.Option<{ readonly hostKey: string; readonly attemptId: AttemptId }>;
}) => {
  const open = useOpen(group, item);

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "codex"}
      title={`${who(item)} stalled`}
      since={item.since}
      now={now}
    >
      <Body>
        It holds a worker slot but its first turn never started, so other workers wait. Start sends
        its brief once.
      </Body>
      <Actions>
        {Option.match(start, {
          onNone: () => null,
          onSome: ({ hostKey, attemptId }) => (
            <Button
              size="xs"
              disabled={busy}
              onClick={() =>
                void act(() =>
                  sendConstellation(
                    hostKey,
                    "constellation.worker.start",
                    { constellationId: group.view.constellation.id, attemptId },
                    `Couldn't start ${who(item)}`
                  )
                )
              }
            >
              Start
            </Button>
          ),
        })}
        <Button variant={Option.isNone(start) ? "secondary" : "ghost"} size="xs" onClick={open}>
          Open {who(item)}
        </Button>
      </Actions>
    </Card>
  );
};

const Stale = ({ group, item, now }: ItemProps) => {
  const open = useOpen(group, item);

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "codex"}
      title={`${who(item)} went stale`}
      since={item.since}
      now={now}
    >
      <Body>
        Its host is offline. The attempt waits; it never settles by itself. Stop it from the
        constellation to restart it elsewhere.
      </Body>
      <Actions>
        <Button size="xs" onClick={open}>
          Open {who(item)}
        </Button>
      </Actions>
    </Card>
  );
};

/** A Claim the user decides: the Lead handed it up (and why), or the Constellation is paused. */
const Claim = ({
  group,
  item,
  now,
  review,
}: ItemProps & { readonly review: Option.Option<Reach> }) => {
  const actions = useShellActions();
  const open = useOpen(group, item);
  const attempt = item.worker?.attempt;
  const handedUp = item.worker?.state === "handed-up";
  const head = attempt?.claim?.head.slice(0, 7);

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "codex"}
      title={handedUp ? `The lead handed ${who(item)}'s claim to you` : `${who(item)} claimed`}
      since={attempt?.handedUpAt ?? item.since}
      now={now}
    >
      <Body>
        {handedUp
          ? (attempt?.handedUpReason ?? "It can't decide it.")
          : "The constellation is paused, so this claim waits on you."}
        {head === undefined ? null : <span className="text-text-subtle font-mono"> · {head}</span>}
      </Body>
      <Actions>
        {Option.match(review, {
          // Its worker's Host isn't known here: the lead has it.
          onNone: () => (
            <Button size="xs" onClick={open}>
              Open {who(item)}
            </Button>
          ),
          onSome: ({ hostKey, sessionId }) => (
            <Button size="xs" onClick={() => openSessionReview(actions, hostKey, sessionId)}>
              Review {who(item)}
            </Button>
          ),
        })}
      </Actions>
    </Card>
  );
};

const WorkerContext = ({
  group,
  item,
  now,
  act,
  busy,
  share,
  attempt,
}: CardActionProps & {
  readonly share: number;
  readonly attempt: Option.Option<WorkerAttempt>;
}) => {
  const compact = (id: AttemptId) =>
    void act(() =>
      sendConstellation(
        group.leadHostKey,
        "constellation.message",
        {
          constellationId: group.view.constellation.id,
          target: MessageTarget.cases.Worker.make({ attemptId: id }),
          text: "Your context is nearly full: compact it, then carry on with your Task.",
        },
        "Couldn't ask it to compact"
      )
    );

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "codex"}
      title={`${who(item)} is near its context limit`}
      since={item.since}
      now={now}
    >
      <Meter share={share} />
      {Option.match(attempt, {
        onNone: () => null,
        onSome: (worker) => (
          <Actions>
            <Button size="xs" disabled={busy} onClick={() => compact(worker.id)}>
              Compact
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() =>
                void act(() =>
                  restartFresh(group, worker, "Context nearly full; carry on in a fresh session.")
                )
              }
            >
              Fresh session
            </Button>
          </Actions>
        ),
      })}
    </Card>
  );
};

/** A Watch Turn's decision (ADR 0124): the Navigator asked in its transcript, so the card opens it. */
const NavigatorDecision = ({ group, item, now }: ItemProps) => {
  const open = useOpen(group, item);

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "claude"}
      title="The navigator needs a decision"
      since={item.since}
      now={now}
    >
      <Actions>
        <Button size="xs" onClick={open}>
          Open the navigator
        </Button>
      </Actions>
    </Card>
  );
};

/** It waits on you, but this Client can't act on it (its Host isn't known here): open the lead. */
const OpenOnly = ({ group, item, now }: ItemProps) => {
  const open = useOpen(group, item);

  return (
    <Card
      kind={item.kind}
      harness={item.entry?.session.harness ?? "claude"}
      title={`${who(item)} needs you`}
      since={item.since}
      now={now}
    >
      <Actions>
        <Button size="xs" onClick={open}>
          Open {who(item)}
        </Button>
      </Actions>
    </Card>
  );
};

const LeadContext = ({
  group,
  item,
  now,
  act,
  busy,
  share,
}: CardActionProps & { readonly share: number }) => (
  <Card
    kind={item.kind}
    harness={item.entry?.session.harness ?? "claude"}
    title="The lead is near its context limit"
    since={item.since}
    now={now}
  >
    <Meter share={share} />
    <Actions>
      <Button
        size="xs"
        disabled={busy}
        onClick={() =>
          void act(() =>
            sendConstellation(
              group.leadHostKey,
              "constellation.set_state",
              {
                constellationId: group.view.constellation.id,
                action: SetConstellationStateAction.cases.HandOver.make({
                  summary: "",
                  interrupt: false,
                }),
              },
              "Couldn't hand over"
            )
          )
        }
      >
        Hand over
      </Button>
      <span className="text-caption text-text-subtle">after its turn ends</span>
    </Actions>
  </Card>
);

/** One card per item, chosen by `cardOf`; its actions run one at a time. */
const Item = (props: ItemProps) => {
  const { key } = props.item;
  const busy = useCardBusy(key);

  const shared = {
    ...props,
    busy,
    act: (task: () => Promise<boolean>) => runCardAction(key, task),
  };

  return ConstellationCard.$match(cardOf(props.item), {
    Approval: (card) => <Approval {...shared} {...card} />,
    Secret: (card) => <Secret {...props} {...card} />,
    Question: (card) => <Question {...shared} {...card} />,
    NavigatorDecision: () => <NavigatorDecision {...props} />,
    Claim: (card) => <Claim {...props} {...card} />,
    Unclaimed: (card) => <Unclaimed {...shared} {...card} />,
    SetupFailed: (card) => <SetupFailed {...shared} {...card} />,
    Stale: () => <Stale {...props} />,
    Stalled: (card) => <Stalled {...shared} {...card} />,
    WorkerContext: (card) => <WorkerContext {...shared} {...card} />,
    LeadContext: (card) => <LeadContext {...shared} {...card} />,
    OpenOnly: () => <OpenOnly {...props} />,
  });
};

const leadName = (group: ConstellationGroup) =>
  group.lead?.session.title || `${group.view.constellation.name} lead`;

export const ConstellationGroups = ({
  groups,
  now,
}: {
  readonly groups: ReadonlyArray<ConstellationGroup>;
  readonly now: number;
}) =>
  groups.map((group) => (
    <section
      key={group.key}
      data-testid="constellation-needs-you"
      aria-label={leadName(group)}
      className="flex flex-col gap-2"
    >
      <h3 className="text-caption text-text-subtle flex items-center gap-1.5 px-1.5 pt-1.5">
        <ConstellationMark size={14} />
        <span className="truncate">{leadName(group)}</span>
      </h3>
      {group.items.map((item) => (
        <Item key={item.key} group={group} item={item} now={now} />
      ))}
    </section>
  ));
