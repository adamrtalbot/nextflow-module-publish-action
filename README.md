# Publish Nextflow modules

A GitHub Action that publishes Nextflow modules to the [Nextflow module registry](https://registry.nextflow.io) with `nextflow module publish`.

The action finds every folder under `path` that contains a `meta.yml` and a `main.nf`, then reads `name` and `version` from each `meta.yml`. It skips versions the registry already has and publishes the rest. To release a module, bump `version` in its `meta.yml` and merge.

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
          # Validate on pull requests, publish on merge
          dry-run: ${{ github.event_name == 'pull_request' }}
```

GitHub withholds secrets from fork pull requests, so run those in dry-run mode as shown above.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `token` | | Registry access token. Required unless `dry-run` is true. |
| `path` | `modules` | Directory searched for modules. |
| `dry-run` | `false` | Validate without uploading. |
| `schema` | | URL or local path of a JSON schema to validate `meta.yml` against, instead of the registry default. |
| `namespace` | | Replace the namespace in every module's name, so `myorg/hello` becomes `<namespace>/hello`. |
| `version` | | Set the version of every module, e.g. `${{ github.ref_name }}` on a tag push. |
| `license` | | Set the license of every module, e.g. `MIT`. |
| `nextflow-version` | `latest-stable` | Nextflow version to install. |

The action applies `namespace`, `version` and `license` with `nextflow module spec` on a temporary copy, so your repo stays unchanged. If neither `meta.yml` nor the `version` input supplies a version, the action skips the module and logs a warning.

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
