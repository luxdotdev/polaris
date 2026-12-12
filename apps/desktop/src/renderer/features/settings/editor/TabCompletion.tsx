/**
 * SR-02's Tab completion card, behind one switch: behaviour beside the model on the picked
 * machine, then where each host's completion runs, and a model server of your own.
 */
import { useEffect, useState } from "react";
import { Option, Schema } from "effect";
import {
  cn,
  Input,
  SettingsButton,
  SettingsCard,
  SettingsGrid,
  SettingsSelect,
  SettingsSwitch,
  SettingsWell,
} from "@polaris/ui";
import type { HostView } from "../../../../shared/api.ts";
import { clientCopy } from "../../../../shared/clientCopy.ts";
import {
  ConfiguredPredictionEndpoint,
  type PredictionClientEndpoints,
} from "../../../../shared/predictionPlacement.ts";
import { polaris } from "../../bridge.ts";
import { CompletionPlacement } from "./CompletionPlacement.tsx";
import { ClearHistoryRow, EditPredictionRows } from "./EditPredictionRows.tsx";
import { useEndpointWrite, writeEndpoints } from "./endpoints.ts";
import { ManagedModel } from "./ManagedModel.tsx";
import { inSentence, memoryLine, placementRow, type ModelServerMemory } from "./placementRows.ts";
import {
  hostConnected,
  inspectPredictionHost,
  loadPredictionSettings,
  preferencesOf,
  setClientEndpoints,
  setPredictionEnabled,
  setPredictionPreferences,
  usePrediction,
} from "../../editor/prediction/store.ts";

const CONTROL =
  "bg-surface-sunken border-hairline rounded-control text-body text-text-default h-row min-w-0 border px-row-pad";

const EndpointForm = ({
  endpoints,
  save,
  machine,
  machineKey,
  ready,
}: {
  readonly endpoints: PredictionClientEndpoints;
  readonly save: (endpoints: PredictionClientEndpoints) => Promise<void>;
  readonly machine: string;
  /** The machine's write slot: one Add or Remove at a time, each built from the saved list. */
  readonly machineKey: string;
  /** The machine's preferences arrived, so a write keeps the rest of them. */
  readonly ready: boolean;
}) => {
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState("openai");
  const [invalid, setError] = useState<string | null>(null);
  const write = useEndpointWrite(machineKey);
  // Waiting on the saved list or a write out: nothing in the form may write over it.
  const saving = write.value === "pending" || !ready;

  const error =
    invalid ?? (write.value === "failed" ? Option.getOrNull(write.context.error) : null);

  const submit = () => {
    if (saving) return;

    const endpoint = Schema.decodeUnknownOption(ConfiguredPredictionEndpoint)({
      kind,
      url: url.trim(),
    });

    if (Option.isNone(endpoint)) {
      setError("Use localhost or a private IP address, without credentials, query or fragment.");

      return;
    }

    setError(null);

    void writeEndpoints(machineKey, () =>
      save([...endpoints.filter((item) => item.url !== endpoint.value.url), endpoint.value])
    ).then((outcome) => {
      if (Option.isSome(outcome) && outcome.value.ok) setUrl("");
    });
  };

  const remove = (at: number) => {
    if (saving) return;
    setError(null);
    void writeEndpoints(machineKey, () => save(endpoints.filter((_value, index) => index !== at)));
  };

  return (
    <div className="gap-gap flex flex-col">
      {endpoints.map((endpoint, at) => (
        <div key={`${endpoint.kind}:${endpoint.url}`} className="flex min-w-0 items-center gap-3">
          <span
            className="text-caption text-text-subtle min-w-0 flex-1 truncate font-mono"
            title={endpoint.url}
          >
            {endpoint.url}
          </span>
          <SettingsButton
            variant="ghost"
            disabled={saving}
            onClick={() => remove(at)}
            aria-label={`Remove ${endpoint.url} on ${machine}`}
          >
            Remove
          </SettingsButton>
        </div>
      ))}
      <form
        className="gap-gap flex flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label className="text-caption text-text-subtle flex items-center gap-4">
          Server
          <select
            aria-label={`Model server kind on ${machine}`}
            value={kind}
            disabled={saving}
            onChange={(event) => setKind(event.target.value)}
            className={`${CONTROL} flex-1`}
          >
            <option value="openai">llama-server / LM Studio</option>
            <option value="ollama">Ollama</option>
          </select>
        </label>
        <label className="text-caption text-text-subtle gap-gap flex flex-col">
          Endpoint URL on {machine}
          <Input
            value={url}
            maxLength={2048}
            spellCheck={false}
            className="font-mono"
            placeholder="http://127.0.0.1:8080"
            disabled={saving}
            onChange={(event) => setUrl(event.target.value)}
          />
        </label>
        <div className="flex justify-end">
          <SettingsButton
            type="submit"
            disabled={saving || url.trim().length === 0 || endpoints.length >= 16}
          >
            Add endpoint
          </SettingsButton>
        </div>
      </form>
      {error && (
        <p role="status" className="text-caption text-text-subtle">
          {error}
        </p>
      )}
    </div>
  );
};

export const TabCompletion = ({ hosts }: { readonly hosts: ReadonlyArray<HostView> }) => {
  const state = usePrediction((value) => value);
  const [chosen, setScope] = useState("client");
  // One slot per source, so one source's success never clears another's failure.
  const [errors, setErrors] = useState<Readonly<Record<string, string | null>>>({});

  const failed = (source: string) => (message: string | null) =>
    setErrors((current) => ({ ...current, [source]: message }));

  const [memory, setMemory] = useState<ModelServerMemory | null>(null);
  const [ownOpen, setOwnOpen] = useState(false);

  const keys = hosts.map((host) => host.key).join("\u0000");
  const epochs = hosts.map((host) => host.status.epoch).join("\u0000");

  // A Host that left takes its own failures, and the well's pick of it, with it.
  const [listedKeys, setListedKeys] = useState(keys);

  if (listedKeys !== keys) {
    const listed = new Set(keys.split("\u0000").filter(Boolean));

    const gone = (source: string) => {
      const at = source.indexOf("/");
      const kind = source.slice(0, at);

      return (kind === "inspect" || kind === "placement") && !listed.has(source.slice(at + 1));
    };

    setListedKeys(keys);
    setErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([source]) => !gone(source)))
    );

    if (chosen !== "client" && !listed.has(chosen)) setScope("client");
  }

  useEffect(() => {
    const api = polaris();
    let live = true;

    void loadPredictionSettings(api).then(
      () => live && failed("load")(null),
      (cause) => live && failed("load")(String(cause))
    );

    for (const hostKey of keys.split("\u0000").filter(Boolean))
      void inspectPredictionHost(api, hostKey, true).then(
        () => live && failed(`inspect/${hostKey}`)(null),
        (cause) => live && failed(`inspect/${hostKey}`)(String(cause))
      );
    void api.request("prediction.resources.get", {}).then((result) => {
      if (live && result.ok) setMemory(result.value);
    });

    return () => {
      live = false;
    };
  }, [keys, epochs]);

  const local = hosts.find((host) => host.kind === "local");
  const clientLabel = local?.label ?? clientCopy().localHost;
  const localKey = local?.key ?? "local";
  const localConnected = local?.status.state === "connected";

  // A machine that left the list hands the well back to this machine, never its raw key.
  const scopeHost = hosts.find((host) => host.key === chosen && host.kind !== "local");
  const scope = scopeHost === undefined ? "client" : chosen;
  const machine = scopeHost?.label ?? clientLabel;
  const endpoints = scope === "client" ? state.clientEndpoints : preferencesOf(scope).hostEndpoints;

  // A machine with an endpoint of its own shows it; an empty form stays folded.
  useEffect(() => {
    if (endpoints.length > 0) setOwnOpen(true);
  }, [endpoints.length]);

  const save = async (value: PredictionClientEndpoints) => {
    if (scope === "client") await setClientEndpoints(polaris(), value);
    else
      await setPredictionPreferences(polaris(), scope, {
        ...preferencesOf(scope),
        hostEndpoints: value,
      });

    const key =
      scope === "client" ? hosts.find((host) => hostConnected(hosts, host.key))?.key : scope;

    // The endpoint is saved; checking the Host again reports into that Host's own slot.
    if (key)
      void inspectPredictionHost(polaris(), key, true).then(
        () => failed(`inspect/${key}`)(null),
        (cause) => failed(`inspect/${key}`)(String(cause))
      );
  };

  const enabled = async (on: boolean) => {
    try {
      await setPredictionEnabled(polaris(), on);
      failed("enable")(null);
    } catch (cause) {
      failed("enable")(String(cause));
    }
  };

  const shown = [
    ...new Set(Object.values(errors).filter((m): m is string => m !== null && m !== "")),
  ];

  const machines = [
    { value: "client", label: clientLabel },
    ...hosts
      .filter((host) => host.kind !== "local")
      .map((host) => ({ value: host.key, label: host.label })),
  ];

  const ramBytes =
    (scope === "client"
      ? state.inspections[localKey]?.client.machine.ramBytes
      : state.inspections[scope]?.host?.machine.ramBytes) ?? null;

  return (
    <SettingsCard
      id="tab-completion"
      aria-label="Tab completion"
      title={
        <span className="flex items-baseline gap-2">
          Tab completion
          <span className="text-caption text-text-subtle font-normal">
            {state.enabled ? `Suggests as you type · models run on ${machine}` : "Off"}
          </span>
        </span>
      }
      aside={
        <SettingsSwitch
          aria-label="Enable tab completion"
          checked={state.enabled}
          disabled={!state.loaded}
          onCheckedChange={(on) => void enabled(on)}
        />
      }
      status={memoryLine(memory, clientLabel) ?? "Runs locally"}
      action={
        <SettingsButton aria-expanded={ownOpen} onClick={() => setOwnOpen(!ownOpen)}>
          Use my own model server…
        </SettingsButton>
      }
    >
      <div
        className={cn(
          "gap-gap flex flex-col transition-opacity duration-120",
          !state.enabled && "opacity-(--opacity-dimmed)"
        )}
      >
        <SettingsGrid>
          <SettingsWell>
            <EditPredictionRows hosts={hosts} onError={failed("behaviour")} />
          </SettingsWell>
          <ManagedModel
            key={scope}
            hostKey={scope === "client" ? localKey : scope}
            side={scope === "client" ? "client" : "host"}
            machine={machine}
            connected={scope === "client" ? localConnected : hostConnected(hosts, scope)}
            ramBytes={ramBytes}
            picker={
              <SettingsSelect
                label="Model server machine"
                value={scope}
                options={machines}
                onChange={setScope}
              />
            }
          >
            <ClearHistoryRow />
          </ManagedModel>
        </SettingsGrid>
        <CompletionPlacement
          rows={hosts.map((host) =>
            placementRow({
              host: { key: host.key, label: host.label, state: host.status.state },
              preferences: state.preferences[host.key],
              inspection: state.inspections[host.key],
              result: state.results[host.key],
              clientName: clientLabel,
            })
          )}
          colours={Object.fromEntries(hosts.map((host) => [host.key, host.colour]))}
          onChange={(hostKey, patch) =>
            void setPredictionPreferences(polaris(), hostKey, {
              ...preferencesOf(hostKey),
              ...patch,
            }).then(
              () => failed(`placement/${hostKey}`)(null),
              (cause) => failed(`placement/${hostKey}`)(String(cause))
            )
          }
        />
        {ownOpen ? (
          <SettingsWell aria-label="Use my own model server" rows={false}>
            <div className="px-panel gap-gap flex flex-col py-[calc(var(--spacing-panel)-2px)]">
              <span className="text-caption text-text-subtle">
                Run llama-server, LM Studio or Ollama on {inSentence(machine)}; a next-edit model
                there is used before anything is downloaded.
              </span>
              <EndpointForm
                key={scope}
                endpoints={endpoints}
                machine={machine}
                machineKey={scope}
                ready={scope === "client" ? state.loaded : state.preferences[scope] !== undefined}
                save={save}
              />
            </div>
          </SettingsWell>
        ) : null}
        {shown.map((message) => (
          <p key={message} role="status" className="px-gap text-caption text-text-subtle">
            {message}
          </p>
        ))}
      </div>
    </SettingsCard>
  );
};
