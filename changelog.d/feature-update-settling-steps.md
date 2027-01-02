### Fixed

- **Settling a clash in an update no longer leaves a comment half old and half new.** When an update clashed with part of a comment or paragraph the project had changed, only the clashing lines were settled, and the project's other lines around them could contradict the new text. `/bindwright:update` now reads the whole comment, paragraph or function around a clash and settles what no longer fits along with it.
- **An update on Windows no longer stops on a `helper.json` with no real change.** Copying the file over one that already said the same changed only its line endings, which git could show as a change and then refuse to switch branches. The update now copies it only when the content differs.
