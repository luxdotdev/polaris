/**
 * The share sheet (Paper SS3; DESIGN.md, Shared Sessions "Share"): signed out, why sharing needs
 * a Polaris account; signed in, the invite form, who has access and the share log.
 */
import type { SessionId } from "@polaris/protocol";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@polaris/ui";
import { usePolarisAccounts } from "../../accounts/index.ts";
import { polaris } from "../../bridge.ts";
import { ShareForm } from "./ShareForm.tsx";
import { sheetOf, SheetView } from "./sheetView.ts";

export interface ShareDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly workspaceId: string;
  readonly title: string;
}

const SignedOut = () => (
  <>
    <DialogHeader>
      <DialogTitle>Share this session</DialogTitle>
      <DialogDescription>
        Sign in with a Polaris account to invite teammates to this session.
      </DialogDescription>
    </DialogHeader>
    <div className="flex flex-col gap-3 px-5 pb-5">
      <Button
        variant="primary"
        data-testid="share-sign-in"
        onClick={() => void polaris().request("accounts.signIn.start", {})}
      >
        Sign in with GitHub
      </Button>
      <p className="text-caption text-text-subtle">
        Signs in to Polaris Cloud. Use your own server in Settings → Polaris accounts.
      </p>
    </div>
  </>
);

const Checking = () => (
  <DialogHeader>
    <DialogTitle>Share this session</DialogTitle>
    <DialogDescription>Checking your Polaris accounts…</DialogDescription>
  </DialogHeader>
);

export const ShareDialog = ({ open, onClose, ...target }: ShareDialogProps) => {
  const view = usePolarisAccounts();
  const sheet = sheetOf(view);
  const narrow = !SheetView.$is("Form")(sheet);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        showClose
        className={narrow ? "w-[400px]" : "max-h-[calc(100%-64px)] w-[520px]"}
        data-testid="share-sheet"
      >
        {SheetView.$match(sheet, {
          Loading: () => <Checking />,
          SignedOut: () => <SignedOut />,
          Form: ({ accounts }) => (
            <ShareForm
              {...target}
              accounts={accounts}
              signedOut={(view?.accounts ?? []).filter((a) => a.signedOutAt !== null)}
              workspaces={view?.workspaces ?? {}}
              onClose={onClose}
            />
          ),
        })}
      </DialogContent>
    </Dialog>
  );
};
