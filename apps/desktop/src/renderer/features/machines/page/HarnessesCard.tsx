/**
 * The host page's Harnesses card (Paper HS-D): each Harness's Celestial at 32px with its
 * name and version, "3 of 5 ready", the signed-in plans in the footer, and one action that
 * opens Settings → Harnesses and its setup guides. A Harness that needs sign-in says so and runs its
 * own sign-in, in a terminal that stays until its Close as on Settings → Harnesses (13-5).
 */
import { Celestial, cn, SettingsButton, SettingsCard, SettingsWell } from "@polaris/ui";
import type { MachineView } from "../../../../shared/api.ts";
import { harnessGroups, type RowAction } from "../../settings/model/harnesses.ts";
import { useHostProbes } from "../../settings/ui/hostProbes.ts";
import { signInKey, SignInTerminal, useSignIns } from "../../settings/ui/signIns.tsx";
import { useShellActions } from "../../../shell/hooks.ts";
import { harnessBody } from "./parts.tsx";

const Placeholder = () => (
  <span aria-hidden className="border-text-faint size-6 rounded-full border border-dashed" />
);

interface Tile {
  readonly kind: string;
  readonly name: string;
  readonly version: string | null;
  readonly ready: boolean;
  readonly text: string;
  readonly action: RowAction | null;
}

const TileView = ({
  tile,
  signingIn,
  onSignIn,
}: {
  readonly tile: Tile;
  readonly signingIn: boolean;
  readonly onSignIn: () => void;
}) => (
  <div
    className="flex min-w-16 flex-1 basis-0 flex-col items-center gap-2"
    data-testid={`harness-${tile.kind}`}
    title={tile.text}
  >
    <span className="flex size-8 items-center justify-center">
      {tile.ready ? (
        <Celestial body={harnessBody(tile.kind)} harness={tile.kind} size={32} />
      ) : (
        <Placeholder />
      )}
    </span>
    <span
      className={cn(
        "w-full text-center text-[11px] leading-[14px] text-balance",
        tile.ready ? "text-text-default" : "text-text-subtle"
      )}
    >
      {tile.name}
    </span>
    {tile.action?.kind === "sign-in" ? (
      <SettingsButton
        variant="ghost"
        className="h-6 px-2"
        aria-pressed={signingIn}
        aria-label={`Sign in to ${tile.name}`}
        onClick={onSignIn}
      >
        Sign in
      </SettingsButton>
    ) : (
      <span className="text-text-subtle font-mono text-[10px] leading-3">
        {tile.version ?? "—"}
      </span>
    )}
  </div>
);

/** "CLAUDE MAX · CHATGPT": how the ready Harnesses are signed in, from their own status. */
const plansOf = (
  machine: MachineView,
  report: ReadonlyArray<{ readonly signInKind?: string | null }>
) =>
  report.flatMap((h) => (h.signInKind == null ? [] : [h.signInKind.toUpperCase()])).join(" · ") ||
  (machine.status?.state === "connected" ? "NOT SIGNED IN" : "");

export const HarnessesCard = ({ machine }: { readonly machine: MachineView }) => {
  const { hosts, refresh } = useHostProbes();
  const { openSettings } = useShellActions();
  const [signingIn, change] = useSignIns();
  const host = hosts.find((h) => h.hostKey === machine.key);

  if (host === undefined) return null;

  const tiles: ReadonlyArray<Tile> = harnessGroups([host]).flatMap((group) =>
    group.rows.map((row) => ({
      kind: group.kind,
      name: group.name,
      version: row.version,
      ready: row.ready,
      text: row.text,
      action: row.action,
    }))
  );

  const ready = tiles.filter((t) => t.ready).length;
  const guides = tiles.filter((t) => t.action?.kind === "setup-guide");
  const report = host.probe.kind === "reported" ? host.probe.report.harnesses : [];
  // The page may be shown for another host: each host's terminals are its own.
  const open = signingIn.filter((s) => s.hostKey === machine.key);

  const signIn = (tile: Tile) => {
    if (tile.action?.kind !== "sign-in") return;
    change({
      type: "open",
      signIn: {
        harness: tile.kind,
        name: tile.name,
        hostKey: machine.key,
        hostLabel: machine.label,
        argv: tile.action.argv,
      },
    });
  };

  return (
    <SettingsCard
      title="Harnesses"
      data-testid="harnesses-card"
      aside={`${ready} of ${tiles.length} ready`}
      status={plansOf(machine, report)}
      action={
        guides.length === 0 ? undefined : (
          <SettingsButton onClick={() => openSettings("harnesses")}>
            Set up {guides.length} more
          </SettingsButton>
        )
      }
    >
      <SettingsWell rows={false}>
        <div className="flex flex-wrap justify-between gap-x-2 gap-y-3 px-4 pt-[18px] pb-3.5">
          {tiles.map((tile) => (
            <TileView
              key={tile.kind}
              tile={tile}
              signingIn={open.some((s) => s.harness === tile.kind)}
              onSignIn={() => signIn(tile)}
            />
          ))}
        </div>
      </SettingsWell>
      {open.map((s) => (
        <SignInTerminal
          key={signInKey(s)}
          signIn={s}
          refresh={refresh}
          onClose={() => change({ type: "close", key: signInKey(s) })}
        />
      ))}
    </SettingsCard>
  );
};
