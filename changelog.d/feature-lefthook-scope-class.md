### Fixed

- **Lefthook's commit message check refuses a backslash in the scope, like the other three hook managers.** Its rule wrote the scope's characters as `[a-z0-9_\-]`, and inside brackets a backslash is a plain character, so lefthook alone passed a subject such as `fix(a\b): x`.
