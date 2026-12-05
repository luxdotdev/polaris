#!/bin/sh
# Runs the ENG-1184 OAuth spike. It imports the Account Server's sources and test fakes, so it is
# copied beside them for the run and removed afterwards. Needs Docker, or
# ACCOUNTS_TEST_DATABASE_URL pointing at a Postgres admin URL. Flags: --live, --dcr.
set -eu
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH= cd -- "$source_dir/../../.." && pwd)
spike_dir="$repo/apps/accounts/spike/remote-agents-oauth"
[ -d "$repo/apps/accounts/node_modules" ] || { echo "run bun install in $repo first" >&2; exit 1; }
[ ! -e "$repo/apps/accounts/spike" ] || { echo "$repo/apps/accounts/spike exists; remove it first" >&2; exit 1; }
trap 'rm -rf "$repo/apps/accounts/spike"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -p "$spike_dir"
for file in "$source_dir"/*.ts.txt; do
  cp "$file" "$spike_dir/$(basename "$file" .txt)"
done
cp "$source_dir/package.json.txt" "$spike_dir/package.json"
cp "$source_dir/bun.lock.txt" "$spike_dir/bun.lock"
cd "$spike_dir"
bun install --frozen-lockfile --ignore-scripts >/dev/null
bun run.ts "$@"
