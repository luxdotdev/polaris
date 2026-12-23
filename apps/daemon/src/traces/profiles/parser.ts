import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAbsolute, relative } from "node:path";
import { Schema } from "effect";
import { redactText } from "../redact.ts";
import {
  ProfileError,
  type ProfileDetail,
  type ProfileFunction,
  type ProfileNode,
} from "@polaris/protocol";

const Nonnegative = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const CpuNode = Schema.Struct({
  id: Schema.Int,
  callFrame: Schema.Struct({
    functionName: Schema.String.check(Schema.isMaxLength(8192)),
    url: Schema.String.check(Schema.isMaxLength(16384)),
    lineNumber: Schema.Int,
    columnNumber: Schema.optionalKey(Schema.Int),
  }),
  children: Schema.optionalKey(Schema.Array(Schema.Int)),
});

// Check owned JSON arrays in place instead of decoding a second copy of each array.
const boundedArray = <A>(limit: number, isElement: (input: unknown) => input is A) =>
  Schema.declare<A[]>(
    (input): input is A[] => Array.isArray(input) && input.length <= limit && input.every(isElement)
  );

/** The most call-tree nodes a CPU profile may hold. */
export const MAX_PROFILE_NODES = 200_000;

const CpuProfile = Schema.Struct({
  startTime: Nonnegative,
  endTime: Nonnegative,
  nodes: boundedArray(MAX_PROFILE_NODES, Schema.is(CpuNode)),
  samples: boundedArray(2_000_000, (input): input is number => Number.isSafeInteger(input)),
  timeDeltas: boundedArray(2_000_000, (input): input is number => Number.isFinite(input)),
});

export const invalidProfile = () =>
  new ProfileError({
    code: "E-PROFILE-INVALID",
    message: "The CPU profile is malformed or exceeds the capture limits.",
    fix: "Run a shorter command with Node or Bun CPU profiling and retry.",
  });

const location = (url: string, checkout: string): string | null => {
  if (!url || /^(?:bun|builtin|native):/.test(url)) return null;
  let path = url;

  if (url.startsWith("file:")) {
    try {
      path = fileURLToPath(url);
    } catch {
      return redactText(url);
    }
  }

  if (!isAbsolute(path)) return redactText(path);
  let local = relative(checkout, path);

  if (local === ".." || local.startsWith("../") || isAbsolute(local)) {
    try {
      path = realpathSync(path);
      local = relative(checkout, path);
    } catch {}
  }

  return redactText(
    local !== ".." && !local.startsWith("../") && !isAbsolute(local) ? local : path
  );
};

/** Load the raw string only at the JSON boundary so aggregation does not retain it. */
export const parseProfileFrom = (
  read: () => string,
  checkout: string
): Omit<ProfileDetail, "profile"> & { durationMs: number; clockStartMicros: number } =>
  aggregateProfile(prepareProfile(readCpuProfile(read), checkout));

export const parseProfile = (raw: string, checkout: string) =>
  parseProfileFrom(() => raw, checkout);

const readCpuProfile = (read: () => string) => {
  const cpu: unknown = JSON.parse(read());
  Schema.asserts(CpuProfile, cpu);

  return cpu;
};

const prepareProfile = (cpu: typeof CpuProfile.Type, checkout: string) => {
  const { startTime, endTime, samples, timeDeltas, nodes } = cpu;

  if (endTime < startTime || samples.length !== timeDeltas.length) throw invalidProfile();
  const { parents, byId, ids } = profileParents(nodes);
  validateDepths(parents);
  const index = profileFunctions(nodes, parents, checkout);

  for (let i = 0; i < samples.length; i++) {
    const node = byId.get(samples[i]!);

    if (node === undefined) throw invalidProfile();
    samples[i] = node;
  }

  return { startTime, endTime, samples, timeDeltas, parents, ids, index };
};

const aggregateProfile = (cpu: ReturnType<typeof prepareProfile>) => {
  const { parents, ids, index, startTime, endTime } = cpu;
  const { functions, functionOf } = index;
  const durationMs = (endTime - startTime) / 1000;
  const { samples, timeDeltas } = chronologicalSamples(cpu);
  const idleOf = idleGaps(timeDeltas);
  const nodes: MutableNode[] = [];
  const stackWeights = new Float64Array(parents.length).fill(-1);
  const sampledNodes: number[] = [];
  const stack: number[] = [];
  const active: number[] = [];
  const totalsSeen = new Uint32Array(functions.length + 1);
  let sampleNumber = 0;
  let elapsed = 0;
  let idleFunction: number | null = null;

  const add = (micros: number) => {
    const ms = micros / 1000;

    if (elapsed + ms > durationMs + 1) throw invalidProfile();
    const time = Math.min(ms, Math.max(0, durationMs - elapsed));

    if (stack.length === 0) {
      active.length = 0;
      elapsed += time;

      return time;
    }

    functions[stack.at(-1)!]!.selfMs += time;

    sampleNumber++;

    for (const f of stack) {
      if (totalsSeen[f] === sampleNumber) continue;
      totalsSeen[f] = sampleNumber;
      functions[f]!.totalMs += time;
    }

    appendFrames(nodes, active, stack, elapsed, time);
    elapsed += time;

    if (nodes.length > 500_000) throw invalidProfile();

    return time;
  };

  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!;
    const idle = idleOf(timeDeltas[i]!);

    if (idle > 0) {
      idleFunction ??= functions.push(idleFrame()) - 1;
      stack.length = 0;
      stack.push(idleFunction);
      add(idle);
    }

    let micros = timeDeltas[i]! - idle;

    while (i + 1 < samples.length && samples[i + 1] === sample && idleOf(timeDeltas[i + 1]!) === 0)
      micros += timeDeltas[++i]!;

    fillStack(sample, parents, functionOf, stack);
    const time = add(micros);

    if (stack.length > 0) {
      const previous = stackWeights[sample]!;

      if (previous === -1) sampledNodes.push(sample);
      stackWeights[sample] = Math.max(0, previous) + time;
    }
  }

  nameAnonymousFunctions(sampledNodes, stackWeights, parents, index);
  const hottest = heaviestStack(sampledNodes, stackWeights, ids);

  stack.length = 0;

  if (hottest !== undefined) fillStack(hottest, parents, functionOf, stack);

  return finalizeProfile(durationMs, startTime, functions, nodes, stack);
};

const finalizeProfile = (
  durationMs: number,
  clockStartMicros: number,
  functions: ReadonlyArray<MutableFunction>,
  nodes: MutableNode[],
  hotStack: number[]
) => {
  const order = functions
    .map((_, i) => i)
    .sort(
      (a, b) =>
        functions[b]!.totalMs - functions[a]!.totalMs ||
        functions[b]!.selfMs - functions[a]!.selfMs ||
        a - b
    );

  const remap = new Uint32Array(order.length);

  for (let index = 0; index < order.length; index++) remap[order[index]!] = index;
  const hotFunctions = order.map((i) => functions[i]!);
  const hotPath = hotStack.map((i) => remap[i]!);

  for (const node of nodes) node.functionIndex = remap[node.functionIndex]!;

  return {
    durationMs,
    clockStartMicros,
    hotFunctions,
    hotPath,
    nodes,
  };
};

const heaviestStack = (sampledNodes: number[], weights: Float64Array, ids: Float64Array) => {
  let best: number | undefined;
  let bestWeight = -1;

  for (const node of sampledNodes) {
    const weight = weights[node]!;

    if (
      weight < bestWeight ||
      (weight === bestWeight && best !== undefined && ids[node]! > ids[best]!)
    )
      continue;
    best = node;
    bestWeight = weight;
  }

  return best;
};

/** A gap this many typical sampling intervals long, and at least IDLE_MIN_MICROS, was idle. */
const IDLE_FACTOR = 10;

const IDLE_MIN_MICROS = 10_000;

/** The median sampling interval, from at most 10k evenly spaced positive deltas. */
const typicalInterval = (deltas: ReadonlyArray<number>) => {
  const step = Math.max(1, Math.floor(deltas.length / 10_000));
  const picked: number[] = [];

  for (let i = 0; i < deltas.length; i += step) if (deltas[i]! > 0) picked.push(deltas[i]!);
  picked.sort((a, b) => a - b);

  return picked[picked.length >> 1] ?? 0;
};

/**
 * Bun samples only while JavaScript runs, so a sample after an idle wait carries the whole wait
 * (ADR 0143). The part of a long gap beyond one interval is idle, not the next frame's time.
 */
const idleGaps = (deltas: ReadonlyArray<number>) => {
  const interval = typicalInterval(deltas);
  const threshold = Math.max(interval * IDLE_FACTOR, IDLE_MIN_MICROS);

  return (delta: number) => (interval > 0 && delta > threshold ? delta - interval : 0);
};

/** Where idle gaps go: a root frame named as V8 names its own idle samples. */
const idleFrame = (): MutableFunction => ({
  name: "(idle)",
  file: null,
  line: null,
  selfMs: 0,
  totalMs: 0,
});

type SampleTimes = Pick<typeof CpuProfile.Type, "startTime" | "endTime" | "samples" | "timeDeltas">;

const chronologicalSamples = (cpu: SampleTimes) => {
  if (!cpu.timeDeltas.some((delta) => delta < 0)) return cpu;
  let time = 0;
  const order = new Uint32Array(cpu.timeDeltas.length);

  for (let index = 0; index < order.length; index++) {
    time += cpu.timeDeltas[index]!;

    if (!Number.isFinite(time) || time < 0 || time > cpu.endTime - cpu.startTime + 1000)
      throw invalidProfile();

    cpu.timeDeltas[index] = time;
    order[index] = index;
  }

  order.sort((a, b) => cpu.timeDeltas[a]! - cpu.timeDeltas[b]!);
  reorderSamples(cpu, order);
  time = 0;

  for (let index = 0; index < order.length; index++) {
    const next = cpu.timeDeltas[index]!;
    cpu.timeDeltas[index] = next - time;
    time = next;
  }

  return cpu;
};

const reorderSamples = (cpu: SampleTimes, order: Uint32Array) => {
  // The worker owns this JSON-parsed buffer; move paired timestamps and IDs in place.
  for (let index = 0; index < order.length; index++) {
    if (order[index] === index) continue;
    const sample = cpu.samples[index]!;
    const time = cpu.timeDeltas[index]!;
    let destination = index;

    while (order[destination] !== index) {
      const source = order[destination]!;
      cpu.samples[destination] = cpu.samples[source]!;
      cpu.timeDeltas[destination] = cpu.timeDeltas[source]!;
      order[destination] = destination;
      destination = source;
    }

    cpu.samples[destination] = sample;
    cpu.timeDeltas[destination] = time;
    order[destination] = destination;
  }
};

type MutableNode = { -readonly [K in keyof ProfileNode]: ProfileNode[K] };

const appendFrames = (
  nodes: MutableNode[],
  active: number[],
  stack: number[],
  startMs: number,
  durationMs: number
) => {
  let shared = true;

  for (let depth = 0; depth < stack.length; depth++) {
    const old = active[depth];
    shared = shared && old !== undefined && nodes[old]!.functionIndex === stack[depth];

    if (shared) {
      nodes[old!]!.durationMs += durationMs;
    } else {
      active[depth] = nodes.length;
      nodes.push({
        parent: active[depth - 1] ?? null,
        functionIndex: stack[depth]!,
        startMs,
        durationMs,
      });
    }
  }

  active.length = stack.length;
};

type MutableFunction = { -readonly [K in keyof ProfileFunction]: ProfileFunction[K] };

const NO_PARENT = -1;

const profileParents = (cpuNodes: ReadonlyArray<CpuNodeData>) => {
  const byId = new Map<number, number>();
  const ids = new Float64Array(cpuNodes.length);
  const parents = new Int32Array(cpuNodes.length).fill(NO_PARENT);

  for (let i = 0; i < cpuNodes.length; i++) {
    const { id } = cpuNodes[i]!;
    byId.set(id, i);
    ids[i] = id;
  }

  if (byId.size !== cpuNodes.length) throw invalidProfile();

  for (let i = 0; i < cpuNodes.length; i++) {
    for (const child of cpuNodes[i]!.children ?? []) {
      const childIndex = byId.get(child);

      if (childIndex === undefined || parents[childIndex] !== NO_PARENT) throw invalidProfile();
      parents[childIndex] = i;
    }
  }

  return { byId, ids, parents };
};

const DROPPED_FRAME = -1;

const AMBIGUOUS_LOCATION = -1;

const SYNTHETIC_FRAMES = new Set([
  "(root)",
  "(idle)",
  "(program)",
  "(garbage collector)",
  "(module)",
  "(anonymous)",
]);

const isAnonymousName = (name: string) => name === "" || name === "(anonymous)";

const isNamedCaller = (fn: MutableFunction) =>
  !SYNTHETIC_FRAMES.has(fn.name) && !(fn.name === "anonymous" && fn.file === null);

type CpuFrame = (typeof CpuNode.Type)["callFrame"];

type CpuNodeData = typeof CpuNode.Type;

const registerFunction = (
  functions: MutableFunction[],
  indices: Map<string, number>,
  name: string,
  file: string | null,
  line: number | null
) => {
  const key = JSON.stringify([name, file, line]);
  let index = indices.get(key);

  if (index === undefined) {
    index = functions.length;
    indices.set(key, index);
    functions.push({ name, file, line, selfMs: 0, totalMs: 0 });
  }

  return index;
};

const sourceLine = (frame: CpuFrame) => JSON.stringify([frame.url, frame.lineNumber]);

const sourcePosition = (frame: CpuFrame) =>
  JSON.stringify([frame.url, frame.lineNumber, frame.columnNumber]);

const recordUniqueIndex = <Key>(indices: Map<Key, number>, key: Key, index: number) => {
  const existing = indices.get(key);

  if (existing === undefined) indices.set(key, index);
  else if (existing !== index) indices.set(key, AMBIGUOUS_LOCATION);
};

const uniqueIndex = <Key>(indices: ReadonlyMap<Key, number>, key: Key) => {
  const index = indices.get(key);

  return index === AMBIGUOUS_LOCATION ? undefined : index;
};

const indexNamedFrames = (cpuNodes: ReadonlyArray<CpuNodeData>, checkout: string) => {
  const functions: MutableFunction[] = [];
  const indices = new Map<string, number>();
  const functionOf = new Int32Array(cpuNodes.length);
  const files = new Map<string, string | null>();
  const namedAtLine = new Map<string, number>();
  const wrappersByChild = new Map<number, CpuFrame>();
  const anonymousNodes: number[] = [];

  for (let i = 0; i < cpuNodes.length; i++) {
    const node = cpuNodes[i]!;
    const frame = node.callFrame;

    if (!files.has(frame.url)) files.set(frame.url, location(frame.url, checkout));
    const file = files.get(frame.url)!;
    const line = file === null || frame.lineNumber < 0 ? null : frame.lineNumber + 1;
    const name = redactText(frame.functionName);

    if (name === "(root)" && file === null) {
      functionOf[i] = DROPPED_FRAME;
      continue;
    }

    if (isAnonymousName(name)) {
      anonymousNodes.push(i);
      continue;
    }

    const index = registerFunction(functions, indices, name, file, line);
    functionOf[i] = index;

    if (line === null || SYNTHETIC_FRAMES.has(name)) continue;
    recordUniqueIndex(namedAtLine, sourceLine(frame), index);

    if (node.children?.length === 1 && (frame.columnNumber ?? -1) >= 0)
      wrappersByChild.set(node.children[0]!, frame);
  }

  return { functions, indices, functionOf, files, namedAtLine, wrappersByChild, anonymousNodes };
};

type NamedFrames = ReturnType<typeof indexNamedFrames>;

const isProfileRoot = (node: number, parents: Int32Array, functionOf: Int32Array) => {
  const parent = parents[node]!;

  return parent === NO_PARENT || functionOf[parent] === DROPPED_FRAME;
};

const isWrappedBody = (frame: CpuFrame, wrapper: CpuFrame) =>
  frame.url === wrapper.url &&
  frame.lineNumber === wrapper.lineNumber &&
  (frame.columnNumber ?? -1) > (wrapper.columnNumber ?? -1);

const WRAPPED_BODY = 1;

const ROOT_BODY = 2;

const RESUMED_BODY = WRAPPED_BODY | ROOT_BODY;

const resumeEvidence = (
  frames: NamedFrames,
  parents: Int32Array,
  cpuNodes: ReadonlyArray<CpuNodeData>
) => {
  const evidence = new Map<string, number>();

  if (frames.wrappersByChild.size === 0) return evidence;

  // A root on the same line is not enough; corroborate it with the wrapper's synchronous body.
  for (const node of frames.anonymousNodes) {
    const { id, callFrame } = cpuNodes[node]!;

    if ((callFrame.columnNumber ?? -1) < 0) continue;

    if (uniqueIndex(frames.namedAtLine, sourceLine(callFrame)) === undefined) continue;
    const wrapper = frames.wrappersByChild.get(id);
    const root = isProfileRoot(node, parents, frames.functionOf);
    const wrapped = wrapper !== undefined && isWrappedBody(callFrame, wrapper);

    if (!root && !wrapped) continue;
    const key = sourcePosition(callFrame);
    evidence.set(key, (evidence.get(key) ?? 0) | (root ? ROOT_BODY : WRAPPED_BODY));
  }

  return evidence;
};

const profileFunctions = (
  cpuNodes: ReadonlyArray<CpuNodeData>,
  parents: Int32Array,
  checkout: string
) => {
  const frames = indexNamedFrames(cpuNodes, checkout);
  const { functions, indices, functionOf, files, namedAtLine, anonymousNodes } = frames;
  const evidence = resumeEvidence(frames, parents, cpuNodes);
  const anonymous = new Uint8Array(cpuNodes.length);
  const lineHints = new Map<number, number>();
  let hasAnonymous = false;

  for (const node of anonymousNodes) {
    const { callFrame } = cpuNodes[node]!;
    const file = files.get(callFrame.url)!;
    const line = file === null || callFrame.lineNumber < 0 ? null : callFrame.lineNumber + 1;
    const named = line === null ? undefined : uniqueIndex(namedAtLine, sourceLine(callFrame));

    if (named !== undefined && evidence.get(sourcePosition(callFrame)) === RESUMED_BODY) {
      functionOf[node] = named;
      continue;
    }

    const index = registerFunction(functions, indices, "(anonymous)", file, line);
    hasAnonymous = true;
    anonymous[index] = 1;
    functionOf[node] = index;

    if (named !== undefined && isProfileRoot(node, parents, functionOf))
      recordUniqueIndex(lineHints, index, named);
  }

  return { functions, functionOf, anonymous, lineHints, hasAnonymous };
};

type FunctionIndex = ReturnType<typeof profileFunctions>;

const NO_CALLER = -1;

const callerPaths = (parents: Int32Array, index: FunctionIndex) => {
  const { functionOf, functions, anonymous } = index;
  const firstChild = new Int32Array(parents.length).fill(NO_PARENT);
  const nextSibling = new Int32Array(parents.length);
  const nearest = new Int32Array(parents.length);
  const callerOf = new Int32Array(parents.length);
  const active = new Uint8Array(functions.length);

  for (let node = 0; node < parents.length; node++) {
    const parent = parents[node]!;

    if (parent === NO_PARENT) continue;
    nextSibling[node] = firstChild[parent]!;
    firstChild[parent] = node;
  }

  const visit = (node: number, fileNamed: number, anyNamed: number, previous: number) => {
    const fn = functionOf[node]!;
    const caller = fileNamed === NO_CALLER ? anyNamed : fileNamed;
    const contributes = caller !== NO_CALLER && anonymous[fn] === 1 && active[fn] === 0;

    if (contributes) {
      active[fn] = 1;
      callerOf[node] = caller;
      previous = node;
    } else if (fn !== DROPPED_FRAME && isNamedCaller(functions[fn]!)) {
      anyNamed = fn;

      if (functions[fn]!.file !== null) fileNamed = fn;
    }

    nearest[node] = previous;

    for (let child = firstChild[node]!; child !== NO_PARENT; child = nextSibling[child]!)
      visit(child, fileNamed, anyNamed, previous);

    if (contributes) active[fn] = 0;
  };

  // Depths and cycles were checked before this traversal.
  for (let node = 0; node < parents.length; node++)
    if (parents[node] === NO_PARENT) visit(node, NO_CALLER, NO_CALLER, NO_PARENT);

  return { nearest, callerOf };
};

const callerAccumulator = (size: number) => {
  const names = Array.from({ length: size }, (): string | undefined => undefined);
  const totals = new Float64Array(size);
  const alternatives = new Map<number, Map<string, number>>();

  const add = (fn: number, caller: string, weight: number) => {
    const first = names[fn];

    if (first === undefined || first === caller) {
      names[fn] = caller;
      totals[fn] = totals[fn]! + weight;

      return;
    }

    let others = alternatives.get(fn);

    if (others === undefined) {
      others = new Map();
      alternatives.set(fn, others);
    }

    others.set(caller, (others.get(caller) ?? 0) + weight);
  };

  const best = (fn: number, minimum: number) => {
    const first = names[fn];

    if (first === undefined) return null;
    const total = totals[fn]!;
    const others = alternatives.get(fn);

    if (others === undefined) return total >= minimum ? first : null;
    others.set(first, total);

    return bestCallerName(others, minimum);
  };

  return { names, add, best };
};

const bestCallerName = (weights: ReadonlyMap<string, number>, minimum: number) => {
  let bestName: string | null = null;
  let bestWeight = minimum;

  for (const [name, weight] of weights) {
    const beats =
      weight > bestWeight || (weight === bestWeight && (bestName === null || name < bestName));

    if (beats) {
      bestWeight = weight;
      bestName = name;
    }
  }

  return bestName;
};

const collectCallerWeights = (
  sampledNodes: number[],
  stackWeights: Float64Array,
  parents: Int32Array,
  index: FunctionIndex
) => {
  const { functions, functionOf } = index;
  const { nearest, callerOf } = callerPaths(parents, index);
  const weights = callerAccumulator(functions.length);

  // First-sampled node order preserves the order of floating-point sums for each caller.
  for (const leaf of sampledNodes) {
    const weight = stackWeights[leaf]!;

    if (weight <= 0) continue;

    for (let node = nearest[leaf]!; node !== NO_PARENT;) {
      weights.add(functionOf[node]!, functions[callerOf[node]!]!.name, weight);
      const parent = parents[node]!;

      node = parent === NO_PARENT ? NO_PARENT : nearest[parent]!;
    }
  }

  return weights;
};

const nameAnonymousFunctions = (
  sampledNodes: number[],
  stackWeights: Float64Array,
  parents: Int32Array,
  index: FunctionIndex
) => {
  const { functions, hasAnonymous, lineHints } = index;

  if (!hasAnonymous) return;
  const weights = collectCallerWeights(sampledNodes, stackWeights, parents, index);

  for (let fnIndex = 0; fnIndex < functions.length; fnIndex++) {
    const fn = functions[fnIndex]!;
    const caller = weights.best(fnIndex, fn.file === null ? fn.totalMs / 2 : 0);

    if (caller !== null) fn.name = `(anonymous in ${caller})`;
  }

  for (const fnIndex of lineHints.keys()) {
    const named = uniqueIndex(lineHints, fnIndex);
    const fn = functions[fnIndex]!;

    if (named !== undefined && fn.totalMs > 0 && weights.names[fnIndex] === undefined)
      fn.name = `(anonymous in ${functions[named]!.name})`;
  }
};

const MAX_DEPTH = 256;

const WALKING = MAX_DEPTH + 1;

const validateDepths = (parents: Int32Array) => {
  const depths = new Uint16Array(parents.length);
  const path: number[] = [];

  for (let node = 0; node < parents.length; node++) {
    let current = node;

    while (current !== NO_PARENT && depths[current] === 0) {
      if (path.length >= MAX_DEPTH) throw invalidProfile();
      path.push(current);
      depths[current] = WALKING;
      current = parents[current]!;
    }

    let depth = current === NO_PARENT ? 0 : depths[current]!;

    if (depth + path.length > MAX_DEPTH) throw invalidProfile();

    while (path.length > 0) depths[path.pop()!] = ++depth;
  }
};

const fillStack = (node: number, parents: Int32Array, functionOf: Int32Array, stack: number[]) => {
  stack.length = 0;

  for (let current = node; current !== NO_PARENT; current = parents[current]!) {
    const fn = functionOf[current]!;

    if (fn !== DROPPED_FRAME) stack.push(fn);
  }

  stack.reverse();
};
