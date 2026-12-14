# Publish Nextflow modules

> [!WARNING]
> This action is a draft. It has not published a module to the registry yet, and its inputs may change.

A GitHub Action that finds, validates and publishes Nextflow modules to the [Nextflow module registry](https://registry.nextflow.io). It talks to the registry API itself, so it needs neither Java nor Nextflow.

One run handles every module in a repository:

1. Find each directory under `path` that holds both `main.nf` and `meta.yml`, or only those changed since the base commit.
2. Validate every module and compare it with the registry.
3. Publish the new ones, but only when no module failed step 2.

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
          # Validate on pull requests, publish on push to main
          dry-run: ${{ github.event_name == 'pull_request' }}
```

A dry run still checks the registry, so a pull request shows which modules would be published and fails if one reuses a published version. Reading the registry needs no token, which keeps dry runs working on fork pull requests, where GitHub withholds secrets.

### Only changed modules

`changed-only: true` keeps the modules with files changed since the pull request base or the previous push. A file belongs to the deepest module containing it.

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

nf-core `meta.yml` files have no namespace, version or license. `namespace`, `version` and `license` fill them in for the bundle only and leave the files in your repository alone. `version: commit` uses `0.0.0-<sha>` of the last commit that touched each module, so a module gets a new version only when it changes. It needs the full history:

```yaml
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: adamrtalbot/nextflow-module-publish-action@main
        with:
          path: modules/nf-core
          namespace: nf-core
          version: commit
          license: MIT License
```

nf-core modules have no `README.md`, which the registry requires, so they fail validation until they get one.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | `.` | Module directories, or folders to search, one per line. |
| `token` | | Registry access token. Required when `dry-run` is false. |
| `dry-run` | `true` | Validate and check the registry without uploading. Set to `false` to publish. |
| `changed-only` | `false` | Only select modules changed since the base commit. |
| `since` | | Commit or ref to diff against. Defaults to the pull request base or the previous push. |
| `namespace` | | Namespace for module names that have none. |
| `version` | | Version for modules with none. `commit` derives it from git. |
| `license` | | License for modules with none. |
| `schema` | | URL or local path of the JSON schema for `meta.yml`. Defaults to the [module schema](https://github.com/nextflow-io/schemas). |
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
| `invalid` | Failed validation. |
| `conflict` | Already published or revoked with different content. Bump the version. |
| `error` | The registry could not be checked. |
| `failed` | The upload failed. |

The step fails if any module ends `invalid`, `conflict`, `error` or `failed`, and the job summary lists each one with the reason.

## How a version counts as already published

The registry stores the SHA-256 of each bundle. The action builds bundles with sorted entries and fixed timestamps and owners, so the same files always give the same checksum, and a matching checksum skips the module at once.

Bundles made by `nextflow module publish` carry real timestamps and owners, so their checksum never matches. When the checksums differ, the action downloads the published bundle and compares the files: `meta.yml` as parsed YAML, since the registry rewrites it when importing modules, and every other file byte for byte.

## Validation

The action checks each module for:

- `main.nf`, `meta.yml` and `README.md`
- a total size under 1MB
- a `meta.yml` that matches the module schema

`nextflow module publish` also compares the inputs and outputs in `meta.yml` with those in `main.nf`, and checks that the modules `main.nf` includes match `requires.modules`. Both need a Nextflow parser, so this action skips them. It also does not yet check that each `requires.modules` dependency exists in the registry.
