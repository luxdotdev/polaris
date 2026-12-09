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

const CpuProfile = Schema.Struct({
  startTime: Nonnegative,
  endTime: Nonnegative,
  nodes: Schema.Array(CpuNode).check(Schema.isMaxLength(200_000)),
  samples: Schema.mutable(Schema.Array(Schema.Int).check(Schema.isMaxLength(2_000_000))),
  timeDeltas: Schema.mutable(Schema.Array(Schema.Finite).check(Schema.isMaxLength(2_000_000))),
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

/** All JSON validation, graph traversal and sample aggregation run in the profile worker. */
export const parseProfile = (
  raw: string,
  checkout: string
): Omit<ProfileDetail, "profile"> & { durationMs: number; clockStartMicros: number } => {
  const cpu: unknown = JSON.parse(raw);
  Schema.asserts(CpuProfile, cpu);

  if (cpu.endTime < cpu.startTime || cpu.samples.length !== cpu.timeDeltas.length)
    throw invalidProfile();
  const parents = profileParents(cpu.nodes);
  validateDepths(cpu.nodes, parents);
  const index = profileFunctions(cpu.nodes, parents, checkout);
  const { functions, functionOf } = index;

  const durationMs = (cpu.endTime - cpu.startTime) / 1000;
  const { samples, timeDeltas } = chronologicalSamples(cpu);
  const idleOf = idleGaps(timeDeltas);
  const nodes: MutableNode[] = [];
  const stackWeights = new Map<number, number>();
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

    if (stack.length > 0) stackWeights.set(sample, (stackWeights.get(sample) ?? 0) + time);
  }

  nameAnonymousFunctions(stackWeights, parents, index);

  return finalizeProfile(
    durationMs,
    cpu.startTime,
    functions,
    nodes,
    stackWeights,
    parents,
    functionOf
  );
};

const finalizeProfile = (
  durationMs: number,
  clockStartMicros: number,
  functions: ReadonlyArray<MutableFunction>,
  nodes: MutableNode[],
  stackWeights: ReadonlyMap<number, number>,
  parents: Map<number, number>,
  functionOf: Map<number, number>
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
  const hottest = heaviestStack(stackWeights);
  const hotStack: number[] = [];

  if (hottest !== undefined) fillStack(hottest, parents, functionOf, hotStack);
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

const heaviestStack = (weights: ReadonlyMap<number, number>) => {
  let best: number | undefined;
  let bestWeight = -1;

  for (const [id, weight] of weights) {
    if (weight < bestWeight || (weight === bestWeight && best !== undefined && id > best)) continue;
    best = id;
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

const chronologicalSamples = (cpu: typeof CpuProfile.Type) => {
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

const reorderSamples = (cpu: typeof CpuProfile.Type, order: Uint32Array) => {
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

const profileParents = (cpuNodes: ReadonlyArray<typeof CpuNode.Type>) => {
  const byId = new Set<number>();

  for (const node of cpuNodes) byId.add(node.id);

  if (byId.size !== cpuNodes.length) throw invalidProfile();
  const parents = new Map<number, number>();

  for (const node of cpuNodes) {
    for (const child of node.children ?? []) {
      if (!byId.has(child) || parents.has(child)) throw invalidProfile();
      parents.set(child, node.id);
    }
  }

  return parents;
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
  const functionOf = new Map<number, number>();
  const files = new Map<string, string | null>();
  const namedAtLine = new Map<string, number>();
  const wrappersByChild = new Map<number, CpuFrame>();
  const anonymousNodes: CpuNodeData[] = [];

  for (const node of cpuNodes) {
    const frame = node.callFrame;

    if (!files.has(frame.url)) files.set(frame.url, location(frame.url, checkout));
    const file = files.get(frame.url)!;
    const line = file === null || frame.lineNumber < 0 ? null : frame.lineNumber + 1;
    const name = redactText(frame.functionName);

    if (name === "(root)" && file === null) {
      functionOf.set(node.id, DROPPED_FRAME);
      continue;
    }

    if (isAnonymousName(name)) {
      anonymousNodes.push(node);
      continue;
    }

    const index = registerFunction(functions, indices, name, file, line);
    functionOf.set(node.id, index);

    if (line === null || SYNTHETIC_FRAMES.has(name)) continue;
    recordUniqueIndex(namedAtLine, sourceLine(frame), index);

    if (node.children?.length === 1 && (frame.columnNumber ?? -1) >= 0)
      wrappersByChild.set(node.children[0]!, frame);
  }

  return { functions, indices, functionOf, files, namedAtLine, wrappersByChild, anonymousNodes };
};

type NamedFrames = ReturnType<typeof indexNamedFrames>;

const isProfileRoot = (
  id: number,
  parents: ReadonlyMap<number, number>,
  functionOf: ReadonlyMap<number, number>
) => {
  const parent = parents.get(id);

  return parent === undefined || functionOf.get(parent) === DROPPED_FRAME;
};

const isWrappedBody = (frame: CpuFrame, wrapper: CpuFrame) =>
  frame.url === wrapper.url &&
  frame.lineNumber === wrapper.lineNumber &&
  (frame.columnNumber ?? -1) > (wrapper.columnNumber ?? -1);

const WRAPPED_BODY = 1;

const ROOT_BODY = 2;

const RESUMED_BODY = WRAPPED_BODY | ROOT_BODY;

const resumeEvidence = (frames: NamedFrames, parents: ReadonlyMap<number, number>) => {
  const evidence = new Map<string, number>();

  if (frames.wrappersByChild.size === 0) return evidence;

  // A root on the same line is not enough; corroborate it with the wrapper's synchronous body.
  for (const { id, callFrame } of frames.anonymousNodes) {
    if ((callFrame.columnNumber ?? -1) < 0) continue;

    if (uniqueIndex(frames.namedAtLine, sourceLine(callFrame)) === undefined) continue;
    const wrapper = frames.wrappersByChild.get(id);
    const root = isProfileRoot(id, parents, frames.functionOf);
    const wrapped = wrapper !== undefined && isWrappedBody(callFrame, wrapper);

    if (!root && !wrapped) continue;
    const key = sourcePosition(callFrame);
    evidence.set(key, (evidence.get(key) ?? 0) | (root ? ROOT_BODY : WRAPPED_BODY));
  }

  return evidence;
};

const profileFunctions = (
  cpuNodes: ReadonlyArray<CpuNodeData>,
  parents: ReadonlyMap<number, number>,
  checkout: string
) => {
  const frames = indexNamedFrames(cpuNodes, checkout);
  const { functions, indices, functionOf, files, namedAtLine, anonymousNodes } = frames;
  const evidence = resumeEvidence(frames, parents);
  const anonymousFunctions = new Set<number>();
  const lineHints = new Map<number, number>();

  for (const { id, callFrame } of anonymousNodes) {
    const file = files.get(callFrame.url)!;
    const line = file === null || callFrame.lineNumber < 0 ? null : callFrame.lineNumber + 1;
    const named = line === null ? undefined : uniqueIndex(namedAtLine, sourceLine(callFrame));

    if (named !== undefined && evidence.get(sourcePosition(callFrame)) === RESUMED_BODY) {
      functionOf.set(id, named);
      continue;
    }

    const index = registerFunction(functions, indices, "(anonymous)", file, line);
    anonymousFunctions.add(index);
    functionOf.set(id, index);

    if (named !== undefined && isProfileRoot(id, parents, functionOf))
      recordUniqueIndex(lineHints, index, named);
  }

  return { functions, functionOf, anonymousFunctions, lineHints };
};

const addCallerWeight = (
  callerWeights: Map<number, Map<string, number>>,
  fnIndex: number,
  caller: string,
  weight: number
) => {
  let weights = callerWeights.get(fnIndex);

  if (weights === undefined) {
    weights = new Map();
    callerWeights.set(fnIndex, weights);
  }

  weights.set(caller, (weights.get(caller) ?? 0) + weight);
};

const collectStackInto = (
  id: number,
  parents: Map<number, number>,
  functionOf: Map<number, number>,
  out: number[]
) => {
  out.length = 0;
  let current: number | undefined = id;

  while (current !== undefined) {
    const fn = functionOf.get(current)!;

    if (fn !== DROPPED_FRAME) out.push(fn);
    current = parents.get(current);
  }
};

type CallerTraversal = {
  readonly weights: Map<number, Map<string, number>>;
  readonly path: number[];
  readonly seen: Uint32Array;
  stackNumber: number;
};

const recordStackCallers = (
  leafId: number,
  weight: number,
  parents: Map<number, number>,
  index: ReturnType<typeof profileFunctions>,
  traversal: CallerTraversal
) => {
  const { functionOf, functions, anonymousFunctions } = index;
  const { path, seen, weights } = traversal;
  const stackNumber = ++traversal.stackNumber;
  collectStackInto(leafId, parents, functionOf, path);
  let lastFileNamed: string | null = null;
  let lastAnyNamed: string | null = null;

  for (let i = path.length - 1; i >= 0; i--) {
    const fnIndex = path[i]!;

    if (anonymousFunctions.has(fnIndex)) {
      const caller = lastFileNamed ?? lastAnyNamed;

      if (caller !== null && seen[fnIndex] !== stackNumber) {
        seen[fnIndex] = stackNumber;
        addCallerWeight(weights, fnIndex, caller, weight);
      }

      continue;
    }

    const fn = functions[fnIndex]!;

    if (!isNamedCaller(fn)) continue;
    lastAnyNamed = fn.name;

    if (fn.file !== null) lastFileNamed = fn.name;
  }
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

const nameAnonymousFunctions = (
  stackWeights: ReadonlyMap<number, number>,
  parents: Map<number, number>,
  index: ReturnType<typeof profileFunctions>
) => {
  const { functions, anonymousFunctions, lineHints } = index;

  if (anonymousFunctions.size === 0) return;
  const callerWeights = new Map<number, Map<string, number>>();

  const traversal: CallerTraversal = {
    weights: callerWeights,
    path: [],
    seen: new Uint32Array(functions.length),
    stackNumber: 0,
  };

  for (const [leafId, weight] of stackWeights) {
    if (weight <= 0) continue;
    recordStackCallers(leafId, weight, parents, index, traversal);
  }

  for (const [fnIndex, weights] of callerWeights) {
    const fn = functions[fnIndex]!;
    const caller = bestCallerName(weights, fn.file === null ? fn.totalMs / 2 : 0);

    if (caller !== null) fn.name = `(anonymous in ${caller})`;
  }

  for (const fnIndex of lineHints.keys()) {
    const named = uniqueIndex(lineHints, fnIndex);
    const fn = functions[fnIndex]!;

    if (named !== undefined && fn.totalMs > 0 && !callerWeights.has(fnIndex))
      fn.name = `(anonymous in ${functions[named]!.name})`;
  }
};

const validateDepths = (
  cpuNodes: ReadonlyArray<typeof CpuNode.Type>,
  parents: Map<number, number>
) => {
  const depths = new Map<number, number>();
  const path: number[] = [];

  for (const node of cpuNodes) {
    let id: number | undefined = node.id;

    while (id !== undefined && !depths.has(id)) {
      if (path.length >= 256) throw invalidProfile();
      path.push(id);
      // Zero marks the current ancestry walk, so revisiting it detects a cycle.
      depths.set(id, 0);
      id = parents.get(id);
    }

    const depth = id === undefined ? 0 : depths.get(id)!;

    if (id !== undefined && depth === 0) throw invalidProfile();
    recordDepths(path, depths, depth);
  }
};

const recordDepths = (path: number[], depths: Map<number, number>, ancestorDepth: number) => {
  let depth = ancestorDepth;

  if (depth + path.length > 256) throw invalidProfile();

  while (path.length > 0) depths.set(path.pop()!, ++depth);
};

const fillStack = (
  id: number,
  parents: Map<number, number>,
  functionOf: Map<number, number>,
  stack: number[]
) => {
  if (!functionOf.has(id)) throw invalidProfile();
  collectStackInto(id, parents, functionOf, stack);
  stack.reverse();
};
