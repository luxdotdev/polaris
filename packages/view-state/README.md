# @polaris/view-state

Explicit view state for the Desktop App and the Mobile App ([ADR 0145](../../docs/adr/0145-a-view-chosen-by-several-values-goes-through-a-viewof-or-a-machine.md)). TypeScript, Effect and XState only: no React, no zustand, no Node API, no timer, so it runs on Hermes and never wakes an idle app.

The rule: **a view chosen by more than one value goes through a `viewOf` or a machine, with its enumeration or graph walk.** The survey behind it is `docs/research/implicit-state-machines.md`.

| Piece | Import | For |
|---|---|---|
| `forEveryCombination`, `combinations` | `@polaris/view-state/testing` | Proving a `viewOf` over every combination of its inputs |
| `ResourceView`, `resourceOf`, `feedStart`/`feedValue`/`feedEnd`/`feedReopen` | `@polaris/view-state` | A feed or store plus Connection State, resolved to Loading, Ready, Empty, Failed or Away |
| `actionMachine`, `createActionStore` | `@polaris/view-state` | A user action (send, rename, cancel): idle, pending, done, failed, keyed by its record |
| `createMachineStore` | `@polaris/view-state` | The same keyed store for a flow's own machine (queued, sent, ambiguous…) |
| `createLatest` | `@polaris/view-state` | Dropping an answer whose request is no longer the current one |
| `walkMachine`, `renderEach` | `@polaris/view-state/testing` | Visiting every reachable state of a machine, and rendering each |

## A derived view: `viewOf` (09-2)

A view that depends only on current inputs is a pure function to a tagged union beside the component, rendered through one exhaustive `Match`. 09-2 is `PullReview`'s placeholder, which said "Waiting for a host" on a merged pull request: the sentence read `wait` and the checkout effect read `detail`, and nothing related the two.

```ts
type Placeholder = Data.TaggedEnum<{
  NoWorkspace: {};
  WaitingForHost: {};
  CheckingOut: {};
  AutoCheckout: {};
  Blocked: { readonly blocker: ReviewCheckoutBlocker | undefined };
  NotCheckedOut: { readonly reason: "closed" | "detail-failed" | "loading" };
}>;

const Placeholder = Data.taggedEnum<Placeholder>();

export interface CheckoutInput {
  readonly wait: CheckoutWait["kind"];
  readonly detail: "loading" | "open" | "closed" | "error";
  readonly place: "none" | "connected" | "away";
  /** `autoCheckout.ts`'s `asked`, made reactive: this pull request was already checked out once. */
  readonly alreadyAsked: boolean;
}

// One function decides from every input, so the sentence and the effect can't disagree.
export const placeholderOf = (input: CheckoutInput): Placeholder => …;
```

```ts
import { forEveryCombination } from "@polaris/view-state/testing";

test("a closed pull request never waits for a host, and only an unasked open one checks out", () => {
  forEveryCombination(
    {
      wait: ["none", "fetching", "failed"],
      detail: ["loading", "open", "closed", "error"],
      place: ["none", "connected", "away"],
      alreadyAsked: [false, true],
    },
    (input) => {
      const tag = placeholderOf(input)._tag;

      if (input.detail === "closed") expect(tag).not.toBe("WaitingForHost");

      if (tag === "AutoCheckout") expect([input.detail, input.alreadyAsked]).toEqual(["open", false]);
    }
  );
});
```

Inline domains keep their literals, so no `as const`; an empty domain throws rather than passing with nothing checked. A failure names every failed combination (`3 of 36 combinations failed: wait="none", detail="closed", place="connected" …`). Use a Tear `*.prop.test.ts` only when an input is unbounded (a list, a string, a count).

## A resource and its Host (15-7)

`useVulnerabilityBook` kept `loading | ready | failed` in `useState` and Host away in a ref synced by an effect, so a watch that ended while the Host was away set nothing and the panel stayed blank. Fold the watch into a `FeedState` and resolve it with the Connection State at render:

```ts
const host = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.status);
const epoch = host?.epoch ?? 0;
const [watch, setWatch] = useState({ epoch, feed: feedStart<VulnerabilityBook, IpcError>() });

// A new epoch reopens the feed in this render: the old epoch's end is gone before resourceOf runs.
const feed = watch.epoch === epoch ? watch.feed : feedReopen(watch.feed);

useEffect(() => {
  let book = EMPTY_BOOK;
  const step = (next: (f: typeof feed) => typeof feed) =>
    setWatch((w) => ({ epoch, feed: next(w.epoch === epoch ? w.feed : feedReopen(w.feed)) }));

  step((f) => f);
  return api.watch(at, {
    next: (item) => step((f) => feedValue(f, (book = foldFeed(book, item)))),
    end: (error) => step((f) => feedEnd(f, error)),
  });
}, [api, at.hostKey, at.workspaceId, epoch]);

const view = resourceOf(feed, host?.state, {
  isEmpty: (b) => b.vulnerabilities.length === 0 && b.sweeps.length === 0,
});

return ResourceView.$match(view, {
  Loading: () => <Reading />,
  Ready: ({ value }) => <Workbench book={value} />,
  Empty: () => <NothingRecorded />,
  Failed: ({ error }) => <Unavailable fix={error.fix} />,
  Away: ({ connection, last }) => <HostAway state={connection} book={Option.getOrNull(last)} />,
});
```

A reconnect goes Away{last} → Ready{last} (the reopened feed keeps the old book, as `hooks.tsx` did) → Ready on the new watch's first value; it never flashes Failed and never drops to Loading. Use `feedStart` only when the subject changes (another Workspace), never for a new epoch of the same watch.

Away wins over everything else, so an end that arrives after the Host dropped reads as Away, never as a failure, and nothing depends on an effect having run first. A clean end with nothing in it is Empty, not a Loading that never ends.

## An action (08-1)

⌘↵ sent a Request twice: `send()` had no in-flight guard and `sending` was one flag per Agent Session. Keep one store per kind of action, outside any component, keyed by the record the action is on:

```ts
// requests/model/send.ts
export const sends = createActionStore<RequestSend, IpcError>({
  defect: (cause) => ({ code: "Unknown", message: String(cause) }),
});

const keyOf = (at: RequestsAt, request: string) => `${at.hostKey}/${at.sessionId}/${request}`;

export const send = (at: RequestsAt, request: string, input: SendInput) =>
  sends.run(keyOf(at, request), () => api.send(at, input));

/** The session closed: its Requests' sends go, and their late replies are dropped. */
export const closeSession = (at: RequestsAt) =>
  sends.forgetWhere((key) => key.startsWith(`${at.hostKey}/${at.sessionId}/`));

export const useSend = (at: RequestsAt, request: string) => {
  const key = keyOf(at, request);

  return useSyncExternalStore(sends.subscribe, () => sends.get(key));
};

// SendPane, from the store alone: the last answer stays under a resend and after a failed one.
const shown = (s: ActionSnapshot<RequestSend, IpcError>) => ({
  sending: s.value === "pending",
  last: Option.getOrNull(s.context.value),
  error: Option.getOrNull(s.context.error),
});
```

A second `send` while one is pending returns `None` without calling the task, and so does a send whose reply was dropped (its record forgotten), so a caller's toast never fires for a gone record. The snapshot outlives the pane, so a remounted pane still shows "Sending", and Request B never shows Request A's answer. `context.value` is the last answer: kept through a resend and a failed resend, cleared by `reset`. `sends.reset(key)` dismisses a failure; `sends.forget(key)` drops a deleted record; `sends.clear()` is a test's teardown. Only `run` submits, so attempts never collide. In the Mobile App the hook is the same.

The action machine has exactly four states. **A flow with more (queued while the Host is away, sent but unconfirmed, ambiguous) writes its own machine**, as Output's front tab does in `apps/desktop/src/renderer/features/session/output/front/`, keeps its snapshots in `createMachineStore(machine)` (the same `get`, `subscribe`, `send`, `forget`, `forgetWhere`, `clear`) and walks it with `walkMachine`.

## Latest wins (09-7)

The Risk Summary ran again on every new head with no token, so an older run that answered last overwrote the newer one. One `Latest` per kind of request, slotted by subject:

```ts
const runs = createLatest<string>();

export const runRiskSummary = async (subjectKey: string, request: RiskRequest) => {
  const answer = await runs.run(subjectKey, () => polaris().request("review.runRiskSummary", payloadOf(request)));

  if (Option.isNone(answer)) return; // a newer request or a closed Review owns the slot now
  …set and watch as before
};

// useRiskSummary's cleanup
return () => {
  runs.cancel(subjectKey);
  stopWatching(subjectKey);
};
```

`begin` and `isCurrent` are there when the answer arrives through a callback rather than a promise.

## Walking a machine

```ts
import { renderEach, walkMachine } from "@polaris/view-state/testing";

const walk = walkMachine(machine, { events: EVENTS });

for (const { state, event, nextState } of walk.edges) …  // a rule for every event in every state
for (const { snapshot, rendered } of renderEach(walk, (s) => render(<Pane snapshot={s} />))) …
```

`events` lists each event once per payload that changes the outcome (`eventsIn` picks them per state instead); `serialize` (by default the value and the context as JSON) says when two snapshots are the same state. Each edge carries the `actions` its step emitted (`enq.emit`), so a test checks effects without stepping again. For a context that grows without bound (a counter, a queue), offer no events past a bound (`eventsIn: (s) => (s.context.n >= 3 ? [] : EVENTS)`); `limit` makes a walk that would never end throw instead. `src/action/machine.test.ts` and `src/graph.test.ts` are the worked examples.

## Tests

`bun run --cwd packages/view-state test` runs both tiers: the unit tests and `src/action/store.tear.ts`, the model of the action store under two submits in one round, replies in any order, views unmounting between a send and its reply, and forgotten records. The model, not the store, decides whether a submit had to run and whether `run` may answer `Some`.
