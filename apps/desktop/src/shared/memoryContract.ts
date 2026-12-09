import {
  ForgetLessonInput,
  HostId,
  LessonIdInput,
  LessonSearchInput,
  ReviseLessonInput,
  SharedMemoryView,
  type ForgottenLesson,
  type Lesson,
  type LessonSearchResult,
  type SharedMemoryBrief,
} from "@polaris/protocol";
import { Schema } from "effect";

const Host = { hostKey: Schema.NonEmptyString, hostId: HostId, epoch: Schema.Int };

const View = { ...Host, ...SharedMemoryView.fields };

export const MemoryRequestInputs = {
  "memory.enabled": Schema.Struct(Host),
  "memory.setEnabled": Schema.Struct({ ...Host, enabled: Schema.Boolean }),
  "memory.search": Schema.Struct({ ...View, ...LessonSearchInput.fields }),
  "memory.read": Schema.Struct({ ...View, ...LessonIdInput.fields }),
  "memory.preview": Schema.Struct(View),
  "memory.revise": Schema.Struct({ ...Host, ...ReviseLessonInput.fields }),
  "memory.forget": Schema.Struct({ ...Host, ...ForgetLessonInput.fields }),
};

export interface MemoryRequestOutputs {
  readonly "memory.enabled": boolean;
  readonly "memory.setEnabled": boolean;
  readonly "memory.search": LessonSearchResult;
  readonly "memory.read": Lesson;
  readonly "memory.preview": SharedMemoryBrief;
  readonly "memory.revise": Lesson;
  readonly "memory.forget": ForgottenLesson;
}
