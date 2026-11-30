# Forge

**Evidence-driven test selection and orchestration.**

Forge helps engineering teams determine which tests are relevant to a software change, execute those tests, and understand the evidence behind the resulting validation decision.

Rather than running every test for every change—or relying on test selection that cannot explain its decisions—Forge aims to connect code changes, dependency relationships, test execution, and validation outcomes.

The objective is not simply to run fewer tests. It is to make software validation more efficient, explainable, and trustworthy.

## How Forge works

Forge is being developed around five capabilities:

1. **Change detection:** Identify changed files through Git.
2. **Test discovery:** Discover tests through supported frameworks and configured project boundaries.
3. **Dependency analysis:** Map source changes to potentially affected tests.
4. **Test execution:** Execute selected tests through their native runners while preserving test identities and failure semantics.
5. **Validation evidence:** Identify what was selected, what executed, and where dependency information or validation coverage may be incomplete.

**Core principle:** Forge must not claim successful validation based on unrelated passing tests, incomplete dependency analysis, or missing execution evidence.

### TypeScript dependency analysis

Forge analyzes TypeScript imports using the applicable project's `tsconfig.json`, including path aliases and inherited compiler options.

Supported dependency patterns include:

- Static imports and re-exports.
- Literal dynamic imports, including imports nested in TSX expressions.
- Project-local path aliases resolved through TypeScript's module-resolution API.
- Transitive dependencies across shared source files.
- Shared modules consumed by multiple TypeScript projects with different alias mappings.

Dependency graphs are scoped to their originating test roots. This allows the same shared source file to resolve to different dependencies in different projects without incorrectly selecting tests from unrelated projects.

When local imports, path aliases, or nonliteral dynamic imports cannot be resolved, Forge preserves that uncertainty rather than silently discarding the dependency. Node.js built-in modules and dependencies outside the repository are excluded from local dependency tracking.

Subprocess entry points passed as file paths, such as Forge's Vitest worker, are outside the current import analysis. By default, `run` blocks execution when the resulting selection has unmapped changes.

**Validation:** Regression tests verify dependency selection, project isolation, and execution through Vitest, including propagation of failing assertions as nonzero validation results.

See [#14 — TypeScript path alias resolution](https://github.com/zerogravit1/forge/issues/14) and [PR #23](https://github.com/zerogravit1/forge/pull/23) for implementation details and regression evidence.

### Configured change exclusions

Add an optional top-level `selection.exclude` list to `forge.config.json` to exclude specific paths from triggering test selection across the repository. This example covers the root README and Markdown files under `docs/`.

```json
{
  "selection": {
    "exclude": ["README.md", "docs/**/*.md"]
  }
}
```

Rules match repository-relative paths using `/` separators. Literal matching is case-sensitive, and a literal `README.md` matches only at the root. Within a path segment, `*` matches any number of characters and `?` matches one character. Character classes support lists such as `[ab]`, ascending ranges such as `[a-z]`, and negation with a leading `!` or `^`. Class matching follows Node's behavior on the host. A whole `**` segment spans zero or more directories, so `docs/**/*.md` covers Markdown files directly in `docs/` and in its subdirectories. Name a leading dot explicitly to match a dot-prefixed path segment, as in `.github/*.yml`.

Use positive rules. Absolute paths, drive prefixes, backslashes, empty segments, `.` and `..` segments, leading `!`, brace expansions, extended globs such as `@(a|b)`, and `**` inside a segment are rejected. A class must be closed and contain at least one member after its optional negation. Stray or nested brackets, path separators inside a class, and descending ranges are invalid. Forge rejects malformed rules when loading configuration.

Forge uses the first matching rule in configuration order for each path. A rename is excluded only when both its previous and current paths match, and each can match a different rule. With a valid configuration loaded, a change to `forge.config.json` requests each configured target's full discovered inventory. This includes renames with that path on either side.

Both `plan` and `run` list excluded changes under **Excluded changes (configured intent)** with the matching rule and configuration source. If every detected change is excluded, Forge reports execution as `not-run` and exits successfully. An exclusion only removes a change trigger. The file remains available to test discovery and dependency analysis when another change triggers selection.

If target discovery or analysis fails, Forge retains completed change assessments and exclusions, reports unfinished assessments as unassessed, and exits `1` before execution.

### Full-target fallback

Set `"execution": { "onUnmappedChanges": "full-target" }` on a TypeScript/Vitest target in `forge.config.json` to allow `forge run` to attempt its full configured test inventory when the target has an unmapped change. Omitting the setting or choosing `strict` preserves strict refusal. The first implementation supports one affected target with a nonempty inventory. Unmatched changes block fallback.

For an active rename, Forge reports the destination assessment and the former path's scope under the current configuration. The former dependency impact remains unassessed with current-tree analysis. An active deletion has the same limitation. `run` exits `1` before ordinary execution or fallback for either case, including when a configuration sweep requested the full inventory.

Fallback uses the target's normal Vitest configuration, including skips. It reports the original mapping gap, requested scope, observed execution evidence, and subprocess status. Forge returns exit `1` after fallback because the original selection remains incomplete. A change to `forge.config.json` itself follows the existing configuration-change path, which selects the discovered inventory of each configured target.

## Current development status

Forge is an early-stage open-source project focused on establishing a reliable TypeScript and Vitest workflow.

The current implementation includes a CLI with `plan` and `run` commands, configurable validation targets, TypeScript dependency analysis, Vitest discovery, and selected-test execution.

Java and Maven integrations also exist but have known limitations.

Dynamic imports and project path aliases have regression coverage and are supported in the current TypeScript workflow. Known Java/Maven correctness limitations remain tracked in issues [#11](https://github.com/zerogravit1/forge/issues/11), [#12](https://github.com/zerogravit1/forge/issues/12), [#15](https://github.com/zerogravit1/forge/issues/15), and [#16](https://github.com/zerogravit1/forge/issues/16).

The Vitest runner reconciles specification outcomes internally and records shutdown completion alongside process status. Portable `plan` and `run` evidence artifacts are proposed under [#26](https://github.com/zerogravit1/forge/issues/26). [Vitest execution evidence](https://github.com/zerogravit1/forge/pull/28)

Forge is not yet packaged for general installation. The current workflow is intended for repository development and validation while the TypeScript MVP is completed.

## License

Copyright © 2026 Jonathan Schaffer.

Licensed under the Apache License, Version 2.0.
See [LICENSE](LICENSE) for details.
