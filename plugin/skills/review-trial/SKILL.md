---
name: review-trial
description: Compare models for this repo's AI review on its own merged pull requests, within what the user's plan includes. Builds the cases from past reviews, shows the cost before anything runs, and recommends whether to change the review settings.
disable-model-invocation: true
---

# /bindwright:review-trial

The review gate runs one model at one effort for each review tier, set in `.github/review-gate.yml`. This skill tests other choices on the repo's own history: each candidate reviews the same past pull requests blind, judges score every review against what is known about those pull requests, and the result says which choice catches the most real problems for the least usage. Nothing changes in the repo unless the user says yes at the end.

## 1. Check the repo

- Find the repo root with `git rev-parse --show-toplevel`. Outside a git repo, say the trial needs one, and stop.
- It needs the CI reviews' history: `.github/review-gate.yml` and merged pull requests that the review gate commented on. Without the file, say the trial compares the CI review tiers this repo does not run (a local review has no saved history to replay), and stop.
- Find the helper as setup's step 0 does (`${CLAUDE_PLUGIN_ROOT}/skills/setup/SKILL.md`), without installing anything (when the helper is missing or holds another version than the plugin, stop here and tell the user to run `/bindwright:update` when this repo is set up with Bindwright (it has `.bindwright/pristine.json`) and `/bindwright:setup` otherwise, since only those two install it).
- Run `git fetch origin`, so the commits the old reviews read are on this computer.

## 2. Ask what to compare

Ask, one question at a time:

1. **The plan the trial runs on:** Pro, Max, Ultra, or API credits. Every review and judge in the trial runs as a session of this computer's Claude Code, so it counts against that plan's usage limits. On Pro, Fable models run only on paid usage credits, outside the plan's limits; on Max and Ultra they are included. When unsure, the user's usage page in the Claude settings shows the plan.
2. **The tier:** routine (the review every pull request gets; the default) or deep.
3. **The candidates:** read the tier's current `model` and `effort` from `.github/review-gate.yml`; that is always one arm, so the trial compares against what runs today. Suggest one or two others the plan includes (for example the same model at another effort, or another family), at most four arms in all. A Fable arm on Pro goes in only after the user agrees to pay for it in credits.
4. **A draft review guide, if any:** to measure a change to `.github/review-guide.md` before it merges, such as a new checklist item, the user names the draft file. Then the trial has exactly two candidates, both today's model and effort: one reviews by today's guide, the copy on the branch pull requests merge into (`git show origin/<that branch>:.github/review-guide.md`), and the other by the draft, so the two differ only by the draft's change. Read both; an empty or missing file goes back to this question.
5. **The review prompt, if it matters:** without one, every candidate reviews by the trial's own short prompt. To replay the prompt CI runs, or to measure a draft of it against today's, each candidate takes the prompt it reviews by: today's is the text under `ROUTINE_REVIEW_PROMPT:` in `.github/workflows/claude-code-review.yml` for routine, or under `DEEP_REVIEW_PROMPT:` in `.github/workflows/claude.yml` for deep, on the branch pull requests merge into. Take that whole block, not the short `prompt:` input further down, which only passes it on. The trial passes the text as it is, and one text serves every past pull request, so replace each `${{ }}` expression with words that hold for all of them: "the pull request the Task names" for its number, "its base branch" for the base ref, and the repo's real name for the repository. No `${{` may be left. For a draft against today's, both candidates run today's model and effort, so they differ only by the prompt.
6. **The size:** light (the default: 4 pull requests, one round, one judge) or full (6 or more pull requests, the fewest that can reach a verdict, so ask for a few more when a case may be set aside to check; best of three rounds, two judges, so luck in one round or one judge does not decide). Full costs about four times as much as light.

## 3. Build the cases

Run `node "<helper>/hooks/review-trial-states.mjs" <repo root> --tier <tier> --count <4, or the count for full>`. It prints one line of JSON, `{"states": [...], "skipped": [...]}`, with `error` when it found nothing to use. Each state is one past pull request at the commit a review read: a 🔴 review that a later commit fixed (its findings are the known answer) or a pull request whose only review was 🟢 (the clean one, which shows which candidate blocks for nothing).

- Show the user the list in plain words: each pull request's number and title, and whether it had known findings or was clean.
- On `error`, or fewer than 3 states, say what is missing (most often: too few merged pull requests with a red then green review) and stop.
- A trial with no clean state cannot show a review that blocks for nothing. Say so when it happens, and go on only on a yes.

## 4. Show the cost before anything runs

Call the Workflow tool with `scriptPath: "<helper>/workflows/review-trial.js"` and `args`: `plan` (`pro`, `max`, `ultra` or `api`), `tier`, `preset` (`light` or `full`), `arms` (each `{model, effort}`; with a draft guide, each also takes `guide: {path, text}`: today's guide named as it was read, `origin/<that branch>:.github/review-guide.md`, and the draft by the path the user gave, each with its text. With a review prompt, each also takes `prompt: {path, text}`, the path naming where the text was read: `origin/<that branch>:.github/workflows/<file>` for today's, the path the user gave for a draft. The workflow refuses a guide or a prompt on only some arms, and two arms with the same model, effort, guide path and prompt path, since the report tells arms apart only by those), `tasks` (the `states` as printed), `baseline` (the index in `arms` of today's setting: today's model and effort; when the arms share those and differ by guide or prompt, the arm with today's guide or today's prompt, never the draft's), `allow_credits: true` only when the user agreed in step 2, and `dry_run: true`. The dry run starts no agents; it checks the arms against the plan and returns how many reviews (`reviews`), judge runs (`judge_runs`), judge re-scores (`judge_rechecks`) and agents in all (`agents`) the real run would start.

Tell the user those numbers, and that each review costs about as much usage as one CI review of that pull request on that model, so a light run with three arms over four pull requests is about a dozen reviews plus four judge runs and two judge re-scores. On Pro that can be a real part of the week's limit. Claude Code can also give each reviewer an advisor, a second and often stronger model it may ask for help, and then the trial no longer shows what the reviewer's own model finds. It is off only in a session started with `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` in its environment: when `echo $CLAUDE_CODE_DISABLE_ADVISOR_TOOL` does not print 1, say so and suggest starting the trial from a session that has it. Ask whether to start it. On a refusal from the dry run (an arm the plan does not include), say why and go back to step 2.

## 5. Run it

On a yes, call the Workflow tool again with the same `args` and no `dry_run`. It runs in the background; say so, and that the session is told when it finishes.

Once it has finished, however it ended, clean up after any reviewer or judge that was cut off midway. List the folders named `bw-replay-*` in the system temp folder. For each one, stop every other process whose command line holds the folder's name, wait until none is left, then delete the folder. The command that searches and the shell running it hold the name too, so leave both out. Skip this while another trial runs on this computer, since its folders carry the same prefix.

## 6. Report

Read the result's `margins_over_today`, `leaderboard` (best first), `per_state`, `judge_recheck` and `cases_to_check`, and tell the user in plain words:

- First, for each candidate, its `verdict` against today's setting, which decides the result: `ahead of today` or `behind today` only when an exact sign test over the pull requests compared (`tasks_won` against `tasks_lost`) puts it below 5%, `within noise` when it does not (say "no clear winner, keep today's setting"), and `too small to decide` when the run had one round, which measures no noise between repeats, or fewer than six pull requests compared, where even a clean sweep could be chance (suggest a full run with more pull requests). `tasks_compared` counts only the pull requests where both arms have a review scored by every judge in every round; when it is below the ranked count, say how many were left out for a missing review or judge, and that a rerun when the usage limits reset fills them in. Give the margin in plain words: it runs from -1 to 1, where 1 means the candidate came out ahead of today on every pull request compared, the `tasks_compared` it is divided by (it won more of that pull request's rounds), and 0 means even, and it counts review quality only, never tool calls; name the spread across rounds from `per_round`. Never call a candidate the winner on the leaderboard alone when its verdict is not `ahead of today`.
- Which candidate won, by how many pull requests and rounds, and against today's setting. In a draft-guide trial, the row whose `guide` starts with `origin/` is today's guide and the other is the draft: name them so. With review prompts, the row's `prompt` names the one it reviewed by: in a draft-prompt trial, the row whose `prompt` starts with `origin/` is today's and the other is the draft.
- With a draft guide: whether the draft caught more known findings than today's guide, and whether it added false blocks or findings the judges ruled wrong. A draft that catches no more and blocks more is noise; say so plainly. Judge the difference between the two, not either one's catch count: today's guide may already hold checklist items written from these very pull requests, which lifts both.
- For each candidate: missed real problems (the worst outcome), findings caught, false blocks and findings the judges ruled wrong, and its usage (`output_tokens`).
- Any candidate whose `reviews_scored` is below `reviews_expected`: say how many reviews are missing (a usage limit or a crash). A round with a missing review or judge has no winner, so a run with many missing says little.
- How steady the judges were: `judge_recheck` says how many of the reviews one judge scored a second time got a different verdict from it. More than one in ten means the judging itself is noisy; say so.
- Each pull request in `cases_to_check`, with its reason: every candidate failed it, which usually means the recorded truth or the case is wrong, not the candidates. It was left out of the ranking; ask the user to look at it.

When a candidate's verdict is `ahead of today`, offer to change that tier's `model` and `effort` in `.github/review-gate.yml`, on its own branch and pull request, as any change to the gate's settings is. When the draft's verdict is `ahead of today`, offer instead to land the draft as `.github/review-guide.md` in the pull request it belongs to, with the trial's result in that pull request's Notes; `review-gate.yml` stays as it is. Change nothing without a yes. Results stay in this chat; nothing is posted to GitHub.
