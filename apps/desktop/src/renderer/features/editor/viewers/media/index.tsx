import type { ViewerProps } from "../index.ts";
import { BinaryNotice } from "../../ui/FileNotice.tsx";

export default function Viewer({ file, onClose }: ViewerProps) {
  return <BinaryNotice path={file.path} size={file.size} onClose={onClose} />;
}
