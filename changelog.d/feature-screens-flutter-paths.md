### Changed

- **The screen checklist loads for a Flutter app's texts and its Android launch screen.** `screens.md` now also loads when a session reads an `.arb` file, which holds the app's texts, or `launch_background.xml` in an Android `res/drawable*` folder, which Flutter's launch screen is drawn from. The other files there, such as icons, do not load it, and neither do the theme files where Android 12 and later set their own splash screen.
