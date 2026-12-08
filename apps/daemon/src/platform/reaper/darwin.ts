export { ownDarwinResponsibility } from "./darwinOwnership.ts";

import { ownedProcesses } from "./darwinOwnership.ts";
import { OwnedProcessTree, stopPosixTree, type Child } from "./tree.ts";

const darwin = {
  tree: (pid: number) => new OwnedProcessTree(pid),
  ownedProcesses,
};

export const trackDarwinProcess = (child: Child, owner: bigint, platform = darwin) => {
  const tree = platform.tree(child.pid);

  const stop = async (): Promise<boolean> => {
    let scanSucceeded = false;

    const scan = () => {
      tree.capture();
      tree.refreshGroups();

      try {
        tree.remember(platform.ownedProcesses(owner));
        scanSucceeded = true;
      } catch {
        scanSucceeded = false;
      }
    };

    const stopped = await stopPosixTree(child, tree, scan);

    return stopped && scanSucceeded;
  };

  let retirement: ReturnType<typeof stop> | undefined;

  return { retire: () => (retirement ??= stop()) };
};
