# Publish Nextflow modules

> [!WARNING]
> This action is a draft. It has not published a module to the registry yet, and its inputs may change.

A GitHub Action that publishes Nextflow modules to the [Nextflow module registry](https://registry.nextflow.io) with `nextflow module publish`.

Point it at a folder and it:

1. finds every module (a folder with `main.nf` and `meta.yml`)
2. with `changed-only`, keeps the modules whose files changed in this pull request or push
3. validates all of them, and stops before publishing anything if one is invalid
4. publishes each one, unless `dry-run` is on (the default)
5. writes a results table to the job summary

## Setup

1. [Claim a namespace](https://registry.nextflow.io) and create a registry access token.
2. Add the token as a repository secret named `NXF_REGISTRY_TOKEN`.

## Examples

### Publish changed modules on merge

Pull requests validate the modules they touch. Pushes to `main` publish them.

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
          changed-only: true
          token: ${{ secrets.NXF_REGISTRY_TOKEN }}
          dry-run: ${{ github.event_name == 'pull_request' }}
```

The action diffs against the pull request base, or the commit before the push. It fetches that commit itself, so a shallow checkout works. On a push that creates a branch, or any other event, it selects every module. Set `since` to diff against a specific commit or ref.

A file belongs to the deepest module that contains it, so a change in `samtools/sort` selects `samtools/sort` and not a parent `samtools` module.

### One job per module

Use `list-only` to get the selected modules as a JSON array, then publish each in its own matrix job. A failed module then fails only its own job, and "Re-run failed jobs" retries just that one.

```yaml
jobs:
  select:
    runs-on: ubuntu-latest
    outputs:
      modules: ${{ steps.select.outputs.modules }}
    steps:
      - uses: actions/checkout@v7
      - id: select
        uses: adamrtalbot/nextflow-module-publish-action@main
        with:
          changed-only: true
          list-only: true

  publish:
    needs: select
    if: needs.select.outputs.modules != '[]'
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        module: ${{ fromJSON(needs.select.outputs.modules) }}
    steps:
      - uses: actions/checkout@v7
      - uses: adamrtalbot/nextflow-module-publish-action@main
        with:
          path: ${{ matrix.module }}
          token: ${{ secrets.NXF_REGISTRY_TOKEN }}
          dry-run: ${{ github.event_name == 'pull_request' }}
```

### Release every module at a tag

```yaml
on:
  push:
    tags: ['v*']

# ...
      - uses: adamrtalbot/nextflow-module-publish-action@main
        with:
          version: ${{ github.ref_name }}
          token: ${{ secrets.NXF_REGISTRY_TOKEN }}
          dry-run: false
```

The registry needs a semver version, so tag `1.2.0` rather than `v1.2.0`, or strip the `v` in an earlier step.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | `modules` | Module folders or parent folders to search, one per line. |
| `changed-only` | `false` | Select only modules with changed files. |
| `since` | | Commit or ref to diff against. Defaults to the pull request base or the previous push. |
| `token` | | Registry access token. Required when `dry-run` is false. |
| `dry-run` | `true` | Validate without uploading. Set to `false` to publish. |
| `if-exists` | `fail` | When `name@version` is already published: `fail`, or `skip` it. |
| `list-only` | `false` | Only select modules and set the `modules` output. |
| `namespace` | | Replace the namespace in every module's name: `acme/hello` becomes `<namespace>/hello`. |
| `version` | | Set the version of every module. |
| `license` | | Set the license of every module. |
| `schema` | | URL or local path of a JSON schema to validate `meta.yml` against, instead of the registry default. |
| `nextflow-version` | `latest-stable` | Nextflow version to install. |

`namespace`, `version` and `license` edit a temporary copy of each module. Your repository is never changed.

## Outputs

| Output | Description |
| --- | --- |
| `modules` | JSON array of selected module folders. |
| `published` | JSON array of `name@version` published by this run. |
| `results` | JSON array of `{path, name, version, result}`, where `result` is `valid`, `invalid`, `published`, `skipped` or `failed`. |

## Module requirements

Each module needs what `nextflow module publish` requires:

- `main.nf`
- `README.md`
- `meta.yml` with `name` (as `namespace/name`), `version`, `description` and `license`, valid against the [module schema](https://github.com/nextflow-io/schemas)

`nextflow module create` scaffolds a valid module, and `nextflow module spec` generates `meta.yml` from an existing `main.nf`.

## Development

`test/run.sh` runs the script against a throwaway git repository in dry-run mode. It needs `nextflow`, `git` and `jq`.
