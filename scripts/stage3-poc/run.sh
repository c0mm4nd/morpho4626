#!/usr/bin/env bash
# Run sequentially against two clean forks. Never send requests to upstream URLs from viem.
set -euo pipefail
cd "$(dirname "$0")"
output=$(mktemp -d "${TMPDIR:-/tmp}/stage3.XXXXXXXX")
echo "Local records in $output"
for pair in 'wallet aave' 'wallet spark' 'wallet fluid' 'wallet flash' 'wallet spark-credit' 'euler euler' 'euler swapper' 'wallet lista'; do
  read -r file route <<< "$pair"
  echo "Running $route"
  node "$file.mjs" "$route" > "$output/$route.jsonl"
  tail -1 "$output/$route.jsonl"
done
node check.mjs "$output"
