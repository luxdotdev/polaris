/**
 * Under a new session's composer, keyboard down: the Harness cards, or, with none ready, each
 * Harness's reason (MX-AR). The chosen one's setup sits beside the composer (`Blocker`).
 */
import { HarnessCards } from "./HarnessCards.tsx";
import { NotReadyPanel } from "./NotReadyPanel.tsx";
import type { NewSession } from "./useNewSession.ts";

export const HarnessChoice = ({
  session,
  columns,
}: {
  readonly session: NewSession;
  readonly columns: 1 | 2;
}) => {
  const { host, choice, cards } = session;

  if (host !== null && choice.load.kind === "loaded" && choice.harness === null)
    return (
      <NotReadyPanel
        hostName={host.hostName}
        harnesses={choice.load.notReady}
        onCheckAgain={choice.refresh}
      />
    );

  if (cards.length === 0) return null;

  return (
    <HarnessCards
      options={cards}
      chosen={choice.harness}
      columns={columns}
      models={choice.modelsOf}
      modelFor={choice.modelFor}
      pendingFor={choice.pendingFor}
      onChoose={choice.setHarness}
    />
  );
};
