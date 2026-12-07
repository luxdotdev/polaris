import { watchForks } from "./darwinForks.ts";
import { ownedProcesses } from "./darwinOwnership.ts";
import { OwnedProcessTree, stopPosixTree, type Child } from "./tree.ts";

const FORK_CHECK_MS = 250;

export const trackDarwinProcess = (child: Child, owner: string) => {
  const tree = new OwnedProcessTree(child.pid);
  const observer = watchForks();
  observer?.watch(child.pid);
  let retiring = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const capture = () => {
    if (retiring) return;
    observer?.changed();
    tree.capture(observer?.watch);
  };

  const endTracking = () => {
    clearInterval(timer);
    timer = undefined;
  };

  const watchActivity = () => {
    if (retiring) return endTracking;
    capture();
    timer ??= setInterval(() => {
      if (observer?.changed() !== false) tree.capture(observer?.watch);
    }, FORK_CHECK_MS).unref();

    return endTracking;
  };

  const scan = () => {
    try {
      tree.remember(ownedProcesses(owner));
    } catch {
      // If the OS denies the marker scan, still retire the group and tracked identities.
    }
  };

  const stop = () => {
    retiring = true;
    endTracking();
    observer?.close();

    return stopPosixTree(child, tree, scan);
  };

  let retirement: ReturnType<typeof stop> | undefined;

  return { tree, retire: () => (retirement ??= stop()), capture, watchActivity };
};
