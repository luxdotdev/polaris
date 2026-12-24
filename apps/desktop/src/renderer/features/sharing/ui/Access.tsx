/**
 * Under the share sheet's form (Paper SS3): the people with access, each with their
 * role to change, renewable and revocable, then the share log of every Share of the session, newest first.
 */
import { ShareId, ShareRole } from "@polaris/protocol";
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@polaris/ui";
import { RefusableView } from "@polaris/view-state";
import { Option } from "effect";
import type { ShareView } from "../../../../shared/sharingContract.ts";
import { useNow } from "../../../shell/useNow.ts";
import type { IpcError } from "../../../../shared/api.ts";
import { logTime, personName, roleLabel, shareLine, shareLog, shareTerm } from "../model/copy.ts";
import { PersonAvatar } from "./Avatar.tsx";
import {
  actOnPerson,
  failureOf,
  isOut,
  type PersonAct,
  type PersonFailure,
  usePersonAct,
} from "./shareActions.ts";

const Kicker = ({ children }: { readonly children: React.ReactNode }) => (
  <h3 className="text-micro text-text-subtle font-mono tracking-[0.08em] uppercase">{children}</h3>
);

const failedLine = ({ act }: PersonFailure, share: ShareView) => {
  const name = personName(share.person);

  if (act === "revoke") return `Couldn't revoke access. ${name} still has access.`;

  return act === "renew"
    ? `Couldn't renew ${name}'s access.`
    : `Couldn't change the role. ${name} is still a ${share.role}.`;
};

/** The person's role, changed in place: it takes effect on the Host as soon as it is chosen. */
const RoleSelect = ({
  share,
  name,
  disabled,
  onChange,
}: {
  readonly share: ShareView;
  readonly name: string;
  readonly disabled: boolean;
  readonly onChange: (role: ShareRole) => void;
}) => (
  <Select
    value={share.role}
    disabled={disabled}
    onValueChange={(next) => {
      const role = ShareRole.literals.find((r) => r === next);

      if (role !== undefined && role !== share.role) onChange(role);
    }}
  >
    <SelectTrigger aria-label={`Role of ${name}`} className="h-6 w-26 justify-between gap-1.5 px-2">
      <span className="text-caption text-text-default">
        <SelectValue />
      </span>
    </SelectTrigger>
    <SelectContent>
      {ShareRole.literals.map((role) => (
        <SelectItem key={role} value={role}>
          {roleLabel(role)}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);

const PersonRow = ({
  hostKey,
  setsRole,
  share,
  now,
  onChanged,
}: {
  readonly hostKey: string;
  readonly setsRole: boolean;
  readonly share: ShareView;
  readonly now: number;
  readonly onChanged: () => void;
}) => {
  const acting = usePersonAct(hostKey, share.id);
  const busy = isOut(acting);
  const failure = failureOf(acting);
  const name = personName(share.person);

  const act = async (what: PersonAct) => {
    const answer = await actOnPerson(hostKey, ShareId.make(share.id), what);

    // A refused act changed nothing: re-reading would only hide what failed.
    if (Option.exists(answer, (a) => a.ok)) onChanged();
  };

  return (
    <li className="flex flex-col gap-0.5 py-1.5" data-testid="share-person">
      <div className="flex items-center gap-3">
        <PersonAvatar person={share.person} size={26} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-body text-text-strong truncate">{name}</span>
          <span className="text-caption text-text-subtle truncate">
            {setsRole ? shareTerm(share, now) : shareLine(share, now)}
          </span>
        </span>
        {setsRole ? (
          <RoleSelect
            share={share}
            name={name}
            disabled={busy}
            onChange={(role) => void act(role)}
          />
        ) : null}
        <Button variant="ghost" size="xs" disabled={busy} onClick={() => void act("renew")}>
          Renew
        </Button>
        <Button variant="ghost" size="xs" disabled={busy} onClick={() => void act("revoke")}>
          Revoke
        </Button>
      </div>
      {failure === null ? null : (
        <p
          className="text-caption text-failed-text pl-[38px]"
          role="alert"
          data-testid="share-person-failed"
        >
          {failedLine(failure, share)}
        </p>
      )}
    </li>
  );
};

type SharesView = RefusableView<ReadonlyArray<ShareView>, IpcError>;

/** Without `onRetry` (a refusal) no Try again: the Host would refuse the same way. */
const AccessFailed = ({ onRetry }: { readonly onRetry?: () => void }) => (
  <div
    className="bg-surface-sunken border-hairline flex items-center gap-3 border-t px-5 py-3"
    data-testid="share-access-failed"
  >
    <span className="text-caption text-text-subtle flex-1">
      Couldn't read who has access to this session.
    </span>
    {onRetry === undefined ? null : (
      <Button variant="ghost" size="xs" onClick={onRetry}>
        Try again
      </Button>
    )}
  </div>
);

export const Access = ({
  hostKey,
  setsRole,
  shares,
  onChanged,
  onRetry,
}: {
  readonly hostKey: string;
  /** Whether the Host changes a live Share's role; one before that shows the role as text. */
  readonly setsRole: boolean;
  readonly shares: SharesView;
  readonly onChanged: () => void;
  readonly onRetry: () => void;
}) =>
  RefusableView.$match(shares, {
    Loading: () => null,
    Empty: () => null,
    Ready: ({ value }) => (
      <People hostKey={hostKey} setsRole={setsRole} shares={value} onChanged={onChanged} />
    ),
    Failed: () => <AccessFailed onRetry={onRetry} />,
    Refused: () => <AccessFailed />,
    // The Host is away: the last list read, if any, stays on show.
    Away: ({ last }) =>
      Option.match(last, {
        onNone: () => null,
        onSome: (value) => (
          <People hostKey={hostKey} setsRole={setsRole} shares={value} onChanged={onChanged} />
        ),
      }),
  });

const People = ({
  hostKey,
  setsRole,
  shares,
  onChanged,
}: {
  readonly hostKey: string;
  readonly setsRole: boolean;
  readonly shares: ReadonlyArray<ShareView>;
  readonly onChanged: () => void;
}) => {
  const now = useNow();
  const live = shares.filter((s) => s.live);
  const log = shareLog(shares);

  return (
    <div className="bg-surface-sunken border-hairline flex flex-col gap-4 border-t px-5 py-4">
      {live.length === 0 ? null : (
        <section className="flex flex-col gap-1">
          <Kicker>People with access · {live.length}</Kicker>
          <ul className="flex flex-col">
            {live.map((share) => (
              <PersonRow
                key={share.id}
                hostKey={hostKey}
                setsRole={setsRole}
                share={share}
                now={now}
                onChanged={onChanged}
              />
            ))}
          </ul>
        </section>
      )}
      <section className="flex flex-col gap-2" data-testid="share-log">
        <Kicker>Share log</Kicker>
        <ol className="flex flex-col gap-1.5">
          {log.map((row) => (
            <li key={row.key} className="flex gap-4">
              <span className="text-caption text-text-subtle w-16 shrink-0 font-mono">
                {logTime(row.at, now)}
              </span>
              <span className="text-body text-text-default">{row.line}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
};
