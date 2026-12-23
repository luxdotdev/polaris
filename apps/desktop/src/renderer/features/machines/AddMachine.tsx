/**
 * "Add a host": pick an alias from `~/.ssh/config` (or, on Windows, a WSL
 * distro: Paper W1), name it, optionally mark it with a colour, and leave
 * agent forwarding off unless needed. Never asks for an IP or a key. Adding
 * probes the Host and asks before installing.
 */
import { Button, cn, Input, Switch } from "@polaris/ui";
import {
  askAgain,
  askAnswer,
  askFor,
  askOf,
  askStart,
  type AskState,
  RefusableView,
} from "@polaris/view-state";
import { type ReactNode, useEffect, useState } from "react";
import type { SshAliasView, WslDistrosView } from "../../../shared/api.ts";
import { polaris } from "../bridge.ts";
import { addHost, type AddHostSnapshot, canAdd, type Picked, pickHost } from "./addHost.ts";
import { AddWsl } from "./AddWsl.tsx";
import { wslFooter, wslSection } from "./wsl.ts";

/** Low-chroma marks for telling machines apart; never a signal hue (rule/colour-means-something). */
export const MACHINE_COLOURS: ReadonlyArray<{ readonly name: string; readonly value: string }> = [
  { name: "Slate", value: "#8A93A6" },
  { name: "Sage", value: "#8FA58E" },
  { name: "Sand", value: "#B3A286" },
  { name: "Clay", value: "#B08A80" },
  { name: "Heather", value: "#9C8FB0" },
];

export interface AddMachineProps {
  /** Aliases (and distro names) already added; they aren't offered again. */
  readonly taken: ReadonlySet<string>;
  /** The WSL distros, when the main process has answered; `unsupported` hides the section. */
  readonly wsl?: WslDistrosView | null;
  readonly onLookAgain?: () => void;
  /** The flow's machine (`addHost.ts`): what is picked, and whether it is adding or added. */
  readonly flow: AddHostSnapshot;
  readonly onCancel: () => void;
}

const where = (alias: SshAliasView) => {
  const host = alias.hostName ?? alias.alias;

  return alias.user === null ? host : `${alias.user}@${host}`;
};

const AliasList = ({
  aliases,
  selected,
  disabled,
  onSelect,
}: {
  readonly aliases: ReadonlyArray<SshAliasView>;
  readonly selected: string | null;
  readonly disabled: boolean;
  readonly onSelect: (alias: SshAliasView) => void;
}) => (
  <ul
    role="radiogroup"
    aria-label="Host from ~/.ssh/config"
    className="flex max-h-[220px] flex-col overflow-y-auto"
  >
    {aliases.map((alias) => (
      <li key={alias.alias}>
        <button
          type="button"
          role="radio"
          aria-checked={selected === alias.alias}
          disabled={disabled}
          onClick={() => onSelect(alias)}
          className={cn(
            "h-row px-row-x flex w-full cursor-default items-center gap-3 rounded-row text-left",
            selected === alias.alias ? "bg-fill-selected" : "hover:bg-fill-hover"
          )}
        >
          <span className="text-code-inline text-text-strong w-[160px] shrink-0 truncate font-mono">
            {alias.alias}
          </span>
          <span className="text-caption text-text-subtle truncate">{where(alias)}</span>
        </button>
      </li>
    ))}
  </ul>
);

const Swatches = ({
  value,
  disabled,
  onChange,
}: {
  readonly value: string | null;
  readonly disabled: boolean;
  readonly onChange: (value: string | null) => void;
}) => (
  <div role="radiogroup" aria-label="Colour" className="flex items-center gap-1.5">
    {[{ name: "None", value: null }, ...MACHINE_COLOURS].map((colour) => (
      <button
        key={colour.name}
        type="button"
        role="radio"
        aria-label={colour.name}
        aria-checked={value === colour.value}
        disabled={disabled}
        onClick={() => onChange(colour.value)}
        className={cn(
          "flex size-6 cursor-default items-center justify-center rounded-control border",
          value === colour.value ? "border-text-subtle" : "border-transparent hover:border-hairline"
        )}
      >
        <span
          aria-hidden
          className={cn(
            "size-3 rounded-[3px]",
            colour.value === null && "border-text-faint border border-dashed"
          )}
          style={colour.value === null ? undefined : { background: colour.value }}
        />
      </button>
    ))}
  </div>
);

const SSH_CONFIG = "~/.ssh/config";

type Aliases = AskState<typeof SSH_CONFIG, ReadonlyArray<SshAliasView>, string>;

/** `~/.ssh/config`'s aliases, asked once per form and again on Read again; a failure is said. */
const useAliases = () => {
  const [state, setState] = useState<Aliases>(() => askStart(SSH_CONFIG));

  const { ask } = state;

  useEffect(() => {
    let live = true;

    void polaris()
      .request("machines.sshAliases", {})
      .then(
        (result) =>
          live &&
          setState((s) =>
            askAnswer(s, ask, result.ok ? result : { ok: false, error: result.error.message })
          )
      );

    return () => {
      live = false;
    };
  }, [ask]);

  return {
    view: askOf(state, SSH_CONFIG, "connected"),
    again: () => setState((s) => askAgain(askFor(s, SSH_CONFIG), { keep: "none" })),
  };
};

const Line = ({ wsl, children }: { readonly wsl: boolean; readonly children: ReactNode }) => (
  <p className={cn("text-caption text-text-subtle", wsl && "px-row-x")}>{children}</p>
);

export const AddMachine = ({
  taken,
  wsl = null,
  onLookAgain = () => undefined,
  flow,
  onCancel,
}: AddMachineProps) => {
  const aliases = useAliases();
  const picked = flow.context.picked;
  const alias = picked?.alias ?? null;
  const [label, setLabel] = useState("");
  const [colour, setColour] = useState<string | null>(null);
  const [forwardAgent, setForwardAgent] = useState(false);
  // Only choosing takes edits: adding sends what was set, and added is on its way to the page.
  const locked = flow.value !== "choosing";

  const found = RefusableView.$is("Ready")(aliases.view) ? aliases.view.value : [];
  const offered = found.filter((a) => !taken.has(a.alias));
  const section = wslSection(wsl);
  const withWsl = section.kind !== "hidden";

  const distros =
    section.kind === "distros"
      ? section.distros.filter((d) => d.unsupported === null && !taken.has(d.name))
      : [];

  const live = canAdd(flow.value, picked, {
    ssh: offered.map((a) => a.alias),
    wsl: distros.map((d) => d.name),
  });

  const pick = (kind: Picked["kind"], name: string) => {
    pickHost({ kind, alias: name });
    setLabel((current) => (current === "" || current === alias ? name : current));
  };

  const add = () => {
    if (picked === null || !live) return;
    addHost({ picked, label, colour, forwardAgent });
  };

  const aliasesBody = RefusableView.$match(aliases.view, {
    Loading: () => <Line wsl={withWsl}>Reading ~/.ssh/config…</Line>,
    Away: () => <Line wsl={withWsl}>Reading ~/.ssh/config…</Line>,
    Failed: ({ error }) => (
      <div className={cn("flex items-center gap-3", withWsl && "px-row-x")}>
        <p className="text-caption text-text-subtle flex-1">Couldn't read ~/.ssh/config: {error}</p>
        <Button disabled={locked} onClick={aliases.again}>
          Read again
        </Button>
      </div>
    ),
    Refused: ({ error }) => <Line wsl={withWsl}>Couldn't read ~/.ssh/config: {error}</Line>,
    Empty: () => <NoAliases wsl={withWsl} />,
    Ready: () =>
      offered.length === 0 ? (
        <NoAliases wsl={withWsl} />
      ) : (
        <AliasList
          aliases={offered}
          selected={picked?.kind === "ssh" ? picked.alias : null}
          disabled={locked}
          onSelect={(chosen) => pick("ssh", chosen.alias)}
        />
      ),
  });

  return (
    <section
      aria-label="Add a host"
      data-testid="add-machine"
      className="border-hairline bg-surface-raised p-panel rounded-card flex flex-col gap-4 border"
    >
      <div className="flex flex-col gap-1">
        <p className="text-heading-sm text-text-strong">Add a host</p>
        <p className="text-caption text-text-subtle">
          {withWsl
            ? "A WSL distro on this PC, or an alias from ~/.ssh/config. The first install asks for your approval."
            : "Hosts come from ~/.ssh/config, so ssh already knows the address, user and key."}
        </p>
      </div>
      <AddWsl
        view={wsl}
        taken={taken}
        selected={picked?.kind === "wsl" ? picked.alias : null}
        disabled={locked}
        onSelect={(distro) => pick("wsl", distro.name)}
        onLookAgain={onLookAgain}
      />
      {withWsl ? (
        <p className="text-caption text-text-subtle px-row-x -mb-3 font-medium">
          From ~/.ssh/config
        </p>
      ) : null}
      {aliasesBody}
      <div className="flex items-center gap-3">
        <label className="flex flex-1 items-center gap-3">
          <span className="text-label text-text-default w-[72px] shrink-0">Name</span>
          <Input
            value={label}
            placeholder="Vega Studio"
            disabled={locked}
            onChange={(event) => setLabel(event.target.value)}
            className="flex-1"
          />
        </label>
        <Swatches value={colour} disabled={locked} onChange={setColour} />
      </div>
      {picked?.kind === "wsl" ? null : (
        <label className="flex items-center gap-3">
          <span className="flex flex-1 flex-col gap-0.5">
            <span className="text-label text-text-default">Forward ssh-agent</span>
            <span className="text-caption text-text-subtle">
              Off unless agents there need your keys for git.
            </span>
          </span>
          <Switch
            checked={forwardAgent}
            disabled={locked}
            onCheckedChange={setForwardAgent}
            aria-label="Forward ssh-agent"
          />
        </label>
      )}
      <div className="flex items-center justify-end gap-3">
        {flow.context.added === null ? null : (
          <p className="text-caption text-text-subtle flex-1" role="status">
            Added. Opening {flow.context.added.label}…
          </p>
        )}
        {picked?.kind === "wsl" && flow.context.added === null ? (
          <p className="text-caption text-text-subtle flex-1" data-testid="wsl-footer">
            {wslFooter(picked.alias)}
          </p>
        ) : null}
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={!live} onClick={add}>
          Add host
        </Button>
      </div>
    </section>
  );
};

const NoAliases = ({ wsl }: { readonly wsl: boolean }) => (
  <Line wsl={wsl}>
    No other hosts in ~/.ssh/config. Add a Host block there, then open this again.
  </Line>
);
