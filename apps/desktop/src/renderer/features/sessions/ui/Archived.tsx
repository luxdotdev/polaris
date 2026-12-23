/**
 * The sidebar's archived section (ENG-679): at the foot of a Workspace's list, a fold like
 * Reviews ("Archived" and a count). A row opens its session read-only, with the session menu
 * on right-click and Unarchive on hover or focus.
 */
import { Button, cn, DisclosureChevron, Row } from "@polaris/ui";
import { useMemo } from "react";
import { age } from "../../../shell/copy.ts";
import { buttonProps, useOnStage } from "../../../shell/sidebar/SessionRow.tsx";
import { SessionGlyph } from "../../../shell/glyphs.tsx";
import { useNav, useShellActions } from "../../../shell/hooks.ts";
import type { HostModel } from "../../../store/hostModel.ts";
import { unarchiveSession } from "../../session/archive.ts";
import { type ArchivedRow, archivedOf, archivedOpen } from "../model/archived.ts";
import { useConstellations } from "../source.ts";
import { RenameField, SessionMenu, useRenaming } from "./SessionMenu.tsx";

/** The fold key for a Workspace's archived section. */
export const archivedKey = (scope: string) => `archived\u0000${scope}`;

/** One line, quiet; a lead its running Constellation lost gets a second line saying so. */
const ArchivedSessionRow = ({
  hostKey,
  row,
  now,
}: {
  readonly hostKey: string;
  readonly row: ArchivedRow;
  readonly now: number;
}) => {
  const { session } = row.entry;
  const { leaderless } = row;
  const { selectSession } = useShellActions();
  const selected = useOnStage(hostKey, session.id);
  const rename = useRenaming();

  return (
    <SessionMenu hostKey={hostKey} entry={row.entry} onRename={rename.start}>
      <Row
        {...buttonProps(() => selectSession({ hostKey, sessionId: session.id }))}
        data-testid="archived-row"
        aria-current={selected}
        selected={selected}
        className={cn(selected && "border-hairline bg-row-selected hover:bg-row-selected")}
        variant={leaderless === null ? "list" : "session"}
        tone="quiet"
        leading={<SessionGlyph state="archived" harness={session.harness} />}
        title={
          rename.renaming ? (
            <RenameField hostKey={hostKey} entry={row.entry} onDone={rename.stop} />
          ) : (
            session.title || "Untitled session"
          )
        }
        description={
          leaderless === null ? undefined : `Lead of ${leaderless.name} · ${leaderless.state}`
        }
        meta={
          <span className="group-focus-within/row:hidden group-hover/row:hidden">
            {age(session.updatedAt, now)}
          </span>
        }
        trailing={
          // Unarchive takes the age's place on hover or focus, so titles keep the width at rest.
          <Button
            variant="ghost"
            size="xs"
            className="sr-only group-focus-within/row:not-sr-only group-hover/row:not-sr-only"
            onClick={(event) => {
              event.stopPropagation();
              void unarchiveSession(hostKey, session.id);
            }}
            onKeyDown={(event) => {
              // The row opens on these; here they press Unarchive.
              if (event.key === "Enter" || event.key === " ") event.stopPropagation();
            }}
          >
            Unarchive
          </Button>
        }
      />
    </SessionMenu>
  );
};

export interface ArchivedGroupProps {
  readonly hostKey: string;
  readonly model: HostModel;
  readonly workspaceId: string;
  readonly scope: string;
  readonly now: number;
}

export const ArchivedGroup = ({ hostKey, model, workspaceId, scope, now }: ArchivedGroupProps) => {
  const { toggleFolded } = useShellActions();
  const views = useConstellations(hostKey);
  const foldKey = archivedKey(scope);
  const folded = useNav((s) => s.folded[foldKey]);

  const rows = useMemo(
    () => archivedOf(model.sessions.values(), workspaceId, views),
    [model, workspaceId, views]
  );

  if (rows.length === 0) return null;
  const open = archivedOpen(rows, folded);

  return (
    <div className="flex flex-col pt-1.5" data-testid="archived-group">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => toggleFolded(foldKey, !open)}
        className="h-tree-row text-caption flex cursor-default items-center gap-1.5 px-2"
      >
        <DisclosureChevron open={open} className="text-text-faint" />
        <span className="text-text-subtle flex-1 text-left font-medium">Archived</span>
        <span className="text-text-subtle tabular">{rows.length}</span>
      </button>
      {open
        ? rows.map((row) => (
            <ArchivedSessionRow key={row.entry.session.id} hostKey={hostKey} row={row} now={now} />
          ))
        : null}
    </div>
  );
};
