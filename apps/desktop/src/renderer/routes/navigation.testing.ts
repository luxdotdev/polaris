/** Navigations for tests: each listens to the module-level Review route until it is disposed. */
import { createNavigation as makeNavigation } from "./navigation.ts";

const made: Array<ReturnType<typeof makeNavigation>> = [];

export const createNavigation = (input: Parameters<typeof makeNavigation>[0]) => {
  const nav = makeNavigation(input);

  made.push(nav);

  return nav;
};

/** For `afterEach`, after `cleanup`: an import registers no hook of its own past the first file. */
export const disposeNavigations = () => {
  for (const nav of made.splice(0)) nav.dispose();
};

/** Runs every promise turn already due, however many awaits an ask goes through. */
export const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
