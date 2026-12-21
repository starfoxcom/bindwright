### Fixed

- **The review workflows start on a runner whose system git config they cannot open (#2135).** On a self-hosted runner that had turned that file off (`GIT_CONFIG_NOSYSTEM=1`, or `GIT_CONFIG_SYSTEM` set to another file) and also denied the runner's user access to it, the step that switches git hooks off stopped with "Permission denied" and no review ran. The step now leaves out a system config only when it tried to open that file and could not. Any other git error still stops it, since a later git call could then run a hook from the file. The 8.25.3 notes said a config file git may not open is skipped, which holds for the user's own config only.

### Security

- **A hook the runner's git config includes for one folder alone is switched off in the review's extra folders too (#2135).** The API-credits review makes a worktree and the template check makes a clone, and there the hook names were read only once, under the job's own settings. A hook from a config file those settings hide, brought in for that folder with `includeIf "gitdir:..."`, stayed on. Both folders now get the same two reads as the checkout. On Windows a hook whose name is not valid UTF-8 still gets no switch of its own, and the workflow's header says so.
