/**
 * Under a new session's composer, keyboard down: the Harness cards, or, with none ready, each
 * Harness's reason (MX-AR). The chosen one's setup sits beside the composer (`Blocker`).
 */
import { StartView } from "./startView.ts";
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
  const { view, choice, cards } = session;

  if (StartView.$is("NotReady")(view))
    return (
      <NotReadyPanel
        hostName={view.hostName}
        harnesses={view.harnesses}
        onCheckAgain={choice.refresh}
      />
    );

  if (cards.length === 0) return null;

  return (
    <HarnessCards
      options={cards}
      chosen={choice.harness}
      columns={columns}
      labelFor={(kind) => choice.modelOf(kind).sheet.label}
      onChoose={choice.setHarness}
    />
  );
};
