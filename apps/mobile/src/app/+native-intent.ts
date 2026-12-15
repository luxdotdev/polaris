/** Links from outside the app (the widgets'): Expo Router asks this where each one goes. */
import { intentOf } from "../navigation/intent.ts";
import { openRoute } from "../navigation/navigation.ts";

export const redirectSystemPath = ({
  path,
  initial,
}: {
  readonly path: string;
  readonly initial: boolean;
}): string | null => {
  const intent = intentOf(path, initial);

  if (intent.kind === "path") return intent.path;

  if (intent.kind === "stay") return null;
  // Opened here, so whatever was over Sessions closes first; the router has nothing left to do.
  openRoute(intent.route);

  return null;
};
