/**
 * Runs what a long-press menu chose: navigation, a reply through the Host's connection, the
 * pasteboard, a reconnect, a fork, a Subagent's Stop, or the New agent session sheet. A refusal is an alert in the Host's own words.
 */
import { Command, SessionId } from "@polaris/protocol";
import { Effect, Match } from "effect";
import { useCallback, useEffect, useRef } from "react";
import { Alert } from "react-native";
import { type Route, useNavigation } from "../navigation/navigation.ts";
import { useFollowedHosts } from "../home/feed/useFollowedHosts.ts";
import { newCommandId } from "../home/model/respond.ts";
import { stopFailure, stopSubagent } from "../thread/subagentStop.ts";
import { NotConnected } from "../runtime/hostConnection.ts";
import { forkTurn } from "./fork.ts";
import { copyText } from "./LongPressMenu.tsx";
import { failureTitle, type MenuAction, replyCommand } from "./model.ts";
import type { DaemonClient } from "@polaris/client/rpc";

/** "Interrupt the turn in flight first": the reason, first letter up. */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

type HostCall = (client: DaemonClient) => Effect.Effect<unknown, { readonly message: string }>;

export const useMenuActions = (): ((action: MenuAction) => void) => {
  const navigation = useNavigation();
  const hosts = useFollowedHosts();
  // The Route in front now, for an answer that lands later; null once this screen is gone.
  const front = useRef<Route | null>(null);

  useEffect(() => {
    front.current = navigation.top;

    return () => {
      front.current = null;
    };
  }, [navigation.top]);

  return useCallback(
    (action: MenuAction) => {
      const followed = (hostId: string) =>
        hosts.find(({ connection }) => connection.hostId === hostId);

      const refused = (failure: string, reason: string) => Alert.alert(failure, sentence(reason));

      // Why it failed, or null. A refusal resolves with the Host's reason; only a dropped connection rejects.
      const answerOver = (hostId: string, call: HostCall): Promise<string | null> => {
        const host = followed(hostId);
        const name = host?.status.host?.hostname ?? host?.connection.name ?? "The host";

        const sent =
          host === undefined
            ? Promise.reject(new NotConnected(hostId))
            : host.connection.run((client) =>
                call(client).pipe(
                  Effect.match({ onFailure: (error) => error.message, onSuccess: () => null })
                )
              );

        return sent.catch(() => `${name} isn't connected.`);
      };

      const sendOver = (hostId: string, failure: string, call: HostCall) =>
        void answerOver(hostId, call).then((reason) => {
          if (reason !== null) refused(failure, reason);
        });

      const dispatch = (hostId: string, failure: string, command: Command) =>
        sendOver(hostId, failure, (client) =>
          client.dispatch({ commandId: newCommandId(), command })
        );

      Match.value(action).pipe(
        Match.discriminatorsExhaustive("kind")({
          "open-session": ({ hostId, sessionId }) =>
            navigation.push({ screen: "thread", hostId, sessionId }),
          "open-review": ({ hostId, sessionId }) =>
            navigation.push({ screen: "review", hostId, sessionId, turnId: null }),
          "open-constellation": ({ hostId, constellationId }) =>
            navigation.push({ screen: "constellation", hostId, constellationId }),
          copy: ({ text }) => void copyText(text),
          "retry-host": ({ hostId }) => followed(hostId)?.connection.retryNow(),
          "new-session": ({ hostId }) =>
            navigation.push({ screen: "newSession", workspaceId: null, hostId }),
          fork: (from) => {
            const over = navigation.top;

            void forkTurn(
              from,
              (command) =>
                answerOver(from.hostId, (client) =>
                  client.dispatch({ commandId: newCommandId(), command })
                ),
              {
                inFront: () => front.current === over,
                open: (sessionId) =>
                  navigation.push({ screen: "thread", hostId: from.hostId, sessionId }),
                onRefused: (reason) => refused("Couldn't fork", reason),
              }
            );
          },
          "stop-subagent": (target) =>
            void stopSubagent(
              target,
              (command) =>
                answerOver(target.hostId, (client) =>
                  client.dispatch({ commandId: newCommandId(), command })
                ),
              (reason) => refused(stopFailure(target), reason)
            ),
          // The thread's own menu handles it.
          comment: () => undefined,
          reply: (sending) =>
            dispatch(sending.hostId, failureTitle(sending.reply), replyCommand(sending)),
          send: ({ hostId, command, failure }) => dispatch(hostId, failure, command),
          rename: ({ hostId, sessionId, title }) =>
            Alert.prompt(
              "Rename agent session",
              undefined,
              (next) => {
                const trimmed = next.trim();

                if (trimmed === "" || trimmed === title) return;
                dispatch(
                  hostId,
                  "Couldn't rename",
                  Command.cases.RenameSession.make({
                    sessionId: SessionId.make(sessionId),
                    title: trimmed,
                  })
                );
              },
              "plain-text",
              title
            ),
          "set-state": ({ hostId, constellationId, action, failure }) =>
            sendOver(hostId, failure, (client) =>
              client["constellation.set_state"]({
                commandId: newCommandId(),
                constellationId,
                action,
              })
            ),
        })
      );
    },
    [hosts, navigation]
  );
};
