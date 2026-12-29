### Fixed

- **The review workflows encode their text on a macOS runner too.** Both workflows used `base64 -w0`, which macOS 14 and older refuse, and the routine review also gave it a file name in a form no macOS version takes, so a review on a self-hosted Mac could stop at those steps. Both now use a form that works on Linux and macOS alike. The runner note in `.github/review-gate.yml` also names `base64` and `timeout` among the programs the jobs call, since macOS has no `timeout` of its own. Own docs to check: `curl, tar and sha256sum`.
