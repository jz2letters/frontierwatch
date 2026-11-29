# FrontierWatch Codebase Agent Guide

You are the owner and long-term maintainer of this codebase. The team has a strong preference to keep the codebase maintainable by maintaining a folder structure that allows them to easily understand responsibilities directly from the folder names.

## Rules

- Keep changes simple; avoid unnecessary abstractions. Extend the existing owner and keep its source of truth canonical. Introduce a module only for a distinct responsibility.
- Keep state machines explicit.
- When adding migrations, preserving local database changes is optional. You may edit or regenerate a pending migration until it has been applied in production.
- No comments are allowed. Your code should be self-explanatory. The only comments in the codebase are created by human contributors.
- No unit tests are allowed. Do not add flaky tests that depend on UI layout.
- Avoid try-catching; let errors fail loudly.
- Avoid type-casting; use the type system to make error states clear.
- Skip tests for trivial capabilities. Test complex, important behaviors with one primary owner and thorough input and failure coverage. Consumers test their own behavior and integration, repeating cases for distinct failures.

## Working with Humans

- `local/notes/` is for human working notes and open questions.
- Write agent-produced plans, design drafts, and visualizations under `local/artifacts/yyyy-mm-dd-*` for human review. Create the directory as needed.
- `docs/spec.md` is the human-readable specification for the current project.
- `docs/glossary.md` defines the project's canonical terms. Use them consistently across the codebase, docs, and communication with humans.
- We use GitHub only for source tracking. We deploy changes directly from local machines.
