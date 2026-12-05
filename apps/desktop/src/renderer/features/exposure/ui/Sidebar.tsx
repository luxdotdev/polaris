/**
 * The sidebar (Paper E1): the Workspace, the route filter, SERVICES with what each leaves open,
 * then ORIGINS for the selected Service: where its probes go in each Requests environment.
 */
import type { ExposureService, ExposureSnapshot } from "@polaris/protocol";
import { BranchIcon, cn, LockIcon } from "@polaris/ui";
import { useApp } from "../../../shell/hooks.ts";
import { FilterWell } from "../../requests/ui/sidebar/FilterWell.tsx";
import { useEnvironments } from "../data/hooks.tsx";
import { frameworkLabel, isLocalOrigin, originLabel } from "../model/copy.ts";
import { countService } from "../model/routes.ts";
import { type ExposureAt, updateView, useExposureView } from "../model/store.ts";
import { KICKER } from "./bits.tsx";

const ROW =
  "rounded-row focus-visible:ring-starlight flex w-full cursor-default items-center gap-2 px-2.5 text-left outline-none focus-visible:ring-2";

export const useBranch = (at: ExposureAt): string | null =>
  useApp((s) => {
    const model = s.hostModels[at.hostKey];
    const worktree = model?.sessions.get(at.sessionId)?.session.worktreeId;

    return worktree == null ? null : (model?.worktrees.get(worktree)?.branch ?? null);
  });

const Header = ({ at }: { readonly at: ExposureAt }) => {
  const name = useApp((s) => s.hostModels[at.hostKey]?.workspaces.get(at.workspaceId)?.name);
  const host = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.label);
  const branch = useBranch(at);

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <h1 className="text-heading text-text-strong min-w-0 truncate" title={name}>
        {name ?? ""}
      </h1>
      <p className="text-caption text-text-subtle flex min-w-0 items-center gap-1">
        <span className="shrink-0">{host}</span>
        {branch === null ? null : (
          <>
            <span aria-hidden="true">·</span>
            <BranchIcon size={11} className="shrink-0" />
            <span className="min-w-0 truncate font-mono">{branch}</span>
          </>
        )}
      </p>
    </div>
  );
};

const serviceNote = (service: ExposureService, probing: boolean) => {
  if (probing) return "probing";

  if (service.routes.length === 0) return "no routes";

  return `${countService(service).open} open`;
};

const Services = ({
  at,
  services,
  selected,
}: {
  readonly at: ExposureAt;
  readonly services: ReadonlyArray<ExposureService>;
  readonly selected: string | null;
}) => {
  const view = useExposureView(at);

  return (
    <section className="flex flex-col gap-1" aria-label="Services">
      <div className="flex items-baseline justify-between px-2.5 pt-3 pb-1">
        <h2 className={KICKER}>Services</h2>
        <span className="text-micro text-text-subtle tabular">{services.length}</span>
      </div>
      {services.map((s) => (
        <button
          key={s.id}
          type="button"
          aria-current={s.id === selected ? "true" : undefined}
          data-testid="exposure-service"
          onClick={() => updateView(at, { service: s.id, route: null })}
          className={cn(
            ROW,
            "py-1.5",
            s.id === selected ? "bg-fill-selected" : "hover:bg-fill-hover"
          )}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-body text-text-strong min-w-0 truncate">{s.name}</span>
            <span className="text-micro text-text-subtle min-w-0 truncate font-mono">
              {[s.id, frameworkLabel(s.frameworks)].filter((p) => p !== "").join(" · ")}
            </span>
          </span>
          <span className="text-caption text-text-subtle shrink-0">
            {serviceNote(s, view.probing.includes(s.id))}
          </span>
        </button>
      ))}
    </section>
  );
};

const Origins = ({
  at,
  service,
  current,
}: {
  readonly at: ExposureAt;
  readonly service: ExposureService;
  readonly current: boolean;
}) => {
  const view = useExposureView(at);
  const environments = useEnvironments(at);
  const choices: ReadonlyArray<string | null> = [null, ...environments];

  return (
    <section className="flex flex-col gap-1" aria-label="Origins">
      <h2 className={`${KICKER} px-2.5 pt-3 pb-1`}>Origins · {service.name}</h2>
      {choices.map((env) => {
        const chosen = env === view.environment;
        const origin = chosen && current ? service.origin : null;
        const local = origin === null ? env === null : isLocalOrigin(origin);

        return (
          <button
            key={env ?? ""}
            type="button"
            data-testid="exposure-origin"
            aria-current={chosen ? "true" : undefined}
            onClick={() => updateView(at, { environment: env })}
            className={cn(ROW, "h-7", chosen ? "bg-fill-selected" : "hover:bg-fill-hover")}
          >
            {origin === null && env !== null ? (
              <span className="w-3 shrink-0" />
            ) : local ? (
              <span className="bg-text-subtle mx-[3px] size-1.5 shrink-0 rounded-full" />
            ) : (
              <LockIcon size={12} className="text-text-subtle shrink-0" />
            )}
            <span className="text-code-inline text-text-default min-w-0 flex-1 truncate font-mono">
              {origin === null ? (env ?? "no environment") : originLabel(origin)}
            </span>
            <span className="text-caption text-text-subtle shrink-0">
              {origin === null
                ? env === null
                  ? "inferred"
                  : "environment"
                : local
                  ? "local"
                  : "remote"}
            </span>
          </button>
        );
      })}
    </section>
  );
};

export const ExposureSidebar = ({
  at,
  snapshot,
  selected,
  current,
}: {
  readonly at: ExposureAt;
  readonly snapshot: ExposureSnapshot | null;
  readonly selected: ExposureService | null;
  /** The snapshot is the chosen environment's; until then no origin shows. */
  readonly current: boolean;
}) => {
  const view = useExposureView(at);
  const services = snapshot?.services ?? [];

  return (
    <aside
      aria-label="Exposure"
      data-testid="exposure-sidebar"
      className="flex min-h-0 w-[270px] flex-1 flex-col"
    >
      <div className="px-panel pt-panel flex flex-col gap-[calc(var(--spacing-panel)*0.75)] pb-1">
        <Header at={at} />
        {services.length === 0 ? null : (
          <FilterWell
            text={view.filter}
            onText={(filter) => updateView(at, { filter })}
            label="Filter routes by path, file or method"
            placeholder="Filter routes"
            testId="exposure-filter"
          />
        )}
      </div>
      <div className="px-panel flex min-h-0 flex-1 flex-col overflow-y-auto pb-2">
        {services.length === 0 ? null : (
          <Services at={at} services={services} selected={selected?.id ?? null} />
        )}
        {selected === null ? null : <Origins at={at} service={selected} current={current} />}
      </div>
    </aside>
  );
};
