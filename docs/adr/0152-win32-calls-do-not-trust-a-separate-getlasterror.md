---
status: accepted
fixes: on Windows a Daemon could fail to listen with "ConnectNamedPipe failed (Win32 error 0)" (ENG-1752)
---

# Win32 calls whose error decides something don't trust a separate GetLastError

## Context

`bun:ffi` has no way to read the thread's last error together with a call's result, so our code
called the function and then `GetLastError` as a second FFI call. The runtime can run between
the two. An overlapped `ConnectNamedPipe` reports success as "0, `ERROR_IO_PENDING`", so when CI
read 0 there, listening failed.

Measured on `windows-latest` with Bun 1.4.4, reading right after a `CreateFileW` that always
fails: 11 of 1,617,756 reads gave 0 instead of 2. `RtlGetLastNtStatus` was cleared in the same 11
calls, so the NT status can't stand in for it. We don't know which runtime code clears them.

## Decision

- **Listening uses `NtFsControlFile(FSCTL_PIPE_LISTEN)`**, which is what `ConnectNamedPipe` calls.
  It returns its status, so there is nothing to lose. A repeated `ConnectNamedPipe` would not do:
  the first call's wait is already pending on the `OVERLAPPED`.
- **Other calls whose error decides something go through `callWithLastError`**
  (`apps/daemon/src/transport/windowsPipe/win32.ts`): a failure that reads 0 runs again. That is only right
  for calls that change nothing when they fail: opening or creating a pipe, creating a directory,
  listing one.
- **An error that only ends up in a message is read as before.** A lost one says 0.

## Consequences

- `packages/client/src/windowsPipe/` reads `GetLastError` through koffi, in Node and Electron. The
  loss has not been measured there, and it is unchanged.
