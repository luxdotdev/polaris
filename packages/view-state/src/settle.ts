/**
 * A task a machine waits on always answers. A rejection, or a throw before the task returned its
 * promise, comes back as `defect(cause)`, so the machine hears a reply and never stays in flight.
 */
export const settle = async <A>(
  task: () => A | PromiseLike<A>,
  defect: (cause: unknown) => A
): Promise<A> => {
  try {
    return await task();
  } catch (cause) {
    return defect(cause);
  }
};
