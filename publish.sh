#!/usr/bin/env bash
# Publish every module under $MODULES_PATH whose name@version is not yet in the registry.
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

  # ponytail: any lookup failure (not just 404) means "try to publish"; publish then fails loudly if it was a network error.
  if [[ -n "$version" ]] && nextflow module view "$name" -version "$version" >/dev/null 2>&1; then
    echo "$name@$version already published, skipping"
    continue
  fi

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
