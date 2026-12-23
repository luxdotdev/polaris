/** What a new session calls on a Host's DaemonRpcs. */
import type { Loaded } from "../review/followSession.ts";
import type { ForkTurn } from "./forkSource.ts";
import type {
  Command,
  CommandId,
  HarnessKind,
  HarnessModels,
  HostHarnesses,
  SessionId,
} from "@polaris/protocol";

export interface NewSessionApi {
  /** `harness.availability`, from the Daemon's cache unless `refresh` asks it to probe again. */
  readonly availability: (hostId: string, refresh?: boolean) => Promise<HostHarnesses>;
  /** `harness.models`. */
  readonly models: (hostId: string, harness: HarnessKind) => Promise<HarnessModels>;
  /** `dispatch` under `commandId`; rejects with the Daemon's refusal. A retried id applies once. */
  readonly dispatch: (hostId: string, commandId: CommandId, command: Command) => Promise<void>;
  /**
   * The session's finished Turns, latest first, told on every change until the returned stop; a
   * dropped connection says nothing and follows again once back.
   */
  readonly followTurns: (
    hostId: string,
    sessionId: SessionId,
    set: (turns: Loaded<ReadonlyArray<ForkTurn>>) => void
  ) => () => void;
  /** `continuity.saveDraft`: the text a session's composer opens with, on every Client. */
  readonly saveDraft: (hostId: string, sessionId: SessionId, text: string) => Promise<void>;
}
