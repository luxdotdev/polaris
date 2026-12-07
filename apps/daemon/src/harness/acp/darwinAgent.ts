import { watchForks } from "./darwinForks.ts";
import { ownedProcesses } from "./darwinOwnership.ts";
import { DedicatedProcessTree, stopPosixTree, type Child } from "./dedicatedProcess.ts";

const FORK_CHECK_MS = 250;

export const trackDarwinAgent = (child: Child, owner: string) => {
  const tree = new DedicatedProcessTree(child.pid);
  const observer = watchForks();
  observer?.watch(child.pid);
  let retiring = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const capture = () => {
    if (retiring) return;
    observer?.changed();
    tree.capture(observer?.watch);
  };

  const endTurn = () => {
    clearInterval(timer);
    timer = undefined;
  };

  const watchTurn = () => {
    if (retiring) return endTurn;
    capture();
    timer ??= setInterval(() => {
      if (observer?.changed() !== false) tree.capture(observer?.watch);
    }, FORK_CHECK_MS).unref();

    return endTurn;
  };

  const scan = () => {
    try {
      tree.remember(ownedProcesses(owner));
    } catch {
      // If the OS denies the marker scan, still retire the group and tracked identities.
    }
  };

  const retire = () => {
    retiring = true;
    endTurn();
    observer?.close();

    return stopPosixTree(child, tree, scan);
  };

  return { tree, retire, capture, watchTurn };
};
