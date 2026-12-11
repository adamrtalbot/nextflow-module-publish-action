# Publish Nextflow module

> [!WARNING]
> This action is a draft. It has not published a module to the registry yet, and its inputs may change.

A GitHub Action that publishes a Nextflow module to the [Nextflow module registry](https://registry.nextflow.io) with `nextflow module publish`.

Each run publishes one module, exactly as its `meta.yml` describes it. If the publish fails for any reason, including a version the registry already has, the step fails. To publish several modules, use a matrix: each module gets its own job, and "Re-run failed jobs" retries only the ones that failed.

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
    strategy:
      fail-fast: false
      matrix:
        module:
          - modules/myorg/hello
          - modules/myorg/goodbye
    steps:
      - uses: actions/checkout@v7
      - uses: adamrtalbot/nextflow-module-publish-action@main
        with:
          path: ${{ matrix.module }}
          token: ${{ secrets.NXF_REGISTRY_TOKEN }}
          # Validate on pull requests, publish on push to main
          dry-run: ${{ github.event_name == 'pull_request' }}
```

GitHub withholds secrets from fork pull requests, so run those in dry-run mode as shown above. `fail-fast: false` stops one failed module from cancelling the others.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | | Path to the module directory. Required. |
| `token` | | Registry access token. Required when `dry-run` is false. |
| `dry-run` | `true` | Validate without uploading. Set to `false` to publish. |
| `schema` | | URL or local path of a JSON schema to validate `meta.yml` against, instead of the registry default. |
| `nextflow-version` | `latest-stable` | Nextflow version to install. |

## Module requirements

Each module needs what `nextflow module publish` requires:

- `main.nf`
- `README.md`
- `meta.yml` with `name` (as `namespace/name`), `version`, `description` and `license`, valid against the [module schema](https://github.com/nextflow-io/schemas)

`nextflow module create` scaffolds a valid module, and `nextflow module spec` generates `meta.yml` from an existing `main.nf`.
