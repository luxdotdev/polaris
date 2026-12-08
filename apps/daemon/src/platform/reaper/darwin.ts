import { watchForks } from "./darwinForks.ts";
import { ownedProcesses } from "./darwinOwnership.ts";
import { OwnedProcessTree, stopPosixTree, type Child } from "./tree.ts";

const FORK_CHECK_MS = 250;

const darwin = {
  tree: (pid: number) => new OwnedProcessTree(pid),
  watchForks,
  ownedProcesses,
};

export const trackDarwinProcess = (
  child: Child,
  owner: string,
  confirmToolForks = false,
  platform = darwin
) => {
  const tree = platform.tree(child.pid);
  const observer = platform.watchForks();
  let complete = observer?.watch(child.pid) === true;
  let pendingRootForks = 0;
  let retiring = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const watch = (pid: number) => {
    if (observer?.watch(pid) !== true) complete = false;
  };

  const update = (force = false) => {
    const events = observer?.poll();

    if (events === undefined && observer !== undefined && !force) {
      tree.refreshGroups();

      return;
    }

    const forks = events?.forks;
    tree.capture((pid, parent) => {
      forks?.delete(parent);
      watch(pid);
    });

    if (forks?.delete(child.pid)) pendingRootForks++;

    if (events?.complete === false || (forks !== undefined && forks.size > 0)) complete = false;
  };

  const capture = () => {
    if (!retiring) update(true);
  };

  const endTracking = () => {
    clearInterval(timer);
    timer = undefined;
  };

  const watchActivity = () => {
    if (retiring) return endTracking;
    capture();
    timer ??= setInterval(update, FORK_CHECK_MS).unref();

    return endTracking;
  };

  const scan = () => {
    update(true);

    try {
      const recovered = tree.remember(platform.ownedProcesses(owner), watch);

      if (pendingRootForks === 1 && recovered === 1) pendingRootForks = 0;
      tree.refreshGroups();
    } catch {
      complete = false;
    }
  };

  const stop = async () => {
    retiring = true;
    endTracking();

    try {
      const stopped = await stopPosixTree(child, tree, scan);

      return stopped && (!confirmToolForks || (complete && pendingRootForks === 0));
    } finally {
      observer?.close();
    }
  };

  let retirement: ReturnType<typeof stop> | undefined;

  return { tree, retire: () => (retirement ??= stop()), capture, watchActivity };
};
