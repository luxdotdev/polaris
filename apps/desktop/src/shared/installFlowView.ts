/** How a build reaches a Host: copied from this app, downloaded there, or downloaded here and sent. */
export type DeliveryView = "Upload" | "HostFetch" | "ClientFetch";

/** The install flow's step (`src/main/machines/installFlow.ts`). */
export type InstallStepView =
  | "idle"
  | "checking"
  | "approval"
  | "dismissed"
  | "installing"
  | "ready"
  | "blocked";

export interface InstallFlowView {
  readonly step: InstallStepView;
  /** Checking or installing: what is happening now, for the progress line. */
  readonly activity: string | null;
  readonly offer: {
    readonly platform: string;
    readonly version: string;
    readonly sha256: string;
    readonly sizeBytes: number | null;
    readonly delivery: DeliveryView;
  } | null;
  readonly outcome: {
    readonly kind: "current" | "newer" | "installed" | "upgraded";
    readonly version: string;
    readonly from: string | null;
    readonly notes: ReadonlyArray<string>;
    readonly adminCommand: string | null;
  } | null;
  readonly problem: {
    readonly kind:
      | "unsupported"
      | "missing-build"
      | "host-setup"
      | "ssh"
      | "failed"
      | "task-conflict";
    readonly message: string;
    readonly command: string | null;
    /** `task-conflict`: the Windows sign-in task, and the Polaris home it runs (null: not Polaris'). */
    readonly conflict?: { readonly task: string; readonly otherHome: string | null };
  } | null;
}
