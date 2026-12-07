import type {
  ForgetLessonInput,
  ForgottenLesson,
  Lesson,
  LessonContent,
  LessonIdInput,
  LessonSearchInput,
  LessonSearchResult,
  LessonSourceTurn,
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

/** Private snapshot for the owner Approval. Fence session-visible delivery of saved lesson text. */
export type MemoryApprovalChange =
  | {
      readonly kind: "create";
      readonly scope: "host";
      readonly after: LessonContent;
      readonly sourceTurn: LessonSourceTurn;
    }
  | { readonly kind: "revise"; readonly before: Lesson; readonly after: LessonContent }
  | { readonly kind: "forget"; readonly before: Lesson };

export type LessonMutation<A> =
  | { readonly kind: "applied"; readonly value: A }
  | { readonly kind: "approval-required"; readonly change: MemoryApprovalChange }
  | { readonly kind: "replayed"; readonly value: MemoryMutationReceipt };

export type MemoryMutationReceipt = Pick<Lesson, "id" | "revision">;

/** The only lesson fields an agent mutation result can disclose. */
export const memoryMutationReceipt = ({
  id,
  revision,
}: MemoryMutationReceipt): MemoryMutationReceipt => ({
  id,
  revision,
});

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
    /** Only after an authenticated owner decision on this exact snapshot and a fresh eligibility check. */
    readonly applyApproved: (
      actor: MemoryAgent,
      change: MemoryApprovalChange,
      requestId?: RequestId
    ) => MemoryEffect<Lesson | ForgottenLesson>;
  }
>()("polaris/daemon/shared-memory/SharedMemory") {}
