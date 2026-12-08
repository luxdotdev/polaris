export { ownDarwinResponsibility } from "./darwinOwnership.ts";

import { ownedProcesses } from "./darwinOwnership.ts";
import { OwnedProcessTree, stopPosixTree, type Child } from "./tree.ts";

export const trackDarwinProcess = (child: Child, owner: bigint) => {
  const tree = new OwnedProcessTree(child.pid);

  const stop = async () => {
    let scanSucceeded = false;

    const scan = () => {
      tree.capture();
      tree.refreshGroups();

      try {
        tree.remember(ownedProcesses(owner));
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
