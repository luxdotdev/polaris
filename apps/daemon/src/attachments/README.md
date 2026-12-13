# attachments/

`AttachmentStore` (from `services.ts`), `AttachmentMaintenance` (the Settings operations), and the `attachments.stage` handler (ENG-176, ENG-180).

## Design

- The layout under `paths().staging`: `<session>/<attachment id>/<safe name>`, with a `.meta.json` beside it. Attachments staged before their Agent Session exists go under `_pending/<workspace>/<attachment id>/`. A Session id never maps to a folder starting with `_` (its leading `_` is escaped), so no Session owns `_pending`. Files are written `0600`, in `0700` directories.
- `safeFileName` keeps only the base name, replaces control and reserved characters, strips leading dots, and caps the name at 120 UTF-16 units by whole code point, keeping an extension of up to 16; applying it twice changes nothing. The original name is returned as `Attachment.name`.
- Session and Workspace folders are named one-to-one from their ids: `[A-Za-z0-9._-]` stay, anything else (and a leading dot) becomes `%XX` per UTF-8 byte (ENG-1467). The earlier naming mapped every other character to `_`, so `a:b` and `a_b` shared a folder; archiving reads that legacy folder too, removing only attachments whose `.meta.json` names the session.
- **Concurrency** (ENG-1466): cleanup (archive, clear, sweep) leaves alone an attachment whose `stage` has not finished, so it counts as staged after the cleanup. Creating an attachment folder and pruning empty owner folders run under one lock, and pruning uses `rmdir`, so a stage never loses its folder to a concurrent removal; two removals of one folder share one `rm`.
- `get(ids)` leaves out attachments that were already cleaned up.
- **Image size**: staging an `image/*` file reads its header (`imageSize.ts`: PNG, GIF, JPEG, WebP; the first 256 KiB) and records `width`/`height` in `.meta.json` and on the `Attachment` (null for other files, or ones staged before this), so Clients reserve a thumbnail's box before its bytes arrive.
<!-- Attachment cleanup settings from AttachmentStore.ts and ../settings/registry.ts -->

- **Cleanup policy** (`AttachmentSettings`, persisted through Host Settings in `~/.polaris/host-settings.json`; the old `attachment-settings.json` is migrated once): a default policy, overridable per Workspace.
  - `on-archive` (the default): `onSessionArchived(sessionId)` deletes that session's attachments. `_pending` attachments are never archived, so the sweeper deletes them after `PENDING_MAX_AGE_DAYS` (7).
  - `after-days` with N: the sweeper deletes attachments staged more than N days ago.
  - `never`: attachments are kept until "clear now".
- **A removed Workspace** (`onWorkspaceRemoved`, called by the Engine after `RemoveWorkspace`): everything staged for it is deleted, whatever its policy, and its override leaves the settings (docs/adr/0086).
- The sweeper runs hourly while the layer is alive. `AttachmentMaintenance.sweep` runs it on demand.
- **Settings operations** (additive; not in `services.ts`): `settings`, `setSettings`, `usage` (bytes and files staged on this Host), `usageByWorkspace`, and `clearNow({ workspaceId? })`, which returns what it removed. The policy schema is the protocol's `AttachmentCleanup`.
- **Settings RPCs** (capability `attachments.settings`): `attachments.settings` (the settings plus usage, in total and per Workspace), `attachments.setSettings`, and `attachments.clear({ workspaceId })` (null clears everything), all in `AttachmentRpcs.ts`. Settings → Attachments in the Desktop App uses them.
- **Streaming**: `stage` takes the bytes whole or as a stream. `AttachmentRpcsLive` passes `BlobChannel.takeStream(blobId)`, so an upload is written to `<attachment id>/.partial` chunk by chunk as it arrives and renamed into place when complete: the Daemon holds a few 256 KiB chunks, whatever the size. A failed or oversized upload removes its directory. `maxBytes` (default `MAX_ATTACHMENT_BYTES`, 512 MiB, the Wire's own per-blob limit) is checked as the chunks arrive.
- **Reading back** (capability `attachments.read`, open to Linked Devices): `attachments.read({ attachmentId })` answers the `Attachment` and its bytes as a blob, so a phone shows the images a message carried. It reads only the path the store recorded for that id, never one a Client names, and only images (other files are refused with `EPERM`); one over `ATTACHMENT_READ_MAX_BYTES` (10 MiB) or already cleaned up is refused with `EFBIG` or `ENOENT`.
- **Handlers**: `AttachmentRpcsLive` needs `AttachmentStore` and `AttachmentMaintenance` (`AttachmentStoreLive()` provides both) and `BlobChannel`.

## Known gaps / TODOs

- Nothing moves `_pending` attachments into the session directory once the session exists. The engine can re-stage them or leave them in place, since `hostPath` stays valid.
- Settings live in a JSON file. The Settings workstream may want them in the event store instead.
- There is a per-attachment size limit but no quota.
