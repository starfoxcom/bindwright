### Added

- **The changelog compile writes the release's one-sentence description (#2088).** `changelog_compile.py` takes `--description "<one sentence>"` and writes it as the first paragraph under the new dated heading, so a release no longer needs a hand edit after the compile to say what it gives users. It refuses an empty or multi-line description without writing anything, and a release without the option compiles as before. `releases.md` names the option.
