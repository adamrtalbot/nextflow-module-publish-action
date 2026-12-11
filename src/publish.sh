#!/usr/bin/env bash
# Find Nextflow modules, optionally keep only the ones changed since a base commit,
# validate all of them, then publish. Configured through environment variables set by action.yml.
set -uo pipefail

MODULE_PATHS=${MODULE_PATHS:-modules}
CHANGED_ONLY=${CHANGED_ONLY:-false}
SINCE=${SINCE:-}
IF_EXISTS=${IF_EXISTS:-fail}
DRY_RUN=${DRY_RUN:-true}
LIST_ONLY=${LIST_ONLY:-false}
NAMESPACE=${NAMESPACE:-}
VERSION=${VERSION:-}
LICENSE=${LICENSE:-}
SCHEMA=${SCHEMA:-}
EVENT_NAME=${EVENT_NAME:-}
PR_BASE_SHA=${PR_BASE_SHA:-}
PUSH_BEFORE_SHA=${PUSH_BEFORE_SHA:-}
GITHUB_OUTPUT=${GITHUB_OUTPUT:-/dev/null}
GITHUB_STEP_SUMMARY=${GITHUB_STEP_SUMMARY:-/dev/null}

die() { echo "::error::$*" >&2; exit 1; }

# Top-level scalar from a meta.yml, quotes stripped.
field() { awk -v k="$1" '$0 ~ "^"k":" { sub("^"k":[ ]*", ""); gsub(/["\047]/, ""); print; exit }' "$2"; }

# Every module directory (meta.yml + main.nf) under each line of MODULE_PATHS.
discover() {
  local p found
  while IFS= read -r p; do
    p=${p#./}; p=${p%/}
    [[ -n "${p// }" ]] || continue
    [[ -e "$p" ]] || die "Path not found: $p"
    found=$(find "$p" -name meta.yml -not -path '*/.*' -exec dirname {} \; | while read -r d; do
      [[ -f "$d/main.nf" ]] && echo "$d"
    done)
    [[ -n "$found" ]] || die "No module found under $p"
    echo "$found"
  done <<< "$MODULE_PATHS" | sort -u
}

# Commit to diff against: explicit input, PR base, or the previous push. Empty means "everything".
base_commit() {
  if [[ -n "$SINCE" ]]; then echo "$SINCE"
  elif [[ "$EVENT_NAME" == pull_request* ]]; then echo "$PR_BASE_SHA"
  elif [[ "$EVENT_NAME" == push && -n "$PUSH_BEFORE_SHA" && ! "$PUSH_BEFORE_SHA" =~ ^0+$ ]]; then echo "$PUSH_BEFORE_SHA"
  fi
}

changed_files() {
  local base=$1
  if ! git cat-file -e "$base^{commit}" 2>/dev/null; then
    git fetch --quiet --no-tags --depth=1 origin "$base" || die "Cannot fetch base commit $base"
  fi
  git diff --name-only "$base" HEAD
}

# Keep modules that own at least one changed file. A file belongs to the deepest module
# containing it, so a change in samtools/sort does not also select a parent samtools module.
filter_changed() {
  local modules=$1 files=$2
  awk 'NR==FNR { mods[++n]=$0; next }
       { best=""; for (i=1;i<=n;i++) if (index($0, mods[i]"/")==1 && length(mods[i])>length(best)) best=mods[i]
         if (best!="") hit[best]=1 }
       END { for (i=1;i<=n;i++) if (mods[i] in hit) print mods[i] }' \
    <(echo "$modules") <(echo "$files")
}

# Replace a top-level `key: value` line in a meta.yml, or append it if missing.
set_field() {
  awk -v k="$1" -v v="$2" '$0 ~ "^"k":" { print k": \""v"\""; done=1; next } { print }
    END { if (!done) print k": \""v"\"" }' "$3" > "$3.tmp" && mv "$3.tmp" "$3"
}

# Apply namespace/version/license overrides on a temp copy, never in the repo. Prints the dir to publish.
# Edits only those keys: `nextflow module spec` would also rename the module after its process.
stage() {
  local dir=$1 n=$2
  if [[ -z "$NAMESPACE$VERSION$LICENSE" ]]; then echo "$dir"; return; fi
  local copy="$WORK/$n/$(basename "$dir")" name
  mkdir -p "$WORK/$n" && cp -R "$dir" "$copy" || return 1
  name=$(field name "$copy/meta.yml")
  [[ -n "$NAMESPACE" && -n "$name" ]] && set_field name "$NAMESPACE/${name#*/}" "$copy/meta.yml"
  [[ -n "$VERSION" ]] && set_field version "$VERSION" "$copy/meta.yml"
  [[ -n "$LICENSE" ]] && set_field license "$LICENSE" "$copy/meta.yml"
  echo "$copy"
}

publish() {
  local args=("$1")
  [[ -n "$SCHEMA" ]] && args+=(-schema "$SCHEMA")
  [[ "${2:-}" == dry ]] && args+=(-dry-run)
  nextflow module publish "${args[@]}"
}

# --- select ---------------------------------------------------------------

[[ "$IF_EXISTS" == fail || "$IF_EXISTS" == skip ]] || die "if-exists must be 'fail' or 'skip', got '$IF_EXISTS'"
[[ "$DRY_RUN" == true || "$LIST_ONLY" == true || -n "${NXF_REGISTRY_TOKEN:-}" ]] \
  || die "No registry token. Set 'token', or keep dry-run: true."

modules=$(discover) || exit 1

if [[ "$CHANGED_ONLY" == true ]]; then
  base=$(base_commit)
  if [[ -n "$base" ]]; then
    files=$(changed_files "$base") || exit 1
    modules=$(filter_changed "$modules" "$files")
    echo "Changed since ${base:0:7}: $(echo "$modules" | grep -c . || true) module(s)"
  else
    echo "No base commit for event '$EVENT_NAME', selecting all modules"
  fi
fi

json_list=$(echo "$modules" | jq -Rnc '[inputs | select(length > 0)]')
echo "modules=$json_list" >> "$GITHUB_OUTPUT"

if [[ -z "$modules" ]]; then
  echo "No modules to publish."
  echo "### No modules to publish" >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

if [[ "$LIST_ONLY" == true ]]; then
  echo "$modules"
  exit 0
fi

# --- stage and validate everything before publishing anything --------------

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
declare -a dirs staged names versions results
n=0 invalid=0
while IFS= read -r dir; do
  dirs[n]=$dir
  if ! staged[n]=$(stage "$dir" "$n"); then
    echo "::error file=$dir/meta.yml::Could not apply overrides to $dir"
    results[n]=invalid; invalid=1; n=$((n+1)); continue
  fi
  names[n]=$(field name "${staged[n]}/meta.yml")
  versions[n]=$(field version "${staged[n]}/meta.yml")
  echo "::group::Validate ${names[n]:-$dir}@${versions[n]:-?}"
  if publish "${staged[n]}" dry; then
    results[n]=valid
  else
    echo "::error file=$dir/meta.yml::Validation failed for $dir"
    results[n]=invalid; invalid=1
  fi
  echo "::endgroup::"
  n=$((n+1))
done <<< "$modules"

# --- publish ----------------------------------------------------------------

failed=$invalid
if (( invalid )); then
  echo "::error::Validation failed, nothing was published."
elif [[ "$DRY_RUN" != true ]]; then
  for ((i=0; i<n; i++)); do
    ref="${names[i]}@${versions[i]}"
    if [[ "$IF_EXISTS" == skip ]] && nextflow module view "${names[i]}" -version "${versions[i]}" >/dev/null 2>&1; then
      echo "$ref already published, skipping"
      results[i]=skipped; continue
    fi
    echo "::group::Publish $ref"
    if publish "${staged[i]}"; then
      results[i]=published
    else
      echo "::error file=${dirs[i]}/meta.yml::Failed to publish $ref"
      results[i]=failed; failed=1
    fi
    echo "::endgroup::"
  done
fi

# --- report -----------------------------------------------------------------

report=$(for ((i=0; i<n; i++)); do
  jq -nc --arg path "${dirs[i]}" --arg name "${names[i]:-}" --arg version "${versions[i]:-}" --arg result "${results[i]}" \
    '{path: $path, name: $name, version: $version, result: $result}'
done | jq -sc .)
echo "results=$report" >> "$GITHUB_OUTPUT"
echo "published=$(echo "$report" | jq -c '[.[] | select(.result == "published") | "\(.name)@\(.version)"]')" >> "$GITHUB_OUTPUT"

{
  echo "### Nextflow modules$([[ "$DRY_RUN" == true ]] && echo " (dry run)")"
  echo
  echo "| Module | Version | Path | Result |"
  echo "| --- | --- | --- | --- |"
  echo "$report" | jq -r '.[] | "| \(.name) | \(.version) | `\(.path)` | \(.result) |"'
} >> "$GITHUB_STEP_SUMMARY"
echo "$report" | jq -r '.[] | "\(.result)\t\(.name)@\(.version)\t\(.path)"'

exit $failed
