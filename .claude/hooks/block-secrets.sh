#!/usr/bin/env bash
# PreToolUse hook: block Claude from reading .env files or Solana keypairs.
set -euo pipefail
input="$(cat)"
targets="$(echo "$input" | jq -r '[.tool_input.file_path?, .tool_input.path?, .tool_input.command?, .tool_input.pattern?] | map(select(. != null)) | join(" ")')"

if echo "$targets" | grep -qE '(^|[/ "'\''=])\.env($|[ ."'\''])' && ! echo "$targets" | grep -qE '\.env\.example'; then
  echo "Blocked: .env files hold secrets. Use .env.example instead." >&2
  exit 2
fi
if echo "$targets" | grep -qE '(\.config/inquest|\.config/solana/id\.json|-keypair\.json|/keypairs/)'; then
  echo "Blocked: keypair files must not be read by Claude." >&2
  exit 2
fi
exit 0
