/**
 * Test helpers: Agent Sessions sharing one real checkout, step by step. Each Turn takes real
 * checkpoints, and its items carry what the drivers and the Daemon record. Not used at runtime.
 */
import { existsSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  Actor,
  AgentSession,
  CommandId,
  DomainEvent,
  filePatch,
  type FilePatch,
  GitDiffSpec,
  SessionId,
  Subagent,
  SubagentId,
  type Timestamp,
  Turn,
  TurnId,
  TurnItem,
  TurnTrigger,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, ManagedRuntime } from "effect";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- a fake channel for tests, not a service of the Daemon.
import { makeFakeBlobChannel } from "../../files/testing.ts";
import { RequestShare } from "../../shares/connection.ts";
import { EventStore } from "../../store/EventStore.ts";
import { captureCheckpoint } from "../Checkpoints.ts";
import { handleGitDiff } from "../GitRpcs.ts";
import { snapshotTree } from "../snapshot.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- makeRepo creates a scratch Git fixture, not an Effect service.
import { makeRepo, removeTempDir, write } from "../testing.ts";
import { treeChanges } from "../treeChanges.ts";

const workspaceId = WorkspaceId.make("w-shared");

const START = Date.parse("2026-12-01T09:00:00.000Z");

const blobs = makeFakeBlobChannel();

/** What the Share gate puts on a Teammate's request it let through. */
export const TEAMMATE = {
  actor: Actor.cases.Client.make({}),
  grant: ["read"],
  role: "commenter",
} satisfies RequestShare["Service"];

type Runtime = ManagedRuntime.ManagedRuntime<EventStore, never>;

export interface Edit {
  readonly from: string;
  readonly to: string;
}

/** What a `git.diff` answers, read as a Client shows it. */
export interface Panel {
  /** Each shown file's added (`+`) and removed (`-`) lines. */
  readonly files: Record<string, ReadonlyArray<string>>;
  /** The files marked as changed by others too, with their titles. */
  readonly marked: Record<string, ReadonlyArray<string>>;
  /** The files listed apart, with who changed them; null when the answer lists none. */
  readonly others: Record<string, ReadonlyArray<string>> | null;
}

/** Who acts, when it isn't the session's current Turn itself. */
interface Agent {
  readonly subagentId?: SubagentId;
  readonly turn?: Turn;
}

interface SessionOptions {
  /** Its Workspace, when it isn't the checkout's (`SharedCheckout.workspace`). */
  readonly workspace?: WorkspaceId;
  readonly title?: string;
  /** Its directory, inside or around the checkout. */
  readonly cwd?: string;
  /** Set for a Polaris Subagent. */
  readonly parent?: SharedSession;
}

/** One session of the checkout; its steps run at once, on the checkout's own clock. */
export class SharedSession {
  readonly turns: Array<Turn> = [];
  /** How its file tools write the checkout's root. */
  rootAs: string;
  private readonly helpers = new Map<SubagentId, ConstructorParameters<typeof Subagent>[0]>();
  /** The current Turn as it started. */
  private started: ConstructorParameters<typeof Turn>[0] | null = null;

  constructor(
    readonly checkout: SharedCheckout,
    readonly id: SessionId,
    readonly cwd: string
  ) {
    this.rootAs = checkout.root;
  }

  private get turn(): Turn {
    return this.turns.at(-1)!;
  }

  /** Starts a Turn, or a new one after `end`; `continued` as the Harness does, with no checkpoint. */
  async start({
    continued = false,
    ended,
  }: {
    readonly continued?: boolean;
    /** The background tasks whose end the Harness reports with it. */
    readonly ended?: ReadonlyArray<string>;
  } = {}): Promise<this> {
    const id = TurnId.make(`${this.id}-t${this.turns.length}`);
    const before = continued ? null : await this.checkpoint(id, "before");

    this.started = {
      id,
      sessionId: this.id,
      index: this.turns.length,
      prompt: `prompt ${this.turns.length}`,
      trigger:
        continued || ended !== undefined
          ? TurnTrigger.cases.BackgroundTasksReported.make({
              tasks: (ended ?? []).map((task) => ({ id: task, kind: "command" as const })),
            })
          : null,
      attachments: [],
      model: null,
      effort: null,
      status: "working",
      checkpointBefore: before,
      checkpointAfter: null,
      startedAt: this.checkout.tick(),
      endedAt: null,
    };
    const turn = new Turn(this.started);

    this.turns.push(turn);
    await this.checkout.commit(DomainEvent.cases.TurnStarted.make({ turn }));

    return this;
  }

  /** Its file tool replaces `from` with `to` in a file. */
  async edit(path: string, { from, to }: Edit, subagentId?: SubagentId, turn?: Turn) {
    const text = this.checkout.read(path).replace(from, to);

    await this.fileTool("modify", path, text, filePatch(from, to), subagentId, turn);
  }

  /** Its file tool writes a new file. */
  async create(path: string, text: string, subagentId?: SubagentId, turn?: Turn) {
    await this.fileTool("add", path, text, filePatch("", text), subagentId, turn);
  }

  /** `create` whose record comes late: the file is written now, the item when the answer is called. */
  creating(path: string, text: string, by: Agent = {}): () => Promise<void> {
    return this.writing("add", path, text, filePatch("", text), by.subagentId, by.turn);
  }

  /** `create` known by the file's name alone. */
  async createNamed(path: string, text: string, { subagentId, turn }: Agent = {}) {
    await this.fileTool("add", path, text, undefined, subagentId, turn);
  }

  private fileTool(...tool: Parameters<SharedSession["writing"]>) {
    return this.writing(...tool)();
  }

  private writing(
    kind: "add" | "modify",
    path: string,
    text: string,
    patch: FilePatch | undefined,
    subagentId: SubagentId | null = null,
    turn: Turn = this.turn
  ) {
    const startedAt = this.checkout.tick();
    const change = { path: `${this.rootAs}/${path}`, kind };

    this.checkout.write(path, text);

    return () =>
      this.item(
        TurnItem.cases.FileChange.make({
          id: this.checkout.next(),
          startedAt,
          changes: [patch === undefined ? change : { ...change, patch }],
          status: "completed",
        }),
        subagentId,
        turn
      );
  }

  /** A shell command: `run` is all that happens while it does, whoever does it. */
  async command(
    run: () => Promise<void> | void,
    { patches = true, command = "make" }: { patches?: boolean; command?: string } = {}
  ) {
    const startedAt = this.checkout.tick();
    const before = await snapshotTree(this.checkout.root);
    await run();
    const after = await snapshotTree(this.checkout.root);

    const { changes, more } = await treeChanges(before!.root, before!.tree, after!.tree, {
      patches,
    });

    const ran = {
      id: this.checkout.next(),
      startedAt,
      command,
      cwd: this.cwd,
      output: "",
      exitCode: 0,
      status: "completed" as const,
      changes,
    };

    await this.item(
      TurnItem.cases.CommandExecution.make(more > 0 ? { ...ran, moreChanges: more } : ran)
    );
  }

  /** A command with no evidence of what it did, as Codex's are. */
  async blindCommand(
    run: () => void,
    {
      command = "make",
      backgroundTaskId = null,
      subagentId,
      turn,
    }: Agent & { command?: string; backgroundTaskId?: string | null } = {}
  ) {
    const startedAt = this.checkout.tick();
    run();
    await this.item(
      TurnItem.cases.CommandExecution.make({
        id: this.checkout.next(),
        startedAt,
        command,
        cwd: this.cwd,
        output: "",
        exitCode: 0,
        status: "completed",
        backgroundTaskId,
      }),
      subagentId,
      turn
    );
  }

  /** The agent speaks: whatever it ran has returned. */
  async say(text = "Done.") {
    await this.item(
      TurnItem.cases.AssistantMessage.make({
        id: this.checkout.next(),
        startedAt: this.checkout.tick(),
        text,
      })
    );
  }

  /** A Harness Subagent of the current Turn, which may outlive it. */
  async subagent(): Promise<SubagentId> {
    const id = SubagentId.make(`${this.id}-a${this.helpers.size}`);

    const started = {
      id,
      sessionId: this.id,
      turnId: this.turn.id,
      parentItemId: null,
      title: "Helper",
      agent: null,
      model: null,
      status: "working" as const,
      startedAt: this.checkout.tick(),
      endedAt: null,
    };

    this.helpers.set(id, started);
    await this.checkout.commit(
      DomainEvent.cases.SubagentStarted.make({ subagent: new Subagent(started) })
    );

    return id;
  }

  /** One of its Harness Subagents ends; `interrupted`, whatever it was at is never recorded. */
  async endSubagent(id: SubagentId, status: "completed" | "interrupted" = "completed") {
    const started = this.helpers.get(id)!;

    await this.checkout.commit(
      DomainEvent.cases.SubagentEnded.make({
        subagent: new Subagent({ ...started, status, endedAt: this.checkout.tick() }),
      })
    );
  }

  private async item(item: TurnItem, subagentId: SubagentId | null = null, turn: Turn = this.turn) {
    await this.checkout.commit(
      DomainEvent.cases.TurnItemCompleted.make({
        sessionId: this.id,
        turnId: turn.id,
        item,
        subagentId,
      })
    );
  }

  async end(status: "completed" | "interrupted" = "completed"): Promise<this> {
    const checkpointAfter = await this.checkpoint(this.turn.id, "after");

    const turn = new Turn({
      ...this.started!,
      status,
      checkpointAfter,
      endedAt: this.checkout.tick(),
    });

    this.turns.splice(-1, 1, turn);
    await this.checkout.commit(DomainEvent.cases.TurnEnded.make({ turn }));

    return this;
  }

  /** What a Client shows of its latest Turn, or of all of them. */
  async panel(scope: "turn" | "session" = "turn"): Promise<Panel> {
    return (await this.diff(scope)).panel;
  }

  /** The raw answer; `attributed` false is what an older Client asks for, `share` a Teammate's. */
  async diff(
    scope: "turn" | "session" = "turn",
    attributed: boolean | undefined = true,
    share: RequestShare["Service"] | null = null
  ) {
    const asked = attributed === undefined ? {} : { attributed };

    const spec =
      scope === "turn"
        ? GitDiffSpec.cases.Turn.make({ sessionId: this.id, turnId: this.turn.id, ...asked })
        : GitDiffSpec.cases.Turns.make({
            sessionId: this.id,
            firstTurnId: this.turns[0]!.id,
            lastTurnId: this.turn.id,
            ...asked,
          });

    const answer = await this.checkout.run(
      Effect.flatMap(EventStore, (store) => handleGitDiff({ cwd: this.cwd, spec }, store)).pipe(
        Effect.provide(blobs.layer),
        (effect) => (share === null ? effect : Effect.provideService(effect, RequestShare, share))
      )
    );

    const text = new TextDecoder().decode(blobs.blobs.get(answer.blobId));
    const files: Record<string, ReadonlyArray<string>> = {};
    const marked: Record<string, ReadonlyArray<string>> = {};

    for (const file of answer.fileIndex) {
      const patch = text.slice(file.offset, file.offset + file.length);

      files[file.path] = patch.split("\n").filter((line) => /^[+-](?![+-]{2} )/.test(line));

      if (file.alsoChangedBy !== undefined)
        marked[file.path] = file.alsoChangedBy.map(({ title }) => title);
    }

    const others =
      answer.otherChanges === undefined
        ? null
        : Object.fromEntries(
            answer.otherChanges.files.map(({ path, by }) => [path, by.map(({ title }) => title)])
          );

    return { answer, text, panel: { files, marked, others } satisfies Panel };
  }

  private async checkpoint(turnId: TurnId, label: "before" | "after") {
    const taken = await captureCheckpoint({ cwd: this.cwd, sessionId: this.id, turnId, label });

    return taken?.ref ?? null;
  }
}

/** A repository with an Event Store of its own, and a clock that moves a second a step. */
export class SharedCheckout {
  private seconds = 0;
  private count = 0;

  private constructor(
    readonly root: string,
    private readonly runtime: Runtime
  ) {}

  /** `name`: what its folder's name ends with. */
  static async make(files: Record<string, string>, name?: string): Promise<SharedCheckout> {
    const made = realpathSync(await makeRepo(files));
    const root = name === undefined ? made : `${made}-${name}`;

    if (name !== undefined) renameSync(made, root);

    const checkout = new SharedCheckout(
      root,
      ManagedRuntime.make(EventStore.layerSqlite(":memory:"))
    );

    await checkout.workspace(workspaceId, root);

    return checkout;
  }

  /** Registers another Workspace of the Host. */
  async workspace(id: WorkspaceId, path: string): Promise<WorkspaceId> {
    await this.commit(
      DomainEvent.cases.WorkspaceRegistered.make({
        workspace: new Workspace({
          id,
          path,
          name: "orchard",
          isGitRepo: true,
          worktreeRoot: `${path}.worktrees`,
          hidden: false,
          registeredAt: this.tick(),
        }),
      })
    );

    return id;
  }

  /** Removes a Workspace, with its sessions. */
  async removeWorkspace(id: WorkspaceId): Promise<void> {
    await this.commit(DomainEvent.cases.WorkspaceRemoved.make({ workspaceId: id }));
  }

  async session(name: string, options: SessionOptions = {}): Promise<SharedSession> {
    const { title = name, cwd = this.root, parent, workspace = workspaceId } = options;
    const id = SessionId.make(name.toLowerCase().replaceAll(/\W+/g, "-"));
    const at = this.tick();

    const fields = {
      id,
      workspaceId: workspace,
      harness: "claude" as const,
      title,
      cwd,
      worktreeId: null,
      state: "idle" as const,
      permissionMode: "supervised" as const,
      model: null,
      effort: null,
      parentSessionId: null,
      forkedFromTurnId: null,
      harnessCursor: null,
      turnCount: 0,
      contextUsage: null,
      lastError: null,
      createdAt: at,
      updatedAt: at,
    };

    const session =
      parent === undefined
        ? new AgentSession(fields)
        : new AgentSession({
            ...fields,
            subagent: {
              parentSessionId: parent.id,
              parentTurnId: parent.turns.at(-1)!.id,
              name,
              background: false,
            },
          });

    await this.commit(DomainEvent.cases.SessionCreated.make({ session }));

    return new SharedSession(this, id, cwd);
  }

  /** Someone with no session: the user's editor, a build in a terminal. */
  write(path: string, content: string): void {
    write(this.root, path, content);
  }

  move(from: string, to: string): void {
    this.write(to, this.read(from));
    this.remove(from);
  }

  has(path: string): boolean {
    return existsSync(join(this.root, path));
  }

  remove(path: string): void {
    rmSync(join(this.root, path), { recursive: true });
  }

  read(path: string): string {
    return readFileSync(join(this.root, path), "utf8");
  }

  tick(): Timestamp {
    return new Date(START + this.seconds++ * 1000).toISOString();
  }

  next(): string {
    return `i-${this.count++}`;
  }

  run<A, E>(effect: Effect.Effect<A, E, EventStore>): Promise<A> {
    return this.runtime.runPromise(effect);
  }

  async commit(event: DomainEvent): Promise<void> {
    await this.run(
      Effect.flatMap(EventStore, (store) =>
        store.commit({
          commandId: CommandId.make(`c-${this.count++}`),
          decide: () => Effect.succeed([event]),
        })
      )
    );
  }

  async close(): Promise<void> {
    await this.runtime.dispose();
    removeTempDir(this.root);
  }
}
