### Fixed

- **The private words guard lets Windows paths through in a private release.** In PowerShell it refused a `gh release` with a listed word in it, even with a private repo in `--repo`, when a file path had a backslash together with a `*` or a variable, as in `.\dist\*.zip`. It now reads a backslash as plain text there. In Bash it also reads quoted and escaped parts of a path, as in `'my files'/*.zip`.
