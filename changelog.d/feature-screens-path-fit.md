### Changed

- **The careless screen signs load where your screens really are.** `screens.md` loads only for file types that usually hold a screen, so a game's script files, a script that writes a site's pages or the Markdown posts a site publishes never loaded it. `/bindwright:setup` now compares that list with your project's files and adds the folders it misses. `/bindwright:update` makes the same check and adds them on your yes. A list that already covers every screen stays as it is.
