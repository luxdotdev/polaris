import type { WorktreeRequest } from "@polaris/protocol";
import { Effect } from "effect";
import type { MemoryPrivacyBoundary } from "../store/memoryPrivacy.ts";
import type { TextSources } from "./taskSources.ts";

export interface LocalBranch {
  readonly privacy: Pick<MemoryPrivacyBoundary, "serialize" | "exposed">;
  readonly titleSources: TextSources;
}

export const worktreeComponent = (name: string) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(name))
    throw new Error(
      `${name} is not a single path component: Constellation and Task IDs may contain only letters, digits, - and _`
    );

  return name;
};

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "task";

export const placementBranch = (
  request: WorktreeRequest,
  registered: string | null | undefined,
  hideTitle = false
) => {
  if (request.branch != null) return request.branch;

  if (registered != null) return registered;

  const label = hideTitle ? "task" : slug(request.task.title);

  return `${request.branchPrefix.replace(/\/$/, "")}/${worktreeComponent(request.constellationId)}/${worktreeComponent(request.task.id)}-${label}`;
};

/** Git probes run outside the privacy lock. Only the choice and its durable reservation are serialized. */
export const reserveGeneratedBranch = Effect.fnUntraced(function* <A extends object, E>(
  local: LocalBranch,
  ordinary: A,
  fallback: Effect.Effect<A, E>,
  reserve: (placement: A) => Effect.Effect<A, E>
) {
  const { privacy, titleSources } = local;

  const first = yield* privacy.serialize(
    Effect.suspend(() =>
      titleSources?.some(privacy.exposed) ? Effect.succeed(null) : reserve(ordinary)
    )
  );

  if (first !== null) return first;

  // Exposure only grows: once the fallback is required, later fences cannot restore the ordinary name.
  const generic = yield* fallback;

  return yield* privacy.serialize(reserve(generic));
});
