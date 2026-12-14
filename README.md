# Publish Nextflow modules

> [!WARNING]
> This action is a draft. It has not published a module to the registry yet, and its inputs may change.

A GitHub Action that finds and publishes Nextflow modules to the [Nextflow module registry](https://registry.nextflow.io). It talks to the registry API itself, so it needs neither Java nor Nextflow.

One run handles every module in a repository. It finds each directory under `path` that holds both `main.nf` and `meta.yml` (or only those changed since the base commit), bundles each one the way `nextflow module publish` does, and uploads it. The registry validates each bundle, and the action reports the registry's error for any module it rejects. Modules are independent: one failure does not stop the rest, and the step fails at the end if any module failed.

Running it again is safe. A version already in the registry with the same content is skipped; the same version with different content fails.

## Usage

1. [Claim a namespace](https://registry.nextflow.io) and create a registry access token.
2. Add the token as a repository secret named `NXF_REGISTRY_TOKEN`.
3. Add a workflow:

```yaml
name: Publish modules

on:
  push:
    branches: [main]
  pull_request:

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: adamrtalbot/nextflow-module-publish-action@main
        with:
          path: modules
          token: ${{ secrets.NXF_REGISTRY_TOKEN }}
          # Dry run on pull requests, publish on push to main
          dry-run: ${{ github.event_name == 'pull_request' }}
```

A dry run checks the registry without uploading, so a pull request shows which modules would be published and fails if one reuses a published version. The registry has no validate-only call, so a dry run cannot catch what the registry would reject. Reading the registry needs no token, which keeps dry runs working on fork pull requests, where GitHub withholds secrets.

### Only changed modules

`changed-only: true` keeps the modules with files changed since the pull request base or the previous push. A file belongs to the deepest module containing it. Events with no base commit (`workflow_dispatch`, `schedule`, `merge_group`, tag pushes, the first push of a branch) fail the step unless `since` is set. With `since`, the action diffs from the point where HEAD branched off `since`, so changes made only on `since` don't count. In a shallow clone it fetches the full history to find that point. Under `pull_request_target`, `actions/checkout` checks out the base branch by default, so no module counts as changed. Without `since`, the action diffs from the pull request base or the previous push and assumes HEAD descends from it. If you check out the pull request head (`ref: ${{ github.event.pull_request.head.sha }}`) or force-push, the action also selects modules changed only on the base branch. Set `since` to the base branch to diff from the merge base instead.

```yaml
      - uses: actions/checkout@v7
      - uses: adamrtalbot/nextflow-module-publish-action@main
        with:
          path: modules
          changed-only: true
          token: ${{ secrets.NXF_REGISTRY_TOKEN }}
          dry-run: ${{ github.event_name == 'pull_request' }}
```

### nf-core style modules

nf-core `meta.yml` files have no namespace, version or license, and nf-core modules have no README. These inputs fill the gaps in the bundle and leave the files in your repository alone:

- `namespace: nf-core` names each module after its path below the `nf-core` folder, as the registry does: `modules/nf-core/bwa/mem` becomes `nf-core/bwa/mem`.
- `version: 0.0.0-<short sha>` gives every changed module the commit being built. The registry's nf-core importer uses the same format with the 7-character SHA, so shorten `github.sha` in an earlier step. The importer stamps the repository HEAD at each sync, so its version for a module can differ from yours. Pair it with `changed-only`, or every module gets a new version on every run.
- `generate-readme: true` writes a README.md from `meta.yml`. Without one, the registry shows the `meta.yml` description.

```yaml
on:
  push:
    branches: [master]
  pull_request:

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - id: sha
        run: echo "short=${GITHUB_SHA::7}" >> "$GITHUB_OUTPUT"
      - uses: adamrtalbot/nextflow-module-publish-action@main
        with:
          path: modules/nf-core
          changed-only: true
          namespace: nf-core
          version: 0.0.0-${{ steps.sha.outputs.short }}
          license: MIT License
          generate-readme: true
          token: ${{ secrets.NXF_REGISTRY_TOKEN }}
          dry-run: ${{ github.event_name == 'pull_request' }}
```

### Workflow modules

The registry stores subworkflows as modules too. The action publishes them as written, so `meta.yml` and `main.nf` need the registry's format:

- `kind: Workflow` in `meta.yml`. Without it the registry treats the module as a process and rejects a `main.nf` with no `process` block.
- `include` statements that use registry names (`from 'nf-core/bowtie2/align'`) instead of relative paths.
- `requires.modules` in `meta.yml`, listing each included module as `name@version`.

The registry checks the kind and the format of `requires.modules`. It doesn't check includes, or whether the required modules exist.

`kind` picks which kinds of module to publish, read from each `meta.yml`. Set `kind: Process` to publish processes and skip workflows, `kind: Workflow` for the reverse, or leave it empty for both. A module with no `kind` counts as a process, as in the registry. The registry has no API for publishing pipelines yet, so `kind: Pipeline` selects modules the registry will reject.

The registry imports nf-core subworkflows and converts them to this format on its own, so don't point the action at `subworkflows/nf-core`.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | `.` | Module directories, or folders to search, one per line. |
| `token` | | Registry access token. Required when `dry-run` is false. |
| `dry-run` | `true` | Check the registry without uploading. Set to `false` to publish. |
| `changed-only` | `false` | Only select modules changed since the base commit. Fails if there is none and `since` is unset. |
| `since` | | Commit SHA or branch name to diff against, from the point HEAD branched off it. Defaults to the pull request base or the previous push. |
| `kind` | | Kinds of module to select, from each `meta.yml`: `Process`, `Workflow`, or both (comma or newline separated). A module with no kind is a `Process`. Empty selects every kind. |
| `namespace` | | Namespace for module names that have none. |
| `version` | | Version for modules with none, e.g. `0.0.0-` and a short commit SHA. |
| `license` | | License for modules with none. |
| `generate-readme` | `false` | Generate a README.md from `meta.yml` for modules that have none. |
| `registry-url` | `https://registry.nextflow.io/api` | Registry API URL. |

## Outputs

| Output | Description |
| --- | --- |
| `modules` | JSON array of selected module directories. |
| `results` | JSON array of `{path, name, version, status, checksum}`, one per module. |
| `published` | JSON array of `name@version` published by this run. |

Each module ends with one status:

| Status | Meaning |
| --- | --- |
| `new` | Not in the registry. Published unless this is a dry run. |
| `published` | Published by this run. |
| `unchanged` | Already published with the same content. Nothing to do. |
| `invalid` | `meta.yml` is missing or unreadable, or has no name or version. |
| `conflict` | Already published or revoked with different content. Bump the version. |
| `error` | The registry could not be checked. |
| `failed` | The registry rejected the upload. The details show its error. |

The step fails if any module ends `invalid`, `conflict`, `error` or `failed`, and the job summary lists each one with the reason.

## How a version counts as already published

The registry stores the SHA-256 of each bundle. The action builds bundles with sorted entries and fixed timestamps and owners, so the same files always give the same checksum, and a matching checksum skips the module at once.

Bundles made by `nextflow module publish` carry real timestamps and owners, so their checksum never matches. When the checksums differ, the action downloads the published bundle and compares the files: `meta.yml` as parsed YAML, since the registry rewrites it when importing modules, and every other file byte for byte. A generated README.md counts only if the published bundle has a README too.
