### Changed

- **The review workflows say more about self-hosted runners.** The comment at the top of both workflows now tells a runner's owner to keep a `GIT_CONFIG` variable out of the runner's environment, since the checkout then fails and no review runs, and that the review jobs are written for Linux runners. The steps that switch off the runner's own git hooks also read and write each hook's name in the same byte form. No hook name tried so far was missed before. Own docs to check: `On Windows a hook whose name is not valid UTF-8`.
