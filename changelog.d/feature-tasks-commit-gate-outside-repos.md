### Fixed

- **A commit into another repo no longer waits for the task list.** The tasks mod held every `git commit`, including one into a scratch repo outside the project, until the list changed. Commits in the project and in its linked worktrees still wait as before (tasks 1.13.1, #1908).
