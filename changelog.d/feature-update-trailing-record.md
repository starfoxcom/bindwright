### Fixed

- **An update on `main` no longer reports a false conflict on a workflow file that shipped there on its own (#2105).** Under gitflow a workflow file reaches `main` in a pull request that leaves the bind record out, so `main`'s record stays older than the file, and the next update there read Bindwright's own text as the project's edit. When the file equals, to the character, a text `develop`'s newer bind record names for it, the update now takes that text as the base, so the file moves to today's text. A file with any edit of the project's own is merged as before.
