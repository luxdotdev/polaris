import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { Unsupported } from "./errors.ts";
import {
  ForgetLessonInput,
  ForgottenLesson,
  Lesson,
  LessonIdInput,
  LessonSearchInput,
  LessonSearchResult,
  ReviseLessonInput,
  SharedMemoryBrief,
  SharedMemoryError,
  SharedMemoryView,
} from "./sharedMemory.ts";

const Errors = Schema.Union([SharedMemoryError, Unsupported]);

/** For an enrolled Desktop App only, including reads. No RPC accepts actor or source authority. */
export const SharedMemoryRpcs = RpcGroup.make(
  Rpc.make("memory.search", {
    payload: Schema.Struct({ ...SharedMemoryView.fields, ...LessonSearchInput.fields }),
    success: LessonSearchResult,
    error: Errors,
  }),
  Rpc.make("memory.read", {
    payload: Schema.Struct({ ...SharedMemoryView.fields, ...LessonIdInput.fields }),
    success: Lesson,
    error: Errors,
  }),
  Rpc.make("memory.preview", {
    payload: SharedMemoryView,
    success: SharedMemoryBrief,
    error: Errors,
  }),
  Rpc.make("memory.revise", {
    payload: ReviseLessonInput,
    success: Lesson,
    error: Errors,
  }),
  Rpc.make("memory.forget", {
    payload: ForgetLessonInput,
    success: ForgottenLesson,
    error: Errors,
  })
);
