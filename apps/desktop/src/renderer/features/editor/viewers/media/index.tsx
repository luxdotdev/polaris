import { useCallback, useEffect, useRef, useState } from "react";
import { polaris } from "../../../bridge.ts";
import type { ViewerProps } from "../index.ts";

export default function Viewer({ file }: ViewerProps) {
  const [source, setSource] = useState(file);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const player = useRef<HTMLMediaElement | null>(null);
  const audio = file.mimeType.startsWith("audio/");
  const type = audio ? "audio" : "video";

  if (source !== file) {
    setSource(file);
    setUrl(null);
    setError(null);
  }

  useEffect(() => {
    let stopped = false;
    let lease: string | null = null;
    void polaris()
      .request("media.open", { hostKey: file.hostKey, path: file.path })
      .then((result) => {
        if (!result.ok) {
          if (!stopped) setError(result.error.message);

          return;
        }

        lease = result.value.url;

        if (stopped) void polaris().request("media.revoke", { url: lease });
        else setUrl(lease);
      })
      .catch(() => {
        if (!stopped) setError("Media unavailable");
      });

    return () => {
      stopped = true;
      const element = player.current;
      element?.pause();
      element?.removeAttribute("src");
      element?.load();

      if (lease !== null) void polaris().request("media.revoke", { url: lease });
    };
  }, [file]);

  const attach = useCallback((element: HTMLMediaElement | null) => {
    if (element === null && player.current !== null) {
      player.current.pause();
      player.current.removeAttribute("src");
      player.current.load();
    }

    player.current = element;
  }, []);

  const props = {
    src: url ?? undefined,
    controls: true,
    preload: "metadata",
    onError: () => setError(`Polaris can't play this ${type}`),
    className: "max-h-full w-full min-w-0",
    "aria-label": file.path.split("/").pop(),
    ref: attach,
  };

  return (
    <section className="gap-panel p-panel text-text-default flex h-full min-h-0 flex-col items-center justify-center">
      {error !== null ? (
        <p role="status" className="text-caption text-text-subtle">
          {error}
        </p>
      ) : url === null ? (
        <p role="status" className="text-caption text-text-subtle">
          Opening {type}…
        </p>
      ) : audio ? (
        // oxlint-disable-next-line jsx-a11y/media-has-caption -- Local files have no supplied sidecar captions; native controls expose embedded tracks.
        <audio {...props} />
      ) : (
        // oxlint-disable-next-line jsx-a11y/media-has-caption -- Local files have no supplied sidecar captions; native controls expose embedded tracks.
        <video {...props} />
      )}
      <p className="text-caption text-text-subtle">
        {file.mimeType} · {file.size.toLocaleString()} bytes
      </p>
    </section>
  );
}
