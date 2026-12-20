/**
 * A route (Paper E1, E3): its handler with "Open in Edit", IN THE CODE (what the code implies and
 * why), PROBE (the unauthenticated send and its answer) and a linked Vulnerability.
 */
import type { ExposureRoute, Vulnerability } from "@polaris/protocol";
import { Button, Kbd, SEVERITY_LABELS, SeverityBadge } from "@polaris/ui";
import { commandShortcut } from "../../../../shared/keymap.ts";
import { PreExistingLabel } from "../../vulnerabilities/ui/PreExistingLabel.tsx";
import { probeStatus } from "../model/copy.ts";
import { isRead } from "../model/routes.ts";
import { ageOf, Kicker, LINK, useNow } from "./bits.tsx";
import { hasClientCapability } from "../../bridge.ts";

export interface DetailProps {
  readonly route: ExposureRoute;
  readonly host: string;
  readonly vulnerability: Vulnerability | null;
  /** Null unless a probe can go now. */
  readonly onProbe: (() => void) | null;
  /** A probe of this Service is out: the button stays, disabled. */
  readonly probing: boolean;
  readonly onOpenHandler: () => void;
  readonly onOpenSend: ((sendId: string) => void) | null;
  readonly onOpenVulnerability: (v: Vulnerability) => void;
}

const OUTCOME_WORDS = {
  open: "answered without signing in",
  "sign-in": "asked for sign-in",
  "not-found": "wasn't found",
  error: "answered with an error",
  unreachable: "didn't answer",
  "awaiting-approval": "waits on an origin approval",
  denied: "wasn't allowed by its origin approval",
  skipped: "wasn't sent",
} as const;

const IMPLIES = {
  required: "implies signed in",
  public: "implies anyone",
  unclear: "doesn’t say",
} as const;

const STATUS = { open: "Open", fixed: "Fixed", dismissed: "Dismissed" } as const;

const Field = ({ label, children }: { readonly label: string; readonly children: string }) => (
  <div className="flex gap-4">
    <span className="text-micro text-text-subtle w-10 shrink-0 font-mono uppercase">{label}</span>
    <span className="text-code-inline text-text-default min-w-0 flex-1 font-mono break-all">
      {children}
    </span>
  </div>
);

const Probe = ({ props }: { readonly props: DetailProps }) => {
  const now = useNow();
  const { route } = props;
  const probe = route.probe;

  const again =
    (props.onProbe === null && !props.probing) || !isRead(route) ? null : (
      <Button size="sm" onClick={props.onProbe ?? undefined} disabled={props.onProbe === null}>
        {props.probing ? "Probing…" : probe === null ? "Probe this service" : "Probe again"}
      </Button>
    );

  if (probe === null)
    return (
      <section className="flex flex-col gap-2.5">
        <Kicker>Probe</Kicker>
        <p className="text-caption text-text-subtle">
          {isRead(route)
            ? "Not probed yet. A probe sends one GET from this host without signing in, and shows up in Requests."
            : "Writes are never probed: a probe only reads."}
        </p>
        {again === null ? null : <div>{again}</div>}
      </section>
    );

  return (
    <section className="flex flex-col gap-2.5" data-testid="exposure-probe">
      <Kicker
        trailing={
          <span className="text-caption text-text-subtle shrink-0">
            {ageOf(probe.at, now)} ago · from {props.host}
          </span>
        }
      >
        Probe
      </Kicker>
      <p className="text-body text-text-strong">
        <span className="font-mono font-medium">{probeStatus(probe)}</span>{" "}
        <span className="text-text-default">{OUTCOME_WORDS[probe.outcome]}</span>
      </p>
      <div className="bg-well ring-hairline rounded-row flex flex-col gap-1.5 px-3 py-2.5 ring-1 ring-inset">
        <Field label="Sent">{`GET ${probe.url}`}</Field>
        <Field label="As">no cookie, no Authorization</Field>
        {probe.note === undefined ? null : <Field label="Got">{probe.note}</Field>}
      </div>
      <div className="flex items-center justify-between gap-3">
        {probe.sendId === null || props.onOpenSend === null ? (
          <span />
        ) : (
          <button
            type="button"
            className={LINK}
            onClick={() => props.onOpenSend?.(probe.sendId ?? "")}
          >
            Open send in Requests
          </button>
        )}
        {again}
      </div>
    </section>
  );
};

const VulnerabilityCard = ({ props }: { readonly props: DetailProps }) => {
  const v = props.vulnerability;

  return (
    <section className="flex flex-col gap-2.5" data-testid="exposure-vulnerability">
      <Kicker>Vulnerability</Kicker>
      {v === null ? (
        <p className="text-caption text-text-subtle">No linked vulnerability.</p>
      ) : (
        <div className="ring-hairline rounded-row flex flex-col gap-1.5 px-3 py-2.5 ring-1 ring-inset">
          <div className="flex min-w-0 items-center gap-2">
            <SeverityBadge severity={v.severity} aria-label={SEVERITY_LABELS[v.severity]} />
            <span className="text-body text-text-strong min-w-0 truncate" title={v.title}>
              {v.title}
            </span>
            {v.preExisting === true ? <PreExistingLabel /> : null}
          </div>
          <p className="text-caption text-text-subtle">
            {STATUS[v.status]} · {v.evidence._tag} · {v.id}
          </p>
          <button
            type="button"
            className={`${LINK} self-start`}
            onClick={() => props.onOpenVulnerability(v)}
          >
            Open in Vulnerabilities
            <Kbd variant="plain">{commandShortcut("view.vulnerabilities")}</Kbd>
          </button>
        </div>
      )}
    </section>
  );
};

export const RouteDetail = (props: DetailProps) => {
  const { route } = props;

  return (
    <div
      data-testid="exposure-route-detail"
      className="border-hairline flex w-[42%] max-w-[480px] min-w-[320px] flex-col gap-6 overflow-y-auto border-l px-5 py-4"
    >
      <header className="flex flex-col gap-1">
        <p className="text-code-inline min-w-0 font-mono">
          <span className="text-text-subtle mr-2">{route.method}</span>
          <span className="text-text-strong font-medium break-all">{route.path}</span>
        </p>
        <div className="flex items-center justify-between gap-3">
          <span className="text-micro text-text-subtle min-w-0 truncate font-mono">
            {route.handler.file}:{route.handler.line}
          </span>
          {hasClientCapability("editor") ? (
            <button type="button" className={LINK} onClick={props.onOpenHandler}>
              Open in Edit
              <Kbd variant="plain">{commandShortcut("view.edit")}</Kbd>
            </button>
          ) : null}
        </div>
      </header>
      <section className="flex flex-col gap-2.5">
        <Kicker
          trailing={
            <span className="text-caption text-text-subtle shrink-0">{IMPLIES[route.signIn]}</span>
          }
        >
          In the code
        </Kicker>
        <p className="text-caption text-text-default">{route.reason}</p>
      </section>
      <Probe props={props} />
      <VulnerabilityCard props={props} />
    </div>
  );
};
