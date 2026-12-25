/** ENG-1806: whatever happens to a Worktree's directories, a Sweep stays while either is the one it saw. */
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Sweep, SweepId, WorktreeId } from "@polaris/protocol";
import { worktreeIdentity } from "./checkoutIdentity.ts";
import { sweepInCheckout } from "./scope.ts";
import { HOME } from "./service.testing.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x1806_0001n };

const WORKTREE = WorktreeId.make("feature");

const STEPS = [
  "sweep",
  "touch commondir",
  "rename admin",
  "copy admin",
  "replace admin",
  "lose admin",
  "replace tree",
  "remove and add",
  "bring back a backup",
] as const;

type Step = (typeof STEPS)[number];

/** One Worktree's directories on a file system with `platform`'s habits. */
class Disk {
  private clock = 1_798_139_718_000;
  private inode = 100n;
  private names = 0;
  /** Which directory each really is, whatever its facts say. */
  readonly real = { tree: 0, admin: 0 };
  private tree;
  private admin;
  private linked = true;

  constructor(private readonly platform: NodeJS.Platform) {
    this.tree = this.directory();
    this.admin = { ...this.directory(), name: "feature", commondirMtimeNs: this.now() };
  }

  private now() {
    this.clock += 1000;

    return BigInt(this.clock) * 1_000_000n;
  }

  /** Linux gives a new directory the inode of the one just removed. */
  private directory() {
    if (this.platform !== "linux") this.inode += 1n;

    return { ino: this.inode, birthtimeNs: this.now() };
  }

  private newTree() {
    this.tree = this.directory();
    this.real.tree += 1;
  }

  private newAdmin(name: string) {
    this.admin = { ...this.directory(), name, commondirMtimeNs: this.now() };
    this.real.admin += 1;
    this.linked = true;
  }

  private anotherName() {
    this.names += 1;

    return `feature${this.names}`;
  }

  apply(action: Step) {
    if (action === "touch commondir") this.admin = { ...this.admin, commondirMtimeNs: this.now() };

    if (action === "lose admin") this.linked = false;

    if (action === "copy admin") this.newAdmin(this.anotherName());

    if (action === "replace admin") this.newAdmin(this.admin.name);

    if (action === "replace tree") this.newTree();

    // A renamed directory is another as far as its name can say.
    if (action === "rename admin") {
      this.admin = { ...this.admin, name: this.anotherName() };
      this.real.admin += 1;
      this.linked = true;
    }

    if (action === "remove and add" || action === "bring back a backup") {
      this.newTree();
      this.newAdmin("feature");
    }
  }

  get seen() {
    return { tree: this.real.tree, admin: this.linked ? this.real.admin : null };
  }

  scope() {
    const observed = worktreeIdentity(
      { tree: this.tree, admin: this.linked ? this.admin : undefined },
      this.platform
    )!;

    return {
      worktreeId: WORKTREE,
      checkoutGeneration: 0,
      checkoutIdentity: observed.identity,
      checkoutCreatedAtMs: observed.createdAtMs,
    };
  }

  startedAt() {
    return new Date(Number(this.now() / 1_000_000n)).toISOString();
  }
}

const sweepOf = (disk: Disk, n: number) => {
  const { checkoutIdentity } = disk.scope();

  return new Sweep({
    id: SweepId.make(`S-${n}`),
    workspaceId: HOME,
    worktreeId: WORKTREE,
    checkoutGeneration: 0,
    checkoutIdentity,
    sessionId: null,
    harness: null,
    model: null,
    source: null,
    scope: "sample",
    coverage: null,
    found: [],
    noLongerFound: [],
    fixed: [],
    startedAt: disk.startedAt(),
    endedAt: null,
    pairing: null,
  });
};

propTest(
  "a Sweep is in the book exactly while the tree's or git's directory is the one it saw",
  { maxRuns: 300, ...prOptions },
  property(
    gen.record({
      platform: gen.constantFrom("darwin", "linux", "win32"),
      steps: gen.array(gen.constantFrom(...STEPS), { minLength: 1, maxLength: 14 }),
    }),
    ({ platform, steps }) => {
      const disk = new Disk(platform);
      const swept = [{ sweep: sweepOf(disk, 1), saw: disk.seen }];

      for (const action of steps) {
        disk.apply(action);

        if (action === "sweep")
          swept.push({ sweep: sweepOf(disk, swept.length + 1), saw: disk.seen });
        const now = disk.seen;

        for (const { sweep, saw } of swept)
          expect(sweepInCheckout(sweep, disk.scope())).toBe(
            saw.tree === now.tree || (saw.admin !== null && saw.admin === now.admin)
          );
      }
    }
  )
);
