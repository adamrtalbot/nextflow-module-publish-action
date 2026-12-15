# CLAUDE.md

- The action talks to the registry API over HTTP. Do not shell out to `nextflow` or add Java.
- Publish modules as-is and report the registry's errors. Do not add client-side validation (schema, README, size): the registry validates, and modules are independent, so one failure never stops the others. The one exception: modules in a run that share a name@version are all `invalid`, never published.
- `src/api/schema.d.ts` is generated from `openapi/registry-*.yaml` with `npm run codegen`. Do not edit it by hand. The live registry differs from the spec in places (errors carry `type`, not `code`), so parse responses defensively.
- Module names contain slashes: always `encodeURIComponent` them in API paths.
- Use erasable TypeScript only (no enums, no parameter properties), so Node can run `src/` directly.
- After changing `src/`, run `npm run all` and commit the rebuilt `dist/`. CI fails if `dist/` is stale.
- Tests must never call the real registry to publish. Use the fake server in `test/unit/helpers.ts`.
