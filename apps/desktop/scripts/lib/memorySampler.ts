/**
 * Run by `memoryPeak.ts` under Bun, which `proc.ts` needs for bun:ffi: prints the RSS and
 * physical footprint in bytes of the process in argv until it exits or stdin closes.
 */
import { procReader } from "@polaris/bench/proc";

const pid = Number(process.argv[2]);

const reader = procReader();

const sample = () => {
  const counters = reader.read(pid);

  if (counters === null) process.exit(0);
  process.stdout.write(`${counters.rssBytes} ${counters.footprintBytes ?? "-"}\n`);
};

process.stdin.on("close", () => process.exit(0)).resume();

sample();

setInterval(sample, 50);
