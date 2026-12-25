/**
 * Vulnerabilities on this Host (ADR 0123): commands decided under the store's commit lock
 * against the Workspace's book, and the reads and feed Clients and agent tools use. This is the
 * interface; the implementation (`layer.ts`) loads on first build.
 */
import {
  type NotFound,
  type SessionId,
  type SweepId,
  type VulnerabilityBookKey,
  type VulnerabilityBooks,
  type VulnerabilityCheckout,
  type VulnerabilityFeedItem,
  type VulnerabilityImport,
  VulnerabilityList,
  type VulnerabilityRefused,
  type CommandId,
  type RiskFindingId,
  type RiskSummaryId,
  type VulnerabilityId,
  type WorkspaceId,
  type WorktreeId,
} from "@polaris/protocol";
import { Context, Effect, Layer, type Stream } from "effect";
import type { ServiceError } from "../services.ts";
import { listed, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import type { FullBookListing, SelectedBooks } from "./books.ts";
import type { EarlierBook } from "./earlierBooks.ts";
import type { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";

export interface VulnerabilityRequest {
  readonly workspaceId: WorkspaceId;
  readonly worktreeId?: WorktreeId | undefined;
  readonly caller: VulnerabilityCaller;
  /** Makes a retry apply once; null for the Daemon's own changes. */
  readonly commandId: CommandId | null;
  readonly command: VulnerabilityCommand;
  /** ADR 0146: decide against this book, which a Client read from a record's placement. */
  readonly book?: VulnerabilityBookKey | undefined;
  /**
   * ADR 0146: decide against this record's home book, wherever the caller works. An agent may
   * only fix or propose a dismissal there (`crossBookWrite`); a Lead may only dismiss.
   */
  readonly home?: VulnerabilityId | undefined;
}

/** What an agent's read of another book answers: published rows only, with placements. */
/** Every book in one answer: the in-process agent path is not held to the wire's page. */
export interface AllBooks extends FullBookListing {
  readonly booksTotal: number;
  readonly loopsTotal: number;
  readonly next: null;
}

export interface SeenBooks extends SelectedBooks {
  /** The listing, for naming each record's book. */
  readonly books: AllBooks;
  /** The book each visible Sweep is filed in, as the listing files it. */
  readonly sweepHomes: ReadonlyMap<SweepId, VulnerabilityBookKey>;
}

/** An Agent Session as a caller: its Workspace, and the Harness and Model it runs on now. */
export interface AgentCaller {
  readonly workspaceId: WorkspaceId;
  /** Where the session works: its import paths resolve against it. */
  readonly cwd: string;
  /** The Workspace's root; null when this Host no longer lists the Workspace. */
  readonly root: string | null;
  readonly caller: Extract<VulnerabilityCaller, { readonly _tag: "Agent" }>;
}

type Failure = VulnerabilityRefused | NotFound | ServiceError;

/** An import as an entry point asks for it (ENG-1087). */
export interface ImportRequest {
  readonly workspaceId: WorkspaceId;
  readonly worktreeId?: WorktreeId | undefined;
  readonly caller: VulnerabilityCaller;
  readonly commandId: CommandId | null;
  readonly path: string;
  /** What a relative `path` resolves against; the Workspace's root when null. */
  readonly base: string | null;
  /** Where the path must lie; null for the user, who may import any path on the Host. */
  readonly roots: ReadonlyArray<string> | null;
}

/** The book as a Client lists it: no merged-away record. */
export const listOf = (book: VulnerabilityBook) =>
  new VulnerabilityList({ vulnerabilities: listed(book), sweeps: [...book.sweeps.values()] });

export class Vulnerabilities extends Context.Service<
  Vulnerabilities,
  {
    /** Decide and commit one command; answers the Workspace's book after it. */
    readonly command: (request: VulnerabilityRequest) => Effect.Effect<VulnerabilityBook, Failure>;
    /**
     * Import a scanner's report as one finished Sweep, in one commit (ENG-1087): refused whole
     * when unreadable, oversized or malformed. The same report again changes nothing.
     */
    readonly importReport: (request: ImportRequest) => Effect.Effect<VulnerabilityImport, Failure>;
    /** `sessionId` as the caller of an agent tool; NotFound when this Host doesn't hold it. */
    readonly agent: (sessionId: SessionId) => Effect.Effect<AgentCaller, NotFound>;
    readonly book: (
      workspaceId: WorkspaceId,
      worktreeId?: WorktreeId
    ) => Effect.Effect<VulnerabilityBook, NotFound>;
    readonly agentBook: (
      workspaceId: WorkspaceId,
      sessionId: SessionId
    ) => Effect.Effect<VulnerabilityBook, NotFound | VulnerabilityRefused>;
    /**
     * The session's checkout book, without in-flight sibling contributions to a paired review.
     */
    readonly seenBy: (
      sessionId: SessionId,
      workspaceId: WorkspaceId
    ) => Effect.Effect<VulnerabilityBook, Failure>;
    /** ADR 0129: earlier books at the session's path that may be this Worktree's, as it may see them. */
    readonly earlierHere: (
      sessionId: SessionId,
      workspaceId: WorkspaceId
    ) => Effect.Effect<ReadonlyArray<EarlierBook>, Failure>;
    /** ADR 0146: the Workspace's books and Loops, paged by `cursor`, for a Client. */
    readonly books: (
      workspaceId: WorkspaceId,
      cursor?: string
    ) => Effect.Effect<VulnerabilityBooks, NotFound | VulnerabilityRefused>;
    /** ADR 0146: the stored rows `checkout` covers, with placements, for a Client. */
    readonly selected: (
      workspaceId: WorkspaceId,
      checkout: VulnerabilityCheckout
    ) => Effect.Effect<SelectedBooks, NotFound | VulnerabilityRefused>;
    /** ADR 0146: `watch` over `checkout`: parted snapshots, then changes with placements. */
    readonly watchSelected: (
      workspaceId: WorkspaceId,
      checkout: VulnerabilityCheckout
    ) => Stream.Stream<VulnerabilityFeedItem, NotFound | VulnerabilityRefused>;
    /**
     * ADR 0146: another book as an agent may read it. Refused `E-SWEEP-INDEPENDENT` for a
     * confined session (`crossBookAccess`); no Round still running shows through it.
     */
    readonly seenIn: (
      sessionId: SessionId,
      workspaceId: WorkspaceId,
      checkout: VulnerabilityCheckout
    ) => Effect.Effect<SeenBooks, Failure>;
    /** The list, then the records each later change touched. */
    readonly watch: (
      workspaceId: WorkspaceId,
      worktreeId?: WorktreeId
    ) => Stream.Stream<VulnerabilityFeedItem, NotFound>;
    /**
     * Link a Risk Finding on a fixing change to its Vulnerability: the Finding takes its
     * Severity in the same commit. For the Daemon and the user, never an agent. NotFound
     * unless the Workspace's summary holds the Finding.
     */
    readonly linkFinding: (link: {
      readonly workspaceId: WorkspaceId;
      readonly caller: VulnerabilityCaller;
      /** Makes a retry apply once; null for the Daemon's own links. */
      readonly commandId: CommandId | null;
      readonly vulnerabilityId: VulnerabilityId;
      readonly summaryId: RiskSummaryId;
      readonly findingId: RiskFindingId;
    }) => Effect.Effect<VulnerabilityBook, Failure>;
  }
>()("polaris/daemon/vulnerabilities/Vulnerabilities") {
  /** The real service, loaded on build; the Daemon builds it on first use (`lazyVulnerabilities`). */
  static readonly layer = Layer.unwrap(
    Effect.promise(() => import("./layer.ts")).pipe(Effect.map((m) => m.VulnerabilitiesLive))
  );
}
