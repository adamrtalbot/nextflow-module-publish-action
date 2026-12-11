# Publish Nextflow modules

A GitHub Action that publishes Nextflow modules to the [Nextflow module registry](https://registry.nextflow.io) with `nextflow module publish`.

The action finds every folder under each `path` entry that contains a `meta.yml` and a `main.nf` and publishes each one. If any module fails to publish, including a version the registry already has, the job fails.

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
          token: ${{ secrets.NXF_REGISTRY_TOKEN }}
          # Modules to publish, one per line. A parent folder publishes every module under it.
          path: |
            modules/myorg/hello
            modules/myorg/goodbye
          # Validate on pull requests, publish on merge
          dry-run: ${{ github.event_name == 'pull_request' }}
```

GitHub withholds secrets from fork pull requests, so run those in dry-run mode as shown above.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `token` | | Registry access token. Required unless `dry-run` is true. |
| `path` | `modules` | Folders to publish, one per line. Each entry can be a single module or a parent folder. |
| `dry-run` | `false` | Validate without uploading. |
| `schema` | | URL or local path of a JSON schema to validate `meta.yml` against, instead of the registry default. |
| `nextflow-version` | `latest-stable` | Nextflow version to install. |

## Outputs

| Output | Description |
| --- | --- |
| `published` | Space-separated `name@version` list of modules published (or validated, in dry-run). |

## Module requirements

Each module needs what `nextflow module publish` requires:

- `main.nf`
- `README.md`
- `meta.yml` with `name` (as `namespace/name`), `version`, `description` and `license`, valid against the [module schema](https://github.com/nextflow-io/schemas)

`nextflow module create` scaffolds a valid module, and `nextflow module spec` generates `meta.yml` from an existing `main.nf`.
