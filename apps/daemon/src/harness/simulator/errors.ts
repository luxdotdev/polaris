/**
 * What the Simulator tools answer when agent-device fails or prints too much: each failure ends
 * in a `Fix:` line for its class, and long output is cut to the Polaris MCP's budget.
 */

/** The most text a Simulator tool returns, as the Polaris MCP's tools do. */
export const OUTPUT_CAP = 16_000;

export const FIX = {
  ref: "Fix: call simulator_snapshot for fresh refs, then retry.",
  device: "Fix: call simulator_open to boot and open the device again, then retry.",
  timeout: "Fix: call simulator_snapshot to see where the screen is, then retry once.",
  other:
    "Fix: call simulator_snapshot to see the screen, then retry; if it fails the same way, tell the user what agent-device said.",
  openId: "Fix: call simulator_list for this Host's ids, then simulator_open with one of them.",
  openWithId: "Fix: call simulator_open again with one of these ids.",
  passId: "Fix: call simulator_open with the id of the device to open, from the list above.",
  install:
    "Fix: retry once; if it fails again, tell the user Polaris couldn't install agent-device on this Host.",
  start:
    "Fix: retry once; if it fails again, tell the user agent-device couldn't start on this Host.",
} as const;

const DEVICE =
  /not booted|no (?:such )?device|device[^.]* not found|unknown (?:udid|serial)|offline|shut ?down/i;

const REF = /@e\d+|\bref\b|stale|no element|element[^.]* not found|could not find|no match/i;

const TIMEOUT = /timed? ?out|timeout/i;

/** The `Fix:` line for agent-device's `message`; `deviceFix` for a device it can't find. */
export const fixFor = (message: string, deviceFix: string = FIX.device): string => {
  if (DEVICE.test(message)) return deviceFix;

  if (REF.test(message)) return FIX.ref;

  return TIMEOUT.test(message) ? FIX.timeout : FIX.other;
};

/** `message`, then its fix on its own line. */
export const withFix = (message: string, fix: string) => `${message}\n${fix}`;

/** `body`'s first `length` UTF-16 units, one fewer when that would split a surrogate pair. */
const codePoints = (body: string, length: number) => {
  const last = body.charCodeAt(length - 1);

  return last >= 0xd800 && last <= 0xdbff ? body.slice(0, length - 1) : body.slice(0, length);
};

/**
 * `body` cut to `OUTPUT_CAP` at a line break, saying how many lines were cut and what to do:
 * `next` names the narrower call.
 */
export const capped = (body: string, what: string, next: string): string => {
  if (body.length <= OUTPUT_CAP) return body;
  const lines = body.split("\n");
  const kept: string[] = [];
  let size = 0;

  for (const line of lines) {
    if (size + line.length + 1 > OUTPUT_CAP) break;
    kept.push(line);
    size += line.length + 1;
  }

  const head = kept.length === 0 ? codePoints(body, OUTPUT_CAP) : kept.join("\n");
  const cut = lines.length - kept.length;

  return `${head}\n\nCut: ${cut} ${cut === 1 ? "line" : "lines"} of ${what}. ${next}`;
};
