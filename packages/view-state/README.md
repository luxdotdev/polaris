# @polaris/view-state

Explicit view state for the Desktop App and the Mobile App ([ADR 0145](../../docs/adr/0145-a-view-chosen-by-several-values-goes-through-a-viewof-or-a-machine.md)). TypeScript, Effect and XState only: no React, no zustand, no Node API, no timer, so it runs on Hermes and never wakes an idle app.

The rule: **a view chosen by more than one value goes through a `viewOf` or a machine, with its enumeration or graph walk.** The survey behind it is `docs/research/implicit-state-machines.md`.

| Piece | Import | For |
|---|---|---|
| `forEveryCombination`, `combinations` | `@polaris/view-state/testing` | Proving a `viewOf` over every combination of its inputs |
| `ResourceView`, `resourceOf`, `feedStart`/`feedValue`/`feedEnd`/`feedReopen` | `@polaris/view-state` | A feed or store plus Connection State, resolved to Loading, Ready, Empty, Failed or Away |
| `RefusableView`, `refusableOf` | `@polaris/view-state` | The same, with a refusal (an old Daemon, a refused feed) told apart from a failure a Retry may fix |
| `askStart`, `askFor`, `askAgain`, `askAnswer`, `askStep`, `askOf` | `@polaris/view-state` | A one-shot request with Check again, or a watch with a manual Retry: a reply counts only for its own input and try |
| `answered`, `answerFor` | `@polaris/view-state` | An answer that belongs to the input it was asked for |
| `actionMachine`, `createActionStore` | `@polaris/view-state` | A user action (send, rename, cancel): idle, pending, done, failed, keyed by its record |
| `createMachineStore` | `@polaris/view-state` | The same keyed store for a flow's own machine (queued, sent, ambiguous…); `step` returns what it emitted |
| `rekey`, `forgetSettled` | both stores | A record whose key changes (a saved Request), and dropping records that are done |
| `createLatest` | `@polaris/view-state` | Dropping an answer whose request is no longer the current one |
| `walkMachine`, `renderEach` | `@polaris/view-state/testing` | Visiting every reachable state of a machine, and rendering each |

## A derived view: `viewOf` (09-2)

A view that depends only on current inputs is a pure function to a tagged union beside the component, rendered through one exhaustive `Match`. 09-2 is `PullReview`'s placeholder, which said "Waiting for a host" on a merged pull request: the sentence read `wait` and the checkout effect read `detail`, and nothing related the two.

```ts
type Placeholder = Data.TaggedEnum<{
  NoWorkspace: Record<never, never>;
  WaitingForHost: Record<never, never>;
  CheckingOut: Record<never, never>;
  AutoCheckout: Record<never, never>;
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

A Host with no Connection State yet reads as offline. A view that waits on its feed instead passes `unknownHost: "connected"`; `awayOf(connection, unknown)` is the same rule for a view that isn't a `ResourceView` (Requests' panel and sidebar).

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

## A machine's effects: `step` (Output's front tab)

`features/session/output/front/store.ts` kept its snapshots in zustand rather than `createMachineStore`, because `send` said only whether the machine took the event; the dot and the offer it emits were read off `transition` by hand. `step` returns them, with whether the snapshot changed:

```ts
const fronts = createMachineStore(frontMachine);

export const useFrontSnapshot = (key: string) =>
  useSyncExternalStore(fronts.subscribe, () => fronts.get(key));

export const sendFront = (key: string, event: FrontEvent): FrontEffects => {
  const { emitted } = fronts.step(key, event); // typed from the machine's `schemas.emitted`
  let dot: AgentTool | null = null;

  for (const e of emitted) if (e.type === "dot") dot = e.tool;

  return { dot, offer: emitted.some((e) => e.type === "offer") };
};
```

A step that is handled but leaves the state, context (compared by `Equal.equals`) and status as they were is not a change: the store keeps the old snapshot, so `useSyncExternalStore` sees the same object and listeners don't hear. That is what 20-6's `moveOne` compared by hand. `send` still answers `handled` alone. Keep the context to immutable plain records: `Equal.equals` caches what it compared, and a class instance with only private fields reads as equal to any other.

`MachineStore<S, E>` types a store for any machine; name the third parameter, `MachineStore<S, E, X>`, only to read `step`'s `emitted` typed. `createMachineStore` types it with `EmittedOf<M>`: xstate's own `EmittedFrom` reads the machine's type parameters by position, misses, and answers any event, so read emitted events through `EmittedOf` and never narrow them with a guard or a cast.

## A task a machine waits on: `settle`

A flow on its own machine sends `submit`, awaits a task, and sends the answer. If the task rejects, or throws before it returns its promise (`client()` gone, a bad argument), nothing answers and the machine stays in flight. `task().catch(…)` misses the second case. `settle` catches both, as `createActionStore.run` does:

```ts
if (!store.send(hostKey, { type: "read", token })) return;
const result = await settle(() => client().read(hostKey), rejected);

store.send(hostKey, result.ok ? { type: "answer", token, value: result.value } : { type: "fail", token, message: result.error.message });
```

## A key that changes, and records that are done: `rekey`, `forgetSettled` (08-1)

A Request's key changes when it is saved. `requests/model/send.ts` kept an alias map from each key to the slot its send lives in, so a reply in flight still found it. The store does that now:

```ts
/** Save or rename: the Request's send, in flight or answered, follows it; `from` starts fresh. */
export const moveSends = (at: RequestsSessionKey, from: string, to: string) =>
  sends.rekey(rawKey(at, from), rawKey(at, to));

export const runSend = (at: RequestsSessionKey, requestKey: string, task: () => Promise<Outcome<Send, IpcError>>) =>
  sends.run(rawKey(at, requestKey), task);
```

`to` takes `from`'s snapshot and replaces its own; a reply in flight for `to`'s own send is dropped (`run` answers `None`), and one for `from` lands on `to`. `createMachineStore` has the same `rekey`, without in-flight replies to move.

`keys()` lists the keys that hold a snapshot of their own, in the order they first did, so a caller never keeps a Set of them beside the store.

A keyed store never forgets on its own. `forgetSettled(where?)` drops every record that has nothing left to do: in the action store each one not pending, in a machine store each machine in a final state (the rename field's `handedOn` and `cancelled`, a send that `landed`). Call it where the records stop mattering, a closed session or a closed pane, never on a timer:

```ts
export const closeSession = (at: RequestsAt) =>
  sends.forgetSettled((key) => key.startsWith(`${sessionString(at)}\u0000`));
```

A send still pending stays, so its reply lands and `run` answers `Some`.

A machine reused per key has no final state: Accept's run resumes from `failed`, and a claim review leaves `settled` for the next claim. Pass its own rule for settled as the second argument:

```ts
/** The session closed: its finished and failed runs go; one still running keeps its reply. */
export const closeAcceptRuns = (hostKey: string, sessionId: string) =>
  runs.forgetSettled(
    (key) => key.startsWith(`${hostKey}/${sessionId}/`),
    (run) => run.value === "done" || run.value === "failed"
  );
```

## A refused feed: `refusableOf` (06-7, 18-2)

Exposure's view worked out `canRetry: error.code !== "Unsupported"` beside `Failed`; Home on the phone kept a `refused` flag beside its feed, because `resourceOf` had no word for a Daemon that refused it. `refusableOf` takes the rule and returns `Refused` for it:

```ts
const view = refusableOf(feed, host?.state, {
  isEmpty: (s) => s.value.services.length === 0,
  isRefusal: (error) => error.code === "Unsupported",
});

return RefusableView.$match(view, {
  Loading: () => <Mapping />,
  Ready: ({ value }) => <Routes snapshot={value} />,
  Empty: () => <NoServices />,
  Failed: ({ error }) => <Unavailable fact={exposureErrorFact(error)} onRetry={retry} />,
  Refused: ({ error }) => <Unavailable fact={exposureErrorFact(error)} />,
  Away: ({ connection, last }) => <HostAway state={connection} last={Option.getOrNull(last)} />,
});
```

Away still wins, so a refusal that arrives as the Host drops reads as Away. Every other combination reads exactly as `resourceOf`.

## A one-shot request with Check again: `ask…` (18-3, 17-6)

`useHarnessChoice` asked a Host for its Harnesses once per Host, kept `{ hostId, load }` so another Host's answer never showed, and bumped a `probe` counter for Check again; the model sheet kept `{ hostId, harness, epoch, asks }` and compared it field by field. An `AskState` is the input, the try, the retries for that input, and what the reply said:

```ts
const check = { hostId: host.hostId };
const [state, setState] = useState(() => askStart<typeof check, HostHarnesses, string>(check));
const current = askFor(state, check);

useEffect(() => {
  // Asks only while this try has no reply: a reconnect asks again for one cut off, never one answered.
  if (!host.connected || !isAsking(current, check)) return;
  const { ask, retries } = current;
  let live = true;

  setState((s) => askFor(s, ask.input));
  // The first ask for a Host reads the Daemon's cache; Check again asks for a fresh probe.
  void api.availability(ask.input.hostId, retries > 0).then(
    (report) => live && setState((s) => askAnswer(s, ask, { ok: true, value: report })),
    (failure) =>
      live && setState((s) => askAnswer(s, ask, { ok: false, error: failureText(failure) }))
  );

  return () => {
    live = false;
  };
}, [api, current.ask.attempt, host.connected]);

// Back to Checking, as NotReadyPanel expects, and always on the Host shown now.
const checkAgain = () => setState((s) => askAgain(askFor(s, check), { keep: "none" }));
// Ready carries the whole report: harnessOptions and notReadyHarnesses both read it.
const view = askOf(state, check, host.state);
```

- **Fenced twice.** A reply lands only for its own `ask` (input and attempt), and `live` drops a reply whose effect was cleaned up. A reply for an earlier try, or for an input asked before (even one asked again since: X, Y, X), changes nothing.
- **Reconnects.** `SheetHost` has no epoch, so a reconnect is not a new input: it asks again only for a try cut off before its reply, and an answered Host keeps its answer.
- **`retries`** counts Check again for this input and resets on a new one, so switching Hosts reads the cache; `ask.attempt` only fences.
- **Check again** keeps the last answer on show until its own lands (`askAgain(s)`), or drops it (`{ keep: "none" }`) when the view should go back to Checking.
- **`isAsking(state, input)`** is for one-shot asks: true until the try for `input` has its reply. A live watch never ends, so read `askOf`'s view instead.
- **Keep the whole reply.** `isEmpty` makes an answer `Empty`, so don't use it to fold a reply the view still reads (here `notReady`, each Harness's reason and fix) into nothing.

A watch with a manual Retry (06-7, 15-7) puts its whole subject and its epoch in the input and says which changes are the same subject, so a reconnect keeps the last value on show and another Workspace starts empty:

```ts
const input = { hostKey: at.hostKey, workspaceId: at.workspaceId, epoch };
const sameSubject = (a: typeof input, b: typeof input) =>
  a.hostKey === b.hostKey && a.workspaceId === b.workspaceId;
const view = askOf(state, input, host?.state, { sameSubject, isRefusal, isEmpty });
```

Each item goes through `askStep(state, ask, (f) => feedValue(f, item))`, with `askFor(s, input, { sameSubject })` wherever the state is stored; Retry is `askAgain`, so items from the watch before the Retry are dropped.

## An answer for its own input: `answerFor` (03-1, 14-9)

`useDescribe` kept `{ key, loaded }` and compared a joined string key at render; the simulator tab keyed a child's status by hub. `answered` keeps the input beside the answer and `answerFor` reads it only for an equal one (by `Equal.equals`; pass `same` for another rule). `Equal.equals` wants the exact shape: an object of a subtype (a `Hub` with an extra `kind`) never equals the plain input, though it typechecks, so build the input as a plain record or pass `same`:

```ts
const input = { hostKey, sessionId, source, table, sample };
const [answer, setAnswer] = useState<Answered<typeof input, Loaded<TableDetail>> | null>(null);

useEffect(() => {
  let live = true;
  void api.describe(at, input).then((result) => live && setAnswer(answered(input, loadedOf(result))));
  return () => void (live = false);
}, [api, hostKey, sessionId, source, table, sample, generation]);

// The tab before a switch never shows its answer, not even for one render.
return Option.getOrElse(answerFor(answer, input), () => LOADING);
```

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

Each store made after `trackStores()` is cleared by `clearStores()`, both from `@polaris/view-state/testing`. The Desktop App's and the Mobile App's test preloads call `trackStores()` before any test file loads and `clearStores()` after each test, so a module-level store never carries one test's records into the next. The app never calls `trackStores`, so it holds no list of stores.

`bun run --cwd packages/view-state test` runs both tiers: the unit tests and `src/action/store.tear.ts`, the model of the action store under two submits in one round, replies in any order, views unmounting between a send and its reply, forgotten records, records re-keyed mid-flight or by a listener as the submit is heard, and settled records forgotten in bulk. The model, not the store, decides whether a submit had to run and whether `run` may answer `Some`.
