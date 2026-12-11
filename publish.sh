#!/usr/bin/env bash
# Publish every module under each line of $MODULES_PATH. Any failure, including an already-published version, fails the run.
set -uo pipefail

# Top-level scalar from meta.yml, quotes stripped.
field() { awk -v k="$1" '$0 ~ "^"k":" { sub("^"k":[ ]*", ""); gsub(/["\047]/, ""); print; exit }' "$2"; }

published=()
failed=0

metas=()
while IFS= read -r p; do
  [[ -n "${p// }" ]] || continue
  found=$(find "$p" -name meta.yml -not -path '*/.*' 2>/dev/null)
  if [[ -z "$found" ]]; then
    echo "::error::No module found at $p"
    failed=1
  fi
  while IFS= read -r m; do [[ -n "$m" ]] && metas+=("$m"); done <<< "$found"
done <<< "$MODULES_PATH"

while IFS= read -r meta; do
  dir=$(dirname "$meta")
  [[ -f "$dir/main.nf" ]] || continue
  name=$(field name "$meta")
  version=$(field version "$meta")

  echo "::group::$dir"
  args=("$dir")
  [[ "$DRY_RUN" == "true" ]] && args+=(-dry-run)
  [[ -n "${SCHEMA:-}" ]] && args+=(-schema "$SCHEMA")
  if nextflow module publish "${args[@]}"; then
    published+=("$name@$version")
  else
    echo "::error file=$meta::Failed to publish $dir"
    failed=1
  fi
  echo "::endgroup::"
done < <(printf '%s\n' "${metas[@]}" | sort -u)

echo "published=${published[*]:-}" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "Published: ${published[*]:-none}"
exit $failed
