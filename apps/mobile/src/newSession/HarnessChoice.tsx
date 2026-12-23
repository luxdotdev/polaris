/**
 * Under a new session's composer, keyboard down: the Harness cards, or, with none ready, each
 * Harness's reason (MX-AR); with Fork a turn chosen, what it forks. The chosen one's setup sits beside the composer (`Blocker`).
 */
import { ForkSource } from "./ForkSource.tsx";
import { ForkView } from "./forkSource.ts";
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
  const { view, choice, cards, fork } = session;
  const forking = !ForkView.$is("Off")(fork.view);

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
    <>
      <HarnessCards
        options={cards}
        chosen={forking ? null : choice.harness}
        columns={columns}
        labelFor={(kind) => choice.modelOf(kind).sheet.label}
        onChoose={choice.setHarness}
        fork={fork.offered ? { chosen: forking, onChoose: fork.choose } : null}
      />
      {forking ? <ForkSource fork={fork} /> : null}
    </>
  );
};
