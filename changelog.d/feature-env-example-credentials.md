### Fixed

- **Setup and `/bindwright:doctor` find the credentials your app takes, not only your workflows' secrets.** They now also read the names in the env example files git tracks, such as `.env.example`, so a bot token or a database password gets its row in the credential inventory. They read names only, never values, and never open a `.env` file.
