/**
 * The panel's header (Paper E1, E4): the Service, its folder, frameworks and route count; the
 * origin its probes go to; the one primary, "Probe n not yet probed ⌘↵"; and the summary.
 */
import type { ExposureService } from "@polaris/protocol";
import { Button, ButtonKeycap, LockIcon } from "@polaris/ui";
import { Option } from "effect";
import { shortcutLabel } from "../../../../shared/chord.ts";
import { plural } from "../../../shell/copy.ts";
import {
  frameworkLabel,
  incompleteNote,
  isLocalOrigin,
  originLabel,
  summary,
} from "../model/copy.ts";
import { ProbeView } from "../model/probe.ts";
import { countService } from "../model/routes.ts";
import { useBranch } from "./Sidebar.tsx";
import type { ExposureAt } from "../model/store.ts";

export interface HeaderProps {
  readonly at: ExposureAt;
  readonly service: ExposureService;
  readonly probe: ProbeView;
  /** Null unless a probe can go now. */
  readonly onProbe: (() => void) | null;
  /** The chosen environment's snapshot hasn't arrived: the shown origin isn't its own. */
  readonly switching: boolean;
}

const Origin = ({
  service,
  switching,
}: {
  readonly service: ExposureService;
  readonly switching: boolean;
}) => {
  if (switching)
    return (
      <span className="text-caption text-text-subtle" data-testid="exposure-origin-switching">
        Reading this environment’s origin…
      </span>
    );

  if (service.origin === null)
    return (
      <span className="text-caption text-text-subtle" data-testid="exposure-no-origin">
        No origin: set {service.originVariable} in a Requests environment
      </span>
    );
  const local = isLocalOrigin(service.origin);

  return (
    <span
      className="ring-hairline rounded-control flex h-7 min-w-0 items-center gap-2 px-2.5 ring-1 ring-inset"
      data-testid="exposure-origin-pill"
      title={
        service.originSource === "environment"
          ? `From ${service.originVariable}`
          : "Inferred from the code"
      }
    >
      {local ? (
        <span className="bg-text-subtle size-1.5 shrink-0 rounded-full" />
      ) : (
        <LockIcon size={12} className="text-text-subtle shrink-0" />
      )}
      <span className="text-code-inline text-text-strong min-w-0 truncate font-mono">
        {originLabel(service.origin)}
      </span>
      <span className="text-caption text-text-subtle shrink-0">
        {local ? "local origin" : "remote origin"}
      </span>
    </span>
  );
};

const probeLabel = (unprobed: number) =>
  unprobed === 0 ? "Probe again" : `Probe ${unprobed} not yet probed`;

/** The primary shows unless the Host is away or there is nowhere to probe. */
const showsButton = (probe: ProbeView) =>
  !ProbeView.$is("Off")(probe) || probe.reason === "switching";

const refusalOf = (probe: ProbeView) =>
  ProbeView.$is("Ready")(probe) ? Option.getOrNull(probe.refusal) : null;

export const PanelHeader = ({ at, service, probe, onProbe, switching }: HeaderProps) => {
  const counts = countService(service);
  const branch = useBranch(at);
  const note = incompleteNote(service.incomplete);
  const probing = ProbeView.$is("Probing")(probe);
  const probeError = refusalOf(probe);

  const facts = [
    service.id,
    frameworkLabel(service.frameworks),
    `${plural(counts.routes, "route")}${branch === null ? "" : ` on ${branch}`}`,
  ].filter((f) => f !== "");

  return (
    <header className="border-hairline flex shrink-0 flex-col gap-2.5 border-b px-6 pt-5 pb-4">
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="text-heading text-text-strong min-w-0 truncate">{service.name}</h2>
          <p className="text-micro text-text-subtle min-w-0 truncate font-mono">
            {facts.join(" · ")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Origin service={service} switching={switching} />
          {showsButton(probe) ? (
            <Button
              variant="primary"
              onClick={onProbe ?? undefined}
              disabled={onProbe === null}
              data-testid="exposure-probe-button"
            >
              {probing ? "Probing…" : probeLabel(counts.unprobed)}
              {probing ? null : <ButtonKeycap>{shortcutLabel("CmdOrCtrl+Enter")}</ButtonKeycap>}
            </Button>
          ) : null}
        </div>
      </div>
      <p className="text-body text-text-default max-w-[760px]" data-testid="exposure-summary">
        {probing && service.origin !== null
          ? `Probing ${originLabel(service.origin)} without signing in. Each probe is a send you can find in Requests; results land when it finishes.`
          : summary(counts)}
      </p>
      {note === null ? null : <p className="text-caption text-text-subtle">{note}</p>}
      {probeError === null ? null : (
        <p className="text-caption text-failed-text" role="alert">
          The probe didn’t run: {probeError}
        </p>
      )}
    </header>
  );
};
