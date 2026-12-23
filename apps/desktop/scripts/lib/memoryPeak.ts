/** A process's memory, sampled every 50 ms by a Bun child, so Node scripts can read footprint. */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

export interface MemorySample {
  readonly rssMiB: number;
  /** Physical footprint, as the bench gates on; null where it can't be read. */
  readonly footprintMiB: number | null;
}

const SAMPLER = fileURLToPath(new URL("memorySampler.ts", import.meta.url));

const parse = (line: string): MemorySample => {
  const [rss = "", footprint = "-"] = line.split(" ");

  return {
    rssMiB: Number(rss) / 1048576,
    footprintMiB: footprint === "-" ? null : Number(footprint) / 1048576,
  };
};

const higher = (a: MemorySample, b: MemorySample): MemorySample => ({
  rssMiB: Math.max(a.rssMiB, b.rssMiB),
  footprintMiB:
    a.footprintMiB === null || b.footprintMiB === null
      ? null
      : Math.max(a.footprintMiB, b.footprintMiB),
});

/** Resolves once the first sample is in; `stop` ends sampling and returns the peaks since then. */
export const watchMemory = (pid: number) =>
  new Promise<{
    readonly before: MemorySample;
    readonly latest: () => MemorySample;
    readonly stop: () => MemorySample;
  }>((resolve, reject) => {
    const child = spawn("bun", [SAMPLER, String(pid)], { stdio: ["pipe", "pipe", "inherit"] });
    let latest: MemorySample | null = null;
    let peak: MemorySample | null = null;

    createInterface({ input: child.stdout }).on("line", (line) => {
      const sample = parse(line);
      const first = latest === null;

      latest = sample;
      peak = peak === null ? sample : higher(peak, sample);

      if (!first) return;

      resolve({
        before: sample,
        latest: () => latest ?? sample,
        stop: () => {
          child.kill();

          return peak ?? sample;
        },
      });
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (latest === null) reject(new Error(`no memory sample of ${pid} (sampler exit ${code})`));
    });
  });
