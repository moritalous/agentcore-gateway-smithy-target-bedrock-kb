#!/bin/bash
f=$(jq -r '.tool_input.file_path' < /dev/stdin)

if echo "$f" | grep -qE '\.ts$' && echo "$f" | grep -q '/cdk/'; then
  npx --prefix "${CLAUDE_PROJECT_DIR}/cdk" biome check --write "$f"
fi
