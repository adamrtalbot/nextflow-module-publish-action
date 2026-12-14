# Publish Nextflow modules

> [!WARNING]
> This action is a draft. It has not published a module to the registry yet, and its inputs may change.

A GitHub Action that publishes Nextflow modules to the [Nextflow module registry](https://registry.nextflow.io). It needs neither Java nor Nextflow.

The action finds every module under `path`, meaning each folder with a `main.nf` and a `meta.yml`, and publishes the versions the registry doesn't have yet. If the registry rejects a module, the action shows the registry's error and carries on with the rest. The step fails at the end if any module failed.

A module is a process or a workflow, as `kind` in its `meta.yml` says. A module with no `kind` is a process. A workflow module includes its dependencies by registry name (`include { BOWTIE2_ALIGN } from 'nf-core/bowtie2/align'`) and lists them under `requires.modules` in `meta.yml` as `name@version` or a version range such as `name@>=1.2.0,<2.0.0`. The registry doesn't check includes or whether the required modules exist, so a workflow with relative includes still publishes, but its paths won't resolve once someone installs it.

You can rerun the action. It skips a version the registry already has with the same files. The same version with different files fails, so bump the version when you change a module.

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

On pull requests the example does a dry run: it checks the registry and lists what it would publish, without uploading. A dry run tells you whether each version is free, but not whether the registry will accept the module. Dry runs need no token, so they work on pull requests from forks.

### Choosing modules

`kind` keeps the kinds you list. `kind: Process` skips workflows, `kind: Workflow` skips processes, and an empty `kind` keeps both. The registry can't publish pipelines yet, so it rejects modules selected with `kind: Pipeline`.

`changed-only: true` keeps the modules with files changed since the pull request base or the previous push. A file belongs to the deepest module that contains it. Runs with no earlier commit to compare against (`workflow_dispatch`, `schedule`, `merge_group`, tag pushes, the first push of a branch) fail unless you set `since`. `since` takes a branch name or commit SHA, and counts only the changes your branch made since it split from that one.

Keep the default `actions/checkout` settings. If you check out the pull request head or force-push, set `since` to the base branch, or the action also selects modules changed only on the base branch. Under `pull_request_target` the default checkout is the base branch, so no module counts as changed.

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

nf-core `meta.yml` files have no namespace, version or license, and nf-core modules have no README. These inputs fill the gaps in what the action publishes, without changing your repository:

- `namespace: nf-core` names each module after its path below the `nf-core` folder: `modules/nf-core/bwa/mem` becomes `nf-core/bwa/mem`.
- `version: 0.0.0-<short sha>` gives each changed module the commit you're building. Shorten `github.sha` to 7 characters in an earlier step, as the example does. Pair it with `changed-only`, or every module gets a new version on every run.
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

Leave `subworkflows/nf-core` out of `path`. The registry publishes nf-core subworkflows itself.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | `.` | Module directories, or folders to search, one per line. |
| `token` | | Registry access token. Required when `dry-run` is false. |
| `dry-run` | `true` | Check the registry without uploading. Set to `false` to publish. |
| `changed-only` | `false` | Only select modules changed since the base commit. Fails if there is none and `since` is unset. |
| `since` | | Branch name or commit SHA to compare against. Defaults to the pull request base or the previous push. |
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
| `invalid` | `meta.yml` is missing or unreadable, or has no name or version, or a file in the module can't be read or has a path too long to publish. |
| `conflict` | Already published with different files, or revoked. Bump the version. |
| `error` | The registry could not be checked. |
| `failed` | The registry rejected the upload. The details show its error. |

The step fails if any module ends `invalid`, `conflict`, `error` or `failed`, and the job summary lists each one with the reason.
