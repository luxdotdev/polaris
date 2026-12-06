/**
 * The Host's devices through agent-device: the list `simulator_list` shows, and the device
 * `simulator_open` picks when it is given no id.
 */
import { jsonOutcome, type AgentDeviceRun } from "./agentDevice.ts";
import { FIX } from "./errors.ts";
import {
  describeDevice,
  DeviceList,
  LABEL,
  type ListedDevice,
  NONE_LISTED,
  type Platform,
} from "./platforms.ts";

export interface DeviceSource {
  /** Why `platform`'s Simulators can't run now, or null. */
  readonly blocker: (platform: Platform) => Promise<string | null>;
  /** The platforms this Host could run. */
  readonly platforms: () => Promise<ReadonlyArray<Platform>>;
}

/** One platform's devices, or why it has none to show: `failed` when listing them failed. */
type Section =
  | { readonly platform: Platform; readonly devices: ReadonlyArray<ListedDevice> }
  | { readonly platform: Platform; readonly reason: string; readonly failed: boolean };

const sectionOf = async (
  run: AgentDeviceRun,
  source: DeviceSource,
  platform: Platform
): Promise<Section> => {
  const blocked = await source.blocker(platform);

  if (blocked !== null) return { platform, reason: blocked, failed: false };

  const outcome = jsonOutcome(
    await run(["devices", "--platform", platform, "--json"], { timeoutMs: 60_000 }),
    DeviceList
  );

  return outcome.ok
    ? { platform, devices: outcome.data.devices }
    : { platform, reason: outcome.message, failed: true };
};

const sections = async (run: AgentDeviceRun, source: DeviceSource) =>
  Promise.all((await source.platforms()).map((platform) => sectionOf(run, source, platform)));

const textOf = (section: Section) => {
  if ("reason" in section) return `${LABEL[section.platform]}: ${section.reason}`;

  return section.devices.length === 0
    ? NONE_LISTED[section.platform]
    : section.devices.map((device) => describeDevice(section.platform, device)).join("\n");
};

/** Each platform's devices, or why it can't run them yet. */
export const listDevices = async (run: AgentDeviceRun, source: DeviceSource) =>
  (await sections(run, source)).map(textOf).join("\n\n");

export interface Chosen {
  readonly platform: Platform;
  readonly id: string;
}

/** The only booted device, or why there is no one to pick, with the list to pick from. */
export const onlyBooted = async (
  run: AgentDeviceRun,
  source: DeviceSource
): Promise<Chosen | { readonly error: string }> => {
  const found = await sections(run, source);

  const booted = found.flatMap((section) =>
    "devices" in section
      ? section.devices
          .filter((device) => device.booted === true)
          .map((device) => ({ platform: section.platform, id: device.id }))
      : []
  );

  const [only] = booted;
  const unlisted = found.filter((section) => "failed" in section && section.failed);

  if (unlisted.length > 0)
    return {
      error: `simulator_open can't pick a device: listing ${unlisted.map((section) => LABEL[section.platform]).join(" and ")} devices failed, so another may be booted.\n${found.map(textOf).join("\n\n")}\n${FIX.passId}`,
    };

  if (only !== undefined && booted.length === 1) return only;
  const why = booted.length === 0 ? "no device is booted" : `${booted.length} devices are booted`;

  return {
    error: `simulator_open needs an id: no Simulator is shown in this session and ${why}.\n${found.map(textOf).join("\n\n")}\n${FIX.openWithId}`,
  };
};
