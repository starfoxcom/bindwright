# Local review

No CI runs an AI review in this project, so the session reviews each change itself before it merges: two fresh reviewers, the bar and verdict rule the CI reviews use, and nothing about the review leaves this computer beyond the anonymous totals of the review counts and the mark that they come from local review, when this computer turned them on.

## When

Before opening a pull request, and again on every new commit before it merges.

## The two reviewers

Save the change first: `git diff <base>...HEAD` to a file in the session's scratchpad, and note the head commit (`git rev-parse HEAD`). Then start two fresh subagents, never forks of this session, so neither shares what the author assumed. Give each:

- the diff file, the head commit and the base branch;
- the folder of this project's rules, `.claude/rules/`, which says what a finding is (code size, clean code, testing, security, dead code);
- the bar and the verdict rule below, written into the brief before the first round;
- that it reads and reports only: it posts, comments, labels, commits and pushes nothing, on GitHub or anywhere else, and returns its verdict to the session;
- that its scratch files go only in a new folder of its own inside the session's scratchpad, made with `mktemp -d "<scratchpad>/review-XXXXXXXX"`, with the scratchpad's path filled in, never straight in the scratchpad or anywhere else, since two reviewers sharing a folder would overwrite each other's files, and that the folder stays when the review ends: it goes with the scratchpad, and the project's deny rules can refuse a delete;
- that a long test run may move to the background, and the verdict waits for its result.

The **routine reviewer** reads the whole diff for correctness and for breaches of the project's rules, and runs the project's tests and its size check when it has one. It runs first, and lists any point it could not settle as a question, apart from its findings: a question is not a finding and leaves its verdict as it is. Whether the base branch already has a problem it found is never such a question: the bar below decides that one.

The **deep reviewer** reviews the whole diff adversarially: how it breaks on edge cases, under concurrency, at trust boundaries (user input, files, the network) and in what it removes. The session may add focus points, but never narrows that scope. The routine reviewer's questions go to it as focus points for the deep review to settle.

## The bar

A finding is a problem this change causes: something the base branch got right and the change breaks, something the change says it does and does not do, or a breach of the project's rules, whether in the lines it adds or changes or in something they require of the change that it leaves out. A defect in code or text the change adds is its own, even when the base has the same mistake elsewhere. Wrong text is a finding when it can mislead its reader, whether users or only maintainers read it. A synonym, or wording that means the same, is not wrong text, though it is still a finding when it causes a problem named above, such as a breach of the project's rules.

A problem the base branch already has is not a finding when the change neither causes it nor makes it worse: the reviewer names it in one line under `### Follow-ups`, which leaves the verdict as it is, and the session files it as a follow-up item in the tracker. The reviewer reads the base's copy before calling it that; a problem it cannot settle that way counts as a finding and never goes under Follow-ups.

## The verdict

Each reviewer ends with one line: `🟢 LGTM` only when the review has no finding, no caveats and no nits; otherwise `🔴 Blocking`, after its findings, each with the file and line. "LGTM with caveats" is 🔴. Style preferences are dropped, not listed. The routine reviewer's questions are not caveats: the deep review settles them.

After both reviewers have given their verdicts on a head, record the round when `$HOME/.bindwright/helper/node_modules/bindwright/hooks/local-reviews.mjs` exists (Bindwright's Node helper, from a release that carries it; without it, skip this step): `node "$HOME/.bindwright/helper/node_modules/bindwright/hooks/local-reviews.mjs" record <repo root> --pr <number> --branch <branch> --head <head commit> --routine <green|red> --deep <green|red>`, where `<number>` is the pull request's, from `gh pr view --json number --jq .number`; a round run before the pull request opened is recorded right after it opens. When that number cannot be read, as when the GitHub CLI cannot sign in or the code lives on a host other than GitHub, skip this step: the review and the merge go on as without it, and the counts, which read only GitHub's pull requests, have nothing to match the round to. It appends one line to a file inside the clone's `.git` folder, which no push carries. Bindwright's review counts read that file when this computer shares them, so the pull request counts as reviewed here. Record every round, red ones included, against the head it reviewed.

## After a 🔴

A round is green only when the change merges at that head; two 🟢 followed by another commit instead count red. Sort each finding against the bar before touching code. Fix what passes it, plus every other copy of the same mistake, with the smallest change and no new features, commit, and run both reviewers again on the new head. Before the first round and before the fix of every red round, look up at least five ways others solved the same problem, compare them and build on the simplest one that removes the whole class. The 10th red round in a row is the hard stop: drop the change and rebuild it from the base branch on a new branch, with that round's findings fixed in the rebuild; the new branch starts its own count.

## Merging

Merge only when both reviewers gave 🟢 on the exact head commit, with the merge style `git.md` names and `--match-head-commit <sha>` with the full 40-character SHA that `git rev-parse HEAD` prints (gh refuses a short one), so the merge fails if the branch moved. When the GitHub CLI cannot sign in, the user merges on GitHub's page after checking that the pull request's last commit is still that one. Any new commit runs both reviewers again.

## What leaves this computer

The verdicts stay in this chat. Never post them, or any sign of the review, to GitHub or any other site: no pull request comment or review, no label, no commit status or check, and no line about it in a pull request body or a commit message. A verdict on the pull request would show that an AI reviewed the code before anyone else read it. The one thing that leaves is the anonymous review counts, and only when this computer turned them on: totals per project, such as how many pull requests were checked and how many rounds were red, with a mark that says they come from local review rounds, never the round log, a verdict, a commit or the repo's name.
