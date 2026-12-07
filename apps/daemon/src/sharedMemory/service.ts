import type {
  ForgetLessonInput,
  ForgottenLesson,
  Lesson,
  LessonContent,
  LessonIdInput,
  LessonSearchInput,
  LessonSearchResult,
  RequestId,
  ReviseLessonInput,
  SharedMemoryBrief,
  SharedMemoryError,
  SharedMemoryView,
} from "@polaris/protocol";
import { Context, type Effect } from "effect";
import type { MemoryAgentContext } from "./eligibility.ts";

/** Constructed by an authenticated Desktop handler or the live Agent Session eligibility check. */
export type MemoryActor = { readonly kind: "user" } | MemoryAgent;

export interface MemoryAgent {
  readonly kind: "agent";
  readonly context: MemoryAgentContext;
}

export type MemoryReader = MemoryAgent | { readonly kind: "user"; readonly view: SharedMemoryView };

export interface CreateLessonInput extends LessonContent {
  readonly scope?: "workspace" | "host";
  readonly requestId?: RequestId;
}

/** Exact snapshot to show in the Approval, and compare again when it returns. */
export type MemoryApprovalChange =
  | { readonly kind: "create"; readonly scope: "host"; readonly after: LessonContent }
  | { readonly kind: "revise"; readonly before: Lesson; readonly after: LessonContent }
  | { readonly kind: "forget"; readonly before: Lesson };

export type LessonMutation<A> =
  | { readonly kind: "applied"; readonly value: A }
  | { readonly kind: "approval-required"; readonly change: MemoryApprovalChange };

type MemoryEffect<A> = Effect.Effect<A, SharedMemoryError>;

export class SharedMemory extends Context.Service<
  SharedMemory,
  {
    readonly search: (
      reader: MemoryReader,
      input: LessonSearchInput
    ) => MemoryEffect<LessonSearchResult>;
    readonly read: (reader: MemoryReader, input: LessonIdInput) => MemoryEffect<Lesson>;
    readonly brief: (reader: MemoryReader) => MemoryEffect<SharedMemoryBrief>;
    readonly create: (
      actor: MemoryAgent,
      input: CreateLessonInput
    ) => MemoryEffect<LessonMutation<Lesson>>;
    readonly revise: (
      actor: MemoryActor,
      input: ReviseLessonInput
    ) => MemoryEffect<LessonMutation<Lesson>>;
    readonly forget: (
      actor: MemoryActor,
      input: ForgetLessonInput
    ) => MemoryEffect<LessonMutation<ForgottenLesson>>;
    /** Only from the Daemon's approval continuation, with fresh eligibility and the exact shown snapshot. */
    readonly applyApproved: (
      actor: MemoryAgent,
      change: MemoryApprovalChange,
      requestId?: RequestId
    ) => MemoryEffect<Lesson | ForgottenLesson>;
  }
>()("polaris/daemon/shared-memory/SharedMemory") {}
