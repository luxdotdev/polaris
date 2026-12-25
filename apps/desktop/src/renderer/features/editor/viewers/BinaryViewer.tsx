import { lazy, Suspense, useMemo } from "react";
import { binaryFile } from "../files/binary.ts";
import { FileNotice } from "../ui/FileNotice.tsx";
import { viewerFor, type BinaryFile } from "./index.ts";

const viewers = {
  image: lazy(() => import("./image/index.tsx")),
  pdf: lazy(() => import("./pdf/index.tsx")),
  media: lazy(() => import("./media/index.tsx")),
  hex: lazy(() => import("./hex/index.tsx")),
};

export const BinaryViewer = ({
  hostKey,
  path,
  status,
  onClose,
  closeLabel,
}: {
  readonly hostKey: string;
  readonly path: string;
  readonly status: Pick<BinaryFile, "size" | "mimeType">;
  readonly onClose: () => void;
  readonly closeLabel?: string;
}) => {
  const file = useMemo(() => binaryFile({ hostKey, path, ...status }), [hostKey, path, status]);
  const kind = viewerFor(file);
  const Viewer = viewers[kind === "text" ? "hex" : kind];

  return (
    <Suspense fallback={<FileNotice buffer={null} path={path} onClose={onClose} />}>
      <Viewer
        key={path}
        file={file}
        onClose={onClose}
        {...(closeLabel === undefined ? {} : { closeLabel })}
      />
    </Suspense>
  );
};
