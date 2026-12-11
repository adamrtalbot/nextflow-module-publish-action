#!/usr/bin/env bash
# Publish every module under $MODULES_PATH. Any failure, including an already-published version, fails the run.
set -uo pipefail

# Top-level scalar from meta.yml, quotes stripped.
field() { awk -v k="$1" '$0 ~ "^"k":" { sub("^"k":[ ]*", ""); gsub(/["\047]/, ""); print; exit }' "$2"; }

published=()
failed=0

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
done < <(find "$MODULES_PATH" -name meta.yml -not -path '*/.*' | sort)

echo "published=${published[*]:-}" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "Published: ${published[*]:-none}"
exit $failed
