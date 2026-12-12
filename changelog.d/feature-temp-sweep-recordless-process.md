### Fixed

- **temp-sweep keeps the temp folder of a session held by a Claude Code process that writes no session record (temp-sweep 1.0.1, #1884).** It now lists the running Claude Code processes, the native `claude` and Node running `@anthropic-ai/claude-code`, and a process with no record counts toward the oldest start the way a recorded one does, so an outdated copy an editor extension bundles no longer leaves its session's folder unprotected once idle. When the list of processes cannot be read, the run deletes nothing.
