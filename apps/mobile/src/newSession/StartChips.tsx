import { ModelChip, QuietChip } from "../composer/ControlRow.tsx";
import { ModelSheet } from "../composer/ModelSheet.tsx";
import { PermissionChip } from "../composer/PermissionChip.tsx";
import { harnessName } from "../thread/labels.ts";
import { forkSessionOf, ForkView } from "./forkSource.ts";
import { permissionChipProps } from "./permissionChoice.ts";
import { StartView } from "./startView.ts";
import { useStartSheet } from "./useStartSheet.ts";
import type { NewSession } from "./useNewSession.ts";

const quietLabel = (view: StartView): string =>
  StartView.$match(view, {
    NoWorkspace: () => "No harness",
    HostAway: () => "Not connected",
    Checking: () => "Checking…",
    CheckFailed: () => "Couldn't check",
    NotReady: () => "No harness",
    Ready: () => "No harness",
    Starting: () => "Starting…",
  });

/** The model chip ("Claude Code · Opus 5.5" when wide) and the permission chip beside it. */
export const StartChips = ({
  session,
  wide,
}: {
  readonly session: NewSession;
  readonly wide: boolean;
}) => {
  const sheet = useStartSheet(session.choice, session.permission);
  const fork = session.fork.view;
  const forks = forkSessionOf(fork) !== null;

  // Nothing to fork yet, so no Harness or Model either.
  if (StartView.$is("Ready")(session.view) && !forks && !ForkView.$is("Off")(fork))
    return <QuietChip label="Choose a turn to fork" />;

  if (sheet === null || !StartView.$is("Ready")(session.view))
    return <QuietChip label={quietLabel(session.view)} />;

  return (
    <>
      <ModelChip
        harness={sheet.harness}
        celestial={null}
        label={wide ? `${harnessName(sheet.harness)} · ${sheet.label}` : sheet.label}
        working={false}
        onPress={() => sheet.setOpen(true)}
      />
      <ModelSheet input={sheet} />
      {/* A fork keeps its session's permission mode. */}
      {forks ? null : <PermissionChip {...permissionChipProps(session.permission)} />}
    </>
  );
};
