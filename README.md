# Publish Nextflow modules

> [!WARNING]
> Draft. Inputs may change.

Publishes Nextflow modules to the [Nextflow module registry](https://registry.nextflow.io).

It finds every folder under `path` with a `main.nf` and `meta.yml`, publishes the versions the registry doesn't have, and skips the ones it already has. One failed module doesn't stop the others. The step fails at the end if any module failed, and the job summary says why.

## Usage

Add your registry token as a repository secret named `NXF_REGISTRY_TOKEN`, then:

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
          dry-run: ${{ github.event_name == 'pull_request' }}
```

Pull requests do a dry run: they list what would be published without uploading, and need no token. Pushes to `main` publish.

To change a published module, bump its version. Publishing the same version with different files fails.

### Only changed modules

Set `changed-only: true` to publish only modules changed since the pull request base or the previous push. Runs with nothing to compare against, such as `workflow_dispatch` or `schedule`, fail unless you set `since` to a branch or commit SHA.

### nf-core modules

nf-core modules have no namespace, version or license in `meta.yml`. Fill them in with inputs:

```yaml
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

`modules/nf-core/bwa/mem` publishes as `nf-core/bwa/mem`. Keep `changed-only` on, or every module gets a new version on every run.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | `.` | Module folders, or folders to search, one per line. |
| `token` | | Registry access token. Required when `dry-run` is false. |
| `dry-run` | `true` | List what would be published without uploading. |
| `changed-only` | `false` | Only publish modules changed since the base commit. |
| `since` | | Branch or commit SHA to compare against. Defaults to the pull request base or the previous push. |
| `kind` | | Only publish `Process` or `Workflow` modules. |
| `namespace` | | Namespace for modules without one. |
| `version` | | Version for modules without one. |
| `license` | | License for modules without one. |
| `generate-readme` | `false` | Generate a README from `meta.yml` for modules without one. |
| `registry-url` | `https://registry.nextflow.io/api` | Registry API URL. |

## Outputs

| Output | Description |
| --- | --- |
| `modules` | JSON array of selected module folders. |
| `results` | JSON array of `{path, name, version, status, checksum}`, one per module. |
| `published` | JSON array of `name@version` published by this run. |

`status` is one of `new`, `published`, `unchanged`, `invalid`, `conflict`, `error` or `failed`. The last four fail the step.
