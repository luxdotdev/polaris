/**
 * A Navigator in the sidebar (ADR 0122): its own session row, carrying its Constellation's
 * name, with the Lead's group nested under it on a hairline rail, one level deeper than workers.
 */
import { DisclosureChevron, Row } from "@polaris/ui";
import type { KeyboardEvent } from "react";
import { needsYou, shownState } from "../../../routes/topBar.ts";
import { age } from "../../../shell/copy.ts";
import { SessionTile } from "../../../shell/glyphs.tsx";
import { useApp, useNav, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { buttonProps, WithHover } from "../../../shell/sidebar/SessionRow.tsx";
import { rowEntry } from "../../session/model/watchRuns.ts";
import { ConstellationPeek, useSpacePeek } from "../../constellation/ui/peek.tsx";
import { ConstellationMark } from "../glyphs.tsx";
import type { NavigatorGroup as Group } from "../model/leadGroups.ts";
import { LeadGroup } from "./LeadGroup.tsx";
import { RenameField, SessionMenu, useRenaming } from "./SessionMenu.tsx";

interface GroupProps {
  readonly hostKey: string;
  readonly group: Group;
  readonly now: number;
}

/** Open unless the user folded it: the Lead is one row, and it is where the work shows. */
const useOpen = (group: Group) => !(useNav((s) => s.folded[group.key]) ?? false);

/** "Navigator · Constellations v1", and what needs you while folded. */
const NavigatorLine = ({ group, open }: { readonly group: Group; readonly open: boolean }) => (
  <span className="flex min-w-0 items-center gap-1">
    <ConstellationMark size={12} />
    <span className="truncate">Navigator · {group.view.constellation.name}</span>
    {!open && group.needsYou > 0 ? (
      <span className="text-needs-you-text tabular shrink-0">· {group.needsYou} needs you</span>
    ) : null}
  </span>
);

export const NavigatorGroup = ({ hostKey, group, now }: GroupProps) => {
  const { selectSession, toggleFolded } = useShellActions();
  const density = useApp((s) => s.density);
  const selection = useSelection();
  const open = useOpen(group);
  const { navigator } = group;
  const id = navigator.session.id;
  const selected = selection.pane === "session" && selection.sessionId === id;
  const props = buttonProps(() => selectSession({ hostKey, sessionId: id }));
  const peek = useSpacePeek();
  const rename = useRenaming();
  const state = shownState(rowEntry(navigator));

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Space previews the Constellation, as on a Lead's row; Enter opens the Navigator.
    if (event.key === " ") {
      event.preventDefault();
      peek.toggle();

      return;
    }

    if (event.key === "Enter") peek.setOpen(false);

    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      toggleFolded(group.key, event.key === "ArrowRight");

      return;
    }

    props.onKeyDown(event);
  };

  return (
    <div className="flex flex-col" data-testid="navigator-group" data-navigator={id}>
      <WithHover hostKey={hostKey} entry={navigator}>
        <SessionMenu hostKey={hostKey} entry={navigator} onRename={rename.start}>
          <ConstellationPeek
            hostKey={hostKey}
            leadSessionId={group.view.constellation.leadSessionId}
            open={peek.open}
            onOpenChange={peek.setOpen}
          >
            <Row
              {...props}
              {...peek.rowProps}
              onKeyDown={onKeyDown}
              aria-current={selected}
              aria-expanded={group.lead === null ? undefined : open}
              data-state={state}
              variant="session"
              selected={selected}
              tone={needsYou(navigator) ? "needs-you" : "default"}
              leading={
                <SessionTile
                  state={state}
                  harness={navigator.session.harness}
                  density={density}
                  celestial={navigator.session.celestial}
                />
              }
              title={
                rename.renaming ? (
                  <RenameField hostKey={hostKey} entry={navigator} onDone={rename.stop} />
                ) : (
                  navigator.session.title || group.view.constellation.name
                )
              }
              description={<NavigatorLine group={group} open={open} />}
              meta={age(navigator.session.createdAt, now)}
              trailing={
                group.lead === null ? null : (
                  <button
                    type="button"
                    aria-label={open ? "Fold the lead" : "Show the lead"}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleFolded(group.key, !open);
                    }}
                    className="text-text-faint hover:text-text-default -mr-1 hidden size-4 cursor-default items-center justify-center group-hover/row:flex"
                  >
                    <DisclosureChevron open={open} />
                  </button>
                )
              }
            />
          </ConstellationPeek>
        </SessionMenu>
      </WithHover>
      {open && group.lead !== null ? (
        <div
          data-testid="navigator-lead"
          className="border-hairline ml-[calc(var(--spacing-gap)+var(--density-harness-tile)/2)] flex flex-col border-l pl-1"
        >
          <LeadGroup hostKey={hostKey} group={group.lead} now={now} />
        </div>
      ) : null}
    </div>
  );
};
