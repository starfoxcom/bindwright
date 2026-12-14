### Fixed

- **The size check finds a lizard you already installed with pipx or Homebrew.** When the `lizard` command on your PATH runs from a virtual environment (pipx, Homebrew's `lizard-analyzer`, or a venv of your own whose folder is on PATH), the size check loads lizard from there, and setup no longer installs a second copy.
