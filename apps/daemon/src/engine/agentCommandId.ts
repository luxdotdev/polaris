/**
 * The command id an Agent Session's cross-session command commits under (ENG-1326, V-83). The
 * caller picks its `commandId` freely, and every event the command commits carries it to the
 * target's readers; a digest of the caller and that id says nothing and still retries as one.
 */
import { Command, CommandId, type SessionId } from "@polaris/protocol";
import { Predicate } from "effect";

const digest = (caller: SessionId, id: CommandId) =>
  CommandId.make(
    `agent:${new Bun.CryptoHasher("sha256").update(JSON.stringify([caller, id])).digest("hex")}`
  );

/** `input` as it commits; a command to the caller's own session keeps its id. */
export const opaqueAgentCommand = (
  caller: SessionId,
  input: { readonly commandId: CommandId; readonly command: Command }
) => {
  const { command } = input;

  if ("sessionId" in command && command.sessionId === caller) return input;

  return {
    commandId: digest(caller, input.commandId),
    // A recall names its Steer by the id the caller sent it under.
    command: Predicate.isTagged(command, "RecallSteer")
      ? Command.cases.RecallSteer.make({ ...command, steerId: digest(caller, command.steerId) })
      : command,
  };
};
