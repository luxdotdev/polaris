/** Handlers for `vulnerabilities.*` (capability `vulnerabilities`): the user's side of ADR 0123. */
import {
  NotFound,
  VulnerabilityRefused,
  VulnerabilityRpcs,
  type CommandId,
  type VulnerabilityId,
  type WorkspaceId,
  type WorktreeId,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { Rpc } from "effect/rpc";
import { actorOf } from "../extensions/connection.ts";
import { resolveVulnerability, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import { actorOf as connectionActorOf } from "../transport/actor.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { listOf, Vulnerabilities } from "./service.ts";

const named = (book: VulnerabilityBook, id: VulnerabilityId) => {
  const found = resolveVulnerability(book, id);

  return found === undefined
    ? Effect.fail(new NotFound({ what: "Vulnerability", id }))
    : Effect.succeed(found);
};

/** The user behind the connection; an Agent Session's own connection is never the user. */
const userOf = (client: Rpc.ServerClient) =>
  connectionActorOf(client).kind === "user"
    ? Effect.succeed(VulnerabilityCaller.User({ actor: actorOf(client) }))
    : Effect.fail(
        new VulnerabilityRefused({
          code: "E-USER-ONLY",
          message: "Only the user can dismiss, reopen, merge or import Vulnerabilities here",
          fix: "Use vulnerability_record { id, … } to propose a dismissal or name a duplicate.",
        })
      );

export const VulnerabilityRpcsLive = VulnerabilityRpcs.toLayer(
  Effect.gen(function* () {
    const vulnerabilities = yield* Vulnerabilities;

    /** The user's change, then the record `answer` names as it stands after it. */
    const change = (
      client: Rpc.ServerClient,
      on: {
        readonly commandId: CommandId;
        readonly workspaceId: WorkspaceId;
        readonly worktreeId?: WorktreeId | undefined;
      },
      command: VulnerabilityCommand,
      answer: VulnerabilityId
    ) =>
      Effect.gen(function* () {
        const caller = yield* userOf(client);

        const book = yield* vulnerabilities.command({
          workspaceId: on.workspaceId,
          worktreeId: on.worktreeId,
          caller,
          commandId: on.commandId,
          command,
        });

        return yield* named(book, answer);
      }).pipe(Effect.catchTag("ServiceError", (error) => Effect.die(error)));

    return {
      "vulnerabilities.list": ({ workspaceId, worktreeId }) =>
        Effect.map(vulnerabilities.book(workspaceId, worktreeId), listOf),
      "vulnerabilities.read": ({ workspaceId, worktreeId, vulnerabilityId }) =>
        Effect.flatMap(vulnerabilities.book(workspaceId, worktreeId), (book) =>
          named(book, vulnerabilityId)
        ),
      "vulnerabilities.watch": ({ workspaceId, worktreeId }) =>
        vulnerabilities.watch(workspaceId, worktreeId),
      "vulnerabilities.dismiss": (payload, { client }) =>
        change(
          client,
          payload,
          VulnerabilityCommand.Dismiss({
            vulnerabilityId: payload.vulnerabilityId,
            reason: payload.reason,
            note: payload.note,
          }),
          payload.vulnerabilityId
        ),
      "vulnerabilities.reopen": (payload, { client }) =>
        change(
          client,
          payload,
          VulnerabilityCommand.Reopen({ vulnerabilityId: payload.vulnerabilityId }),
          payload.vulnerabilityId
        ),
      "vulnerabilities.import": (payload, { client }) =>
        Effect.gen(function* () {
          const caller = yield* userOf(client);

          return yield* vulnerabilities.importReport({
            workspaceId: payload.workspaceId,
            worktreeId: payload.worktreeId,
            caller,
            commandId: payload.commandId,
            path: payload.path,
            base: null,
            roots: null,
          });
        }).pipe(Effect.catchTag("ServiceError", (error) => Effect.die(error))),
      "vulnerabilities.merge": (payload, { client }) =>
        change(
          client,
          payload,
          VulnerabilityCommand.Merge({ from: payload.from, into: payload.into }),
          payload.into
        ),
    };
  })
);
