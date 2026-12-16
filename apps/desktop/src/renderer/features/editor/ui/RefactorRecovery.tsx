/**
 * Refactor recovery (DESIGN.md, Editor: Refactor recovery): the disk-change strip's shape under
 * the breadcrumbs, shown only for an unresolved multi-file or file-operation outcome.
 */
import { Button } from "@polaris/ui";
import { useStore } from "zustand";
import { refactorRegistry, type RefactorController } from "../refactors/controller.ts";
import {
  failureCopy,
  type RecoveryAction,
  type RecoveryCopy,
  recoveryCopy,
} from "../refactors/recoveryCopy.ts";
import { refactorViewOf, StripRegion } from "../refactors/view.ts";
import { EditorStrip } from "./Banner.tsx";

const PREPARING: RecoveryCopy = { text: "Preparing the refactor preview…", actions: [] };

const DISMISS = { action: "dismiss", label: "Dismiss" } as const;

/** The strip's words, its role and kind, and whether its actions wait on something running. */
const stripCopy = (strip: StripRegion) =>
  StripRegion.$match(strip, {
    None: () => null,
    Preparing: () => ({ copy: PREPARING, role: "status" as const, kind: "preparing", busy: true }),
    Recovery: ({ group, error, busy }) => {
      const copy = recoveryCopy(group);

      return {
        copy:
          error === null
            ? copy
            : {
                text: `${copy.text} ${failureCopy(error).text}`,
                actions: [...copy.actions, DISMISS],
              },
        role: error === null ? ("status" as const) : ("alert" as const),
        kind: group.state,
        busy,
      };
    },
    Failure: ({ error, busy }) => ({
      copy: failureCopy(error),
      role: "alert" as const,
      kind: "failed",
      busy,
    }),
  });

const RecoveryStrip = ({ controller }: { readonly controller: RefactorController }) => {
  const shown = stripCopy(refactorViewOf(useStore(controller.state)).strip);

  if (shown === null) return null;
  const { copy, role, kind, busy } = shown;

  const run: Record<RecoveryAction, () => void> = {
    check: () => void controller.status(),
    undo: () => void controller.recover("recover"),
    dismiss: () => controller.dismissError(),
  };

  return (
    <EditorStrip role={role} testId="refactor-recovery" kind={kind} text={copy.text}>
      {copy.actions.map(({ action, label }) => (
        <Button
          key={action}
          variant="secondary"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) run[action]();
          }}
        >
          {label}
        </Button>
      ))}
    </EditorStrip>
  );
};

export const RefactorRecovery = ({
  hostKey,
  root,
}: {
  readonly hostKey: string;
  readonly root: string;
}) => {
  const controller = useStore(
    refactorRegistry,
    (state) => state.controllers.get(hostKey + "\u0000" + root) ?? null
  );

  return controller === null ? null : <RecoveryStrip controller={controller} />;
};
