// The Desktop App's `?worker` imports, for the renderer sources tooling's fixtures reach (Vite types them there).
declare module "*?worker" {
  const WorkerConstructor: new (options?: { name?: string }) => Worker;
  export default WorkerConstructor;
}
