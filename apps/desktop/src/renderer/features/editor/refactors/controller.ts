import type { LanguageTreeEditProposal } from "@polaris/protocol";
import { createStore, type StoreApi } from "zustand/vanilla";
import { previewFingerprint, type DraftGroup } from "./group.ts";
import type { Preview, RefactorCoordinator } from "./coordinator.ts";
import { equal, sameRefactorOwner } from "./equality.ts";
import { expired, needsUser } from "./lifetime.ts";
import { IDLE, isBusy, type RefactorPhase, stepPhase } from "./phase.ts";

export interface RefactorState {
  readonly hostKey: string;
  readonly preview: Preview | null;
  readonly group: DraftGroup | null;
  /** What the controller is doing; `isBusy` reads it. */
  readonly phase: RefactorPhase;
  readonly error: string | null;
  /** The Host was unreachable when `error` happened, so trying again may work. */
  readonly errorWhileAway: boolean;
  /** Loading recovery failed: the strip says so, never the preview, whose Accept it doesn't touch. */
  readonly restoreError: string | null;
}

export { needsUser } from "./lifetime.ts";

const FINISH_FIRST = "Finish the current refactor preview first.";

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Server requests only offer; Accept is an explicit user command on the displayed preview. */
export class RefactorController {
  readonly state: StoreApi<RefactorState>;
  private attempts = 0;
  constructor(
    readonly hostKey: string,
    readonly coordinator: RefactorCoordinator
  ) {
    this.state = createStore<RefactorState>(() => ({
      hostKey,
      preview: null,
      group: null,
      phase: IDLE,
      error: null,
      errorWhileAway: false,
      restoreError: null,
    }));
  }

  /** Starts a try, or null when the phase refuses it; `patch` lands with the new phase. */
  private begin(type: "offer" | "act" | "restore", patch: Partial<RefactorState> = {}) {
    const attempt = ++this.attempts;
    const phase = stepPhase(this.state.getState().phase, { type, attempt });

    if (phase === null) return null;
    this.state.setState({ ...patch, phase });

    return attempt;
  }

  /** Lands a try's answer only while it is still the current try. */
  private settle(attempt: number, patch: Partial<RefactorState>) {
    const phase = stepPhase(this.state.getState().phase, { type: "settle", attempt });

    if (phase === null) return false;
    this.state.setState({ ...patch, phase });

    return true;
  }

  private failed(attempt: number, cause: unknown) {
    this.settle(attempt, {
      error: message(cause),
      errorWhileAway: !this.coordinator.port.connected(),
    });
  }

  /** Starts preparing a preview: refused while one shows or anything else runs. */
  private beginPreview() {
    const attempt =
      this.state.getState().preview === null
        ? this.begin("offer", { error: null, errorWhileAway: false })
        : null;

    if (attempt === null) throw new Error(FINISH_FIRST);

    return attempt;
  }

  /** A group that still needs the user stays: the recovery strip shows it again after this preview. */
  async offer(proposal: LanguageTreeEditProposal) {
    const attempt = this.beginPreview();

    try {
      this.settle(attempt, { preview: await this.coordinator.preview(proposal) });
    } catch (cause) {
      this.failed(attempt, cause);
      throw cause;
    }
  }

  async applyAction(proposal: LanguageTreeEditProposal) {
    if (proposal.origin === "server-apply-edit") return this.offer(proposal);
    const attempt = this.beginPreview();
    let preview: Preview;

    try {
      preview = await this.coordinator.preview(proposal);
    } catch (cause) {
      this.failed(attempt, cause);
      throw cause;
    }

    const resources = proposal.edit.documentChanges?.some((change) => "kind" in change) ?? false;

    if (resources || preview.touched.length !== 1) {
      this.settle(attempt, { preview });

      return;
    }

    if (!this.settle(attempt, {})) return;

    return this.run(() =>
      this.coordinator.accept(preview, crypto.randomUUID(), crypto.randomUUID(), this.hostKey)
    );
  }

  /** Accept clears the preview it applied; Check again and Undo leave any preview alone. */
  private async run(action: () => Promise<DraftGroup | null>, clearsPreview = false) {
    const attempt = this.begin("act", { error: null, errorWhileAway: false });

    if (attempt === null) return;

    try {
      const group = await action();
      this.settle(attempt, clearsPreview ? { group, preview: null } : { group });
    } catch (cause) {
      this.failed(attempt, cause);
    }
  }

  accept() {
    const preview = this.state.getState().preview;

    if (preview === null) return Promise.resolve();

    return this.run(
      () =>
        this.coordinator.accept(preview, crypto.randomUUID(), crypto.randomUUID(), this.hostKey),
      true
    );
  }

  /** Cancel discards the preview here at once; telling the Host is best effort, nothing applied. */
  reject() {
    const { preview, phase } = this.state.getState();

    if (preview === null || isBusy(phase)) return Promise.resolve();
    this.state.setState({ preview: null, error: null, errorWhileAway: false });

    return this.coordinator.reject(preview, crypto.randomUUID()).then(
      () => undefined,
      () => undefined
    );
  }

  /** Clears a failure the recovery strip shows; nothing on the Host changes. */
  dismissError() {
    if (!isBusy(this.state.getState().phase))
      this.state.setState({ error: null, errorWhileAway: false, restoreError: null });
  }

  status() {
    const group = this.state.getState().group;

    return group === null ? Promise.resolve() : this.run(() => this.coordinator.status(group.id));
  }

  recover(intent: "recover" | "undo" | "cancel") {
    const group = this.state.getState().group;

    return group === null
      ? Promise.resolve()
      : this.run(() => this.coordinator.recover(group.id, intent));
  }

  /** Loads what still needs the user; anything the user starts meanwhile wins over its answer. */
  async restore() {
    const attempt = this.begin("restore", { group: null, restoreError: null });

    if (attempt === null) return;

    try {
      this.settle(attempt, { group: await this.restored() });
    } catch (cause) {
      this.settle(attempt, { restoreError: message(cause) });
      throw cause;
    }
  }

  private async restored() {
    const context = await this.coordinator.port.authority();

    const owned = (await this.coordinator.store.list()).filter(
      (group) =>
        group.hostKey === this.hostKey && sameRefactorOwner(group.proposal.fence.context, context)
    );

    // Purge what can no longer need anyone; a group another window changed meanwhile stays.
    for (const group of owned.filter((value) => expired(value)))
      await this.coordinator.store.remove(group.id, group.revision).catch(() => undefined);

    const groups = owned.filter((group) => !expired(group));

    if (!equal(context, await this.coordinator.port.authority()))
      throw new Error("Authenticated context changed while restoring recovery.");

    const verified = [];

    for (const group of groups) {
      if (group.fingerprint !== (await previewFingerprint(group.proposal))) continue;
      verified.push(group);
    }

    if (!equal(context, await this.coordinator.port.authority()))
      throw new Error("Authenticated context changed while restoring recovery.");

    verified.sort(
      (a, b) =>
        Number(a.state === "restored") - Number(b.state === "restored") || b.updatedAt - a.updatedAt
    );

    return verified.find(needsUser) ?? verified[0] ?? null;
  }
}

const controllers = new Map<string, RefactorController>();

const registry = createStore<{
  revision: number;
  controllers: ReadonlyMap<string, RefactorController>;
}>(() => ({ revision: 0, controllers: new Map() }));

export const refactorRegistry = registry;

export const refactorFor = (hostKey: string, root: string) =>
  controllers.get(hostKey + "\u0000" + root) ?? null;

/** G2/E1 supplies a fully authenticated coordinator; registration advertises no capability. */
export const bindRefactors = (controller: RefactorController, root: string) => {
  const key = controller.hostKey + "\u0000" + root;
  controllers.set(key, controller);
  registry.setState((state) => ({
    revision: state.revision + 1,
    controllers: new Map(controllers),
  }));

  return () => {
    if (controllers.get(key) !== controller) return;
    controllers.delete(key);
    registry.setState((state) => ({
      revision: state.revision + 1,
      controllers: new Map(controllers),
    }));
  };
};
