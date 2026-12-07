import { Context } from "effect";
import { ConnectionActor } from "../transport/actor.ts";
import { holdsUserAccess } from "../userAccess/connection.ts";

/** Check the responding connection at decision time, not a Session Grant or the Approval payload. */
export const hasMemoryOwnerAuthority = (annotations: Context.Context<never>): boolean =>
  Context.getOrUndefined(annotations, ConnectionActor)?.kind === "user" &&
  holdsUserAccess(annotations);
