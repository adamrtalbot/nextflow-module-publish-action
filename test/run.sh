#!/usr/bin/env bash
# Runs src/publish.sh against a throwaway git repo. Needs nextflow, git and jq. Dry-run only: no token needed.
set -uo pipefail

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/src/publish.sh"
FIXTURE="$(cd "$(dirname "$0")" && pwd)/modules/testorg/hello"
REPO=$(mktemp -d)
trap 'rm -rf "$REPO"' EXIT
pass=0 fail=0

check() { # name, condition
  if eval "$2"; then echo "ok   $1"; pass=$((pass+1)); else echo "FAIL $1"; fail=$((fail+1)); fi
}

# Run the action script in the repo with extra env; captures exit code and outputs.
run() {
  : > "$REPO/.out"
  (cd "$REPO" && env GITHUB_OUTPUT="$REPO/.out" GITHUB_STEP_SUMMARY=/dev/null "$@" "$SCRIPT") > "$REPO/.log" 2>&1
  code=$?
}
out() { sed -n "s/^$1=//p" "$REPO/.out"; }

# Fixture repo: acme/a, acme/b, and a nested pair acme/tool + acme/tool/sub.
mk() { mkdir -p "$REPO/modules/$1" && cp "$FIXTURE"/{main.nf,meta.yml,README.md} "$REPO/modules/$1/" \
       && sed -i.bak "s#^name:.*#name: acme/$1#" "$REPO/modules/$1/meta.yml" && rm "$REPO/modules/$1/meta.yml.bak"; }
mk a; mk b; mk tool; mk tool/sub
git -C "$REPO" init -q && git -C "$REPO" add -A && git -C "$REPO" -c user.name=t -c user.email=t@t commit -qm init
commit() { git -C "$REPO" add -A && git -C "$REPO" -c user.name=t -c user.email=t@t commit -qm "$1"; }

run MODULE_PATHS=modules
check "all modules validate"            '[[ $code == 0 && $(out results | jq length) == 4 ]]'
check "dry run publishes nothing"       '[[ $(out published) == "[]" ]]'

run MODULE_PATHS=modules LIST_ONLY=true
check "list-only outputs modules"       '[[ $(out modules) == "[\"modules/a\",\"modules/b\",\"modules/tool\",\"modules/tool/sub\"]" ]]'

echo "// change" >> "$REPO/modules/tool/sub/main.nf"; commit sub
run MODULE_PATHS=modules CHANGED_ONLY=true SINCE=HEAD~1 LIST_ONLY=true
check "nested change selects only sub"  '[[ $(out modules) == "[\"modules/tool/sub\"]" ]]'

echo "// change" >> "$REPO/modules/tool/main.nf"; echo "x" >> "$REPO/modules/a/README.md"; commit parent
run MODULE_PATHS=modules CHANGED_ONLY=true SINCE=HEAD~1 LIST_ONLY=true
check "parent change selects parent"    '[[ $(out modules) == "[\"modules/a\",\"modules/tool\"]" ]]'

run MODULE_PATHS=modules CHANGED_ONLY=true EVENT_NAME=push PUSH_BEFORE_SHA=0000000000000000000000000000000000000000 LIST_ONLY=true
check "new branch push selects all"     '[[ $(out modules | jq length) == 4 ]]'

echo "# docs" > "$REPO/notes.md"; commit docs
run MODULE_PATHS=modules CHANGED_ONLY=true SINCE=HEAD~1
check "no changed modules is a no-op"   '[[ $code == 0 && $(out modules) == "[]" ]]'

run MODULE_PATHS=$'modules/a\nmodules/b' NAMESPACE=myorg VERSION=9.9.9 LICENSE=MIT
check "overrides apply"                 '[[ $code == 0 && $(out results | jq -r "map(.name+\"@\"+.version)|join(\" \")") == "myorg/a@9.9.9 myorg/b@9.9.9" ]]'
run MODULE_PATHS=modules/tool/sub NAMESPACE=myorg
check "namespace keeps nested name"     '[[ $(out results | jq -r ".[0].name") == myorg/tool/sub ]]'
check "overrides leave repo untouched"  '[[ -z $(git -C "$REPO" status --porcelain -- modules) ]]'

sed -i.bak '/^version:/d' "$REPO/modules/b/meta.yml" && rm "$REPO/modules/b/meta.yml.bak"
run MODULE_PATHS=modules/b VERSION=1.2.3
check "version override fills missing"  '[[ $code == 0 && $(out results | jq -r ".[0].version") == 1.2.3 ]]'
run MODULE_PATHS=modules
check "invalid module fails the run"    '[[ $code == 1 ]] && grep -q "nothing was published" "$REPO/.log"'
check "results mark the invalid module" '[[ $(out results | jq -r ".[] | select(.path==\"modules/b\") | .result") == invalid ]]'

run MODULE_PATHS=nope
check "missing path fails"              '[[ $code == 1 ]] && grep -q "Path not found: nope" "$REPO/.log"'

run MODULE_PATHS=modules/a DRY_RUN=false NXF_REGISTRY_TOKEN=
check "publish without token fails"     '[[ $code == 1 ]] && grep -q "No registry token" "$REPO/.log"'

run MODULE_PATHS=modules/a IF_EXISTS=maybe
check "bad if-exists fails"             '[[ $code == 1 ]]'

echo "$pass passed, $fail failed"
exit $(( fail > 0 ))
