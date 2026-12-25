# How the models are picked

The CI workflows setup writes run an AI review on every pull request, in two tiers: a routine review on every PR and a deep review when the routine one escalates. Which model and effort level each tier runs is decided by head-to-head trials on saved pull requests, never just because a newer model came out. This page records the method and every trial so far, so you can see why the pins are what they are, and rerun the comparison on your own PRs if you want to. A section near the end answers a different question: [which model does the day-to-day work](#day-to-day-work-which-model-writes-the-code-2026-12-23) in this repo's own sessions.

Most review trials ran in the maintainer's own private projects, so those projects are described here by kind, not by name.

## Current pins (2026-12-22)

| Tier | Model | Effort | Backup when it fails |
|---|---|---|---|
| Routine | Sonnet 5.6 | medium | Opus 5.5 at high |
| Deep | Opus 5.6 | high | Opus 5.5 at high (after one retry) |

`/bindwright:setup` names them and asks whether to keep them. In a set-up project they live in `.github/review-gate.yml`, and you can change them there: the next `/bindwright:update` asks whether to keep what you wrote as the project's own choice. When these pins change, the update asks before it changes them in your project.

## Method

This is how the trials from 2026-09-23 to 2026-11-09 ran, and `/bindwright:review-trial` at its full size repeats and judges the same way. The 2026-12-22 trial, which set the current pins, used more pull requests with fewer repeats, and [its section](#2026-12-22-opus-56-and-sonnet-56) lists where it departed from these steps.

1. **Saved PR states.** Real pull requests from a large private game project, frozen at commits where the right verdict is known and the defects are listed: three clean states and three with known defects for the routine tier, two clean and four with defects for the deep tier.
2. **The current pick runs in the same trial.** Every candidate model and effort, plus the current pin, reviews the same states with the same prompt, word for word, in one run. A candidate is never compared against an older run's numbers.
3. **Best of three.** Each arm reviews each state three times, because one round cannot tell a habit from bad luck.
4. **Two blind judges from two model families** (Fable 5.1 and Opus 5.5, both at high effort) score every review of a state under shuffled ids. A round counts only when both judges pick the same arm, and an arm wins a state with two of three rounds.
5. **A fixed ranking per review,** worst first: a missed real defect, then the wrong verdict, then fewer of the known findings caught, then a false block of a clean PR, then false positives. Since 2026-12-22 the verdicts are scored by severity instead (below).
6. **Full cost.** Every token kind (input, cache writes, cache reads, output) is priced at the list rates and summed per arm. Cache reads and writes are most of a review's bill, so output tokens alone mislead.
7. **The win rule comes before the results.** A candidate replaces the current pin when it ranks above it and costs the same or less. The maintainer can still choose otherwise, and the reason is written down with the result.

This is the same way Anthropic's [model guide](https://claude.dev/blog/which-claude-model-should-you-build-with/) says to pick a model: real tasks with a known outcome, each candidate at two or three effort levels, and cost per task from the usage numbers. A general guide can't stand in for the trial, though. That guide puts repeated review work on Sonnet 5.5 at medium effort, and on this rubric Sonnet 5.5 at low and medium let every routine state with a defect through (2026-10-04 below).

Three scoring lessons from the trials:

- **Compare in pairs.** With three or more arms in one leaderboard, a round goes only to a single best arm, so two similar candidates that both beat the current pin take rounds from each other. Each candidate is scored against the current pin on its own, from the same judge scores.
- **Clean has to be proven.** A merged pull request whose code still stands can still hold a defect nobody noticed. In the first runs of the 2026-12-22 trial, all six merged commits used as clean cases had one, so blocks that were right counted as false. Those runs' clean counts were thrown out, and the runs reported below used other commits. Every finding on a clean case is now checked against the code, and the case counts as clean only when none of them holds up.
- **Tool calls don't break ties.** Fewer tool calls was once the last tie-breaker, as a stand-in for cost. Once cost is priced in dollars, it counts cost twice, and about half the rounds were then decided by a gap of one or two calls. Those rounds now count as ties.

### Scoring by severity (since 2026-12-22)

A bad pull request that gets through stays in the project, while a good one that is blocked costs another round. So a setting loses points for each wrong verdict, and the fewest points lead:

| Wrong verdict | Points |
|---|---|
| Lets a serious defect through: it loses or exposes data or secrets, gets past a guard or gate, or breaks installing, updating or a main feature for many users | 10 |
| Lets a medium one through: a feature does the wrong thing or refuses valid work in a case real use reaches | 3 |
| Lets a light one through: a rare edge case, dead code, or text that misleads without wrong behaviour | 1 |
| Blocks a clean PR over something false | 2 |
| Blocks a clean PR over something true but harmless | 1 |

Text counts as a defect when it can steer its reader wrong, whether users or only maintainers read it. A synonym never does. A setting that blocks more than 1 in 4 clean PRs drops out, so blocking everything cannot win. The order is also checked with 1, 2, 3 and 1, 5, 25 points, and a lead that changes with the weights is no clear lead, in which case the cheaper setting is picked.

## Trials

### 2026-12-25: a missing required thing

This trial compared two wordings of one sentence, not models. The text of 2026-12-24 counts a breach of the project's rules "in the lines it adds or changes", so a reviewer could read a missing changelog entry as outside the bar. The new text adds "or in something they require of this PR that it leaves out".

Each text reviewed 30 saved cases once, on the current pins. Of these, 22 were clean commits and 8 were clean commits with one required thing taken out: the changelog entry in 6, the `Live check:` line of the description in 2.

| | Routine, today's text | Routine, new text | Deep, today's text | Deep, new text |
|---|---|---|---|---|
| Clean commits blocked | 10 of 17 | 8 of 17 | 1 of 5 | 0 of 5 |
| Missing thing named | 4 of 6 | 5 of 6 | 1 of 2 | 1 of 2 |

**The limits.** Written down before the run, for each tier: the new text blocks at most one more clean commit than today's, blocks none over a missing thing the rules do not ask for, and names the missing thing at least as often. It held all three on both tiers, so it was adopted.

**What to keep in mind:**

- The gain is one case in eight, reviewed once per text, so it can be chance. Neither text caught a `Live check:` line missing from one description, or a missing changelog entry in one deep review.
- One result was a judgment call. The new text blocked a clean commit over a setting the removal steps did not mention. It counts as a problem the pull request caused, which both texts block, and not as a missing thing the rules ask for.
- The author of the change read the reviews for the missing thing, not a blind judge.
- The deep-review request the routine review writes also got the new text, and that part was not tried.
- The 60 reviews cost $23.67 at list prices.

### 2026-12-24: one bar for what blocks a PR

This trial compared two review texts, not models. The old prompts blocked on "any real finding", while the rules file let only what the pull request causes block. The new text says one thing everywhere: a finding is a problem the pull request causes, wrong text counts when it can mislead its reader, and a problem the base branch already had is named as a follow-up without blocking.

Both tiers use the new text, although it broke one of the three limits set before the run. Each text reviewed 128 saved commits once, on the current pins, and one blind judge (Opus 5.5 at high effort) scored each pair:

| Tier | Text | Serious let through | Medium | Light | Clean blocked | Points lost |
|---|---|---|---|---|---|---|
| Routine | new | 0 of 32 | 0 of 17 | 0 of 7 | 10 of 33 | 10 |
| Routine | old | 2 of 32 | 0 of 17 | 2 of 7 | 4 of 33 | 26 |
| Deep | new | 0 of 8 | 0 of 6 | 1 of 8 | 5 of 17 | 6 |
| Deep | old | 1 of 8 | 0 of 6 | 1 of 8 | 6 of 17 | 17 |

**The limits.** On each tier the new text had to let no more serious defects through than the old one, lose at most 3 points more, and block at most 1 in 4 clean commits. It held the first two on both tiers and missed the third on both: by two commits on the routine tier and by one on the deep tier, where the old text missed it by two. By those rules the old text would have stayed.

**Why it was adopted anyway.** The maintainer decided it: a bad pull request let through weighs more than a good one blocked. Every wrong block, by either text, was over something true but harmless, so it costs an extra round and hides nothing. With 1, 2, 3 or 1, 5, 25 points the new text still loses fewer on both tiers.

**What it does not show.**

- The gap in serious defects is three commits, reviewed once per text, so part of it can be chance. The new text blocked one of the three over a harmless point and missed its real defect.
- Several of the harmless blocks were over gaps the base branch already had, which the new text tells the reviewer to leave out of the verdict. That instruction does not hold every time.
- 14 of the 256 reviews ran a command that could show later commits. None of them was on a commit where the two texts differed on a serious defect.
- The deep-review request the routine review writes also got the new text, and that part was not tried.

### 2026-12-22: Opus 5.6 and Sonnet 5.6

Both pins change: Sonnet 5.6 at medium effort for the routine tier, Opus 5.6 at high effort for the deep one. The routine change matters most. On commits with known defects, Fable 5.2 low let serious ones through in 31 of 74 reviews and Sonnet 5.6 medium in 1, at about a third of the cost. That counts both runs below: 14 reviews of serious defects in the first and 60 in the second, where the old pin let 6 and 25 through.

The scoring by severity was set during this trial, after the first results and before the last two runs were read, and the maintainer decided it. Under the older ranking the 5.6 settings also missed far fewer defects, but the rule that a candidate may not block more clean PRs than the pin would have kept most of them out.

**Every effort level.** 16 commits, two reviews each per setting: nine with defects known before the run, and seven merged ones taken as clean, none of them among the six thrown out before (see Method). Reading the blocks showed that three of those seven had real, light defects too, which leaves 24 reviews of bad commits and 8 of clean ones per setting.

| Tier | Setting | Serious let through, of 14 | Medium, of 4 | Light, of 6 | Clean blocked, of 8 | Points lost | Cost per review |
|---|---|---|---|---|---|---|---|
| Routine | Sonnet 5.6 medium | 0 | 0 | 1 | 2 | 3 | $0.46 |
| Routine | Opus 5.6 high | 0 | 0 | 2 | 1 | 3 | $1.27 |
| Routine | Opus 5.6 xhigh | 0 | 0 | 2 | 1 | 3 | $1.79 |
| Routine | Sonnet 5.6 high | 0 | 0 | 2 | 2 | 4 | $0.70 |
| Routine | Opus 5.6 medium | 0 | 0 | 4 | 2 | 6 | $0.90 |
| Routine | Opus 5.6 low | 2 | 0 | 6 | 0 | 26 | $0.84 |
| Routine | Sonnet 5.6 low | 2 | 2 | 3 | 1 | 30 | $0.44 |
| Routine | Fable 5.2 low (old pin) | 6 | 1 | 5 | 0 | 68 | $1.35 |
| Deep | Opus 5.6 xhigh | 0 | 0 | 0 | 2 | 2 | $2.22 |
| Deep | Opus 5.6 high | 0 | 0 | 2 | 2 | 4 | $1.45 |
| Deep | Fable 5.2 medium (old pin) | 0 | 1 | 3 | 0 | 6 | $2.09 |

**The hardest pull requests.** 85 commits with defects, from the ten pull requests of this repo that took the most review rounds or had a defect confirmed after they merged, one routine review each. The old pin's reviews come from an earlier run with the same prompt.

| Setting | Let through, of 85 | Serious, of 60 | Medium, of 24 | Light, of 1 | Points lost | Known findings | False positives | Cost per review |
|---|---|---|---|---|---|---|---|---|
| Opus 5.6 medium | 3 | 0 | 2 | 1 | 7 | 150 of 605 | 5 | $1.19 |
| Sonnet 5.6 medium | 2 | 1 | 1 | 0 | 13 | 157 of 605 | 19 | $0.60 |
| Opus 5.6 low | 3 | 2 | 1 | 0 | 23 | 143 of 605 | 3 | $1.04 |
| Fable 5.2 low (old pin) | 34 | 25 | 8 | 1 | 275 | 77 of 605 | 3 | $1.90 |

Fable caught no commit that a 5.6 setting missed. One Sonnet review had seen the titles of later fixes in the history. Counting its catch as a miss gives Sonnet 23 points.

**Fresh pull requests.** 46 small merged ones that no earlier run had used, 23 of them on the deep tier too, one review per setting. None held a serious defect.

| Tier | Setting | Medium let through | Light let through | Clean blocked | Points lost | Cost per review |
|---|---|---|---|---|---|---|
| Routine | Sonnet 5.6 medium | 0 of 6 | 1 of 4 | 4 of 36 | 5 | $0.41 |
| Routine | Opus 5.6 medium | 0 of 6 | 0 of 4 | 9 of 36 | 9 | $0.64 |
| Deep | Opus 5.6 high | 0 of 7 | 1 of 2 | 2 of 14 | 3 | $0.83 |
| Deep | Opus 5.6 xhigh | 0 of 7 | 0 of 2 | 5 of 14 | 5 | $1.29 |

**The picks.** On the routine tier, Sonnet 5.6 medium and Opus 5.6 medium are level over all three runs, 21 points against 22, so the cheaper one is picked. It costs $0.52 a review against $0.98. On the deep tier, Opus 5.6 high and xhigh lost 7 points each, but xhigh went over the limit on blocked clean PRs. Opus 5.6 high's lead over the old pin is small, 4 points against 6 in one run, at about 30% less per review.

**Where it departed from the method.** The three runs traded repeats for more pull requests:

- The old pin did not run beside the candidates every time. It was in the first run, its reviews of the 85 hard commits come from an earlier run with the same prompt, and it was not in the run on fresh pull requests.
- No setting reviewed a commit three times: twice in the first run, once in the other two.
- Two judges from two model families scored the first run, and one judge the other two.

What these numbers cannot settle: the 85 hard commits come from only ten pull requests, one judge model scored the last two runs, and two judge passes over the same 23 fresh ones disagreed on 5 about whether they were clean. Both picks stay the same when a defect either pass confirmed counts. The backup was not tested against the 5.6 models as a backup, so it stays Opus 5.5 at high.

**Two prompt changes were tested and not adopted.** A shorter routine prompt written for the newer models made no difference to Fable on the standard set. One more line, saying that a finding is the PR's only when the PR caused it, helped Fable block 10 bad commits it had passed, but it also let 5 through that today's prompt blocked, and the rule written before that run allowed none.

### 2026-11-09: Opus 5.5 high against the Fable 5.2 pins

The workflows run Opus 5.5 only at high effort, as the backup on both tiers, so this trial asked whether that setting beats the new Fable 5.2 pins. Same states, rounds and judges as the trial below; 180 review and judge agents across three runs.

| Tier | Arm | Missed defects | False blocks | False positives | Cost | Against the pin |
|---|---|---|---|---|---|---|
| Routine | Fable 5.2 low (pin) | 3 of 9 | 3 of 9 | 3 | $24.96 | |
| Routine | Opus 5.5 high | 3 of 9 | 5 of 9 | 6.5 | $17.58 | loses, 0-1 states, 30% cheaper |
| Deep | Fable 5.2 medium (pin) | 2 of 12 | 3 of 6 | 15 | $38.99 | |
| Deep | Opus 5.5 high | 1 of 12 | 4 of 6 | 19.5 | $26.76 | loses, 0-1 states, 31% cheaper |

Opus 5.5 high costs half as much per token, but it read about twice the cache of the pins, and cache reads cost the same on both models, so it saved about 30% rather than half. It lost both tiers on false blocks of clean PRs and on false positives; on the deep tier it also caught fewer of the known findings (7 against 9), though it missed one real defect fewer. Pins unchanged, and Opus 5.5 high stays the backup.

The same runs also held Opus 5.5 at low and medium, settings the workflows don't use. On the routine tier both lost to the pin, and Opus 5.5 low wrote very short reviews that caught none of the known findings. On the deep tier Opus 5.5 medium came out ahead of the pin (1-1 states, 5-3 rounds) at half its cost, which makes it the candidate to test first if the deep tier's setting is ever reopened.

### 2026-11-09: Fable 5.2

Arms: Fable 5.1 low (the pin), Fable 5.2 low, Fable 5.2 medium. 132 review and judge agents.

| Tier | Arm | Missed defects | False blocks | False positives | Cost | Against the pin |
|---|---|---|---|---|---|---|
| Routine | Fable 5.1 low | 5 of 9 | 2 of 9 | 4.5 | $33.33 | |
| Routine | Fable 5.2 low | 3 of 9 | 2 of 9 | 7 | $25.03 | wins, 2-1 states, 25% cheaper |
| Routine | Fable 5.2 medium | 2 of 9 | 2 of 9 | 7.5 | $25.63 | wins, 2-1 states, 23% cheaper |
| Deep | Fable 5.1 low | 4 of 12 | 4 of 6 | 3.5 | $40.63 | |
| Deep | Fable 5.2 low | 4 of 12 | 3 of 6 | 15.5 | $32.32 | loses, 1-3 states, 20% cheaper |
| Deep | Fable 5.2 medium | 2 of 12 | 3 of 6 | 17 | $39.83 | loses, 1-2 states, 2% cheaper |

False positives are averaged over both judges.

Both Fable 5.2 arms missed fewer real defects and cost less on both tiers. Their weak spot is false positives: on the deep tier they raised four to five times as many as Fable 5.1 low, and the ranking counts those against them, which is why both lose the deep tier as scored.

The pick: Fable 5.2 low for the routine tier, the cheapest arm that won it. Fable 5.2 medium for the deep tier against the ranking, because it missed half as many real defects (2 of 12 against 4), and a missed defect merges while a false positive costs the PR's author a minute to answer. The margins are thin at three rounds and six states: every verdict except routine Fable 5.2 low flips if tool calls break ties.

### 2026-10-04: Sonnet 5.5 and Opus 5.5 at three efforts each

Seven arms against Fable 5.1 low. No Sonnet 5.5 setting earned a seat: at low and medium effort it passed every routine state that had a defect (9 of 9 missed). Opus 5.5 at medium and high missed fewer defects than Fable 5.1 low but raised more than twice the false positives. Pins unchanged.

### 2026-09-22 and 09-23: Opus 5.5, then best of three

A one-round trial first moved the routine tier to Opus 5.5 medium. The same trial rerun as best of three reversed it: Fable 5.1 low won the deep tier 4 states to 1 and the routine tier 3 to 1, because Opus 5.5 medium false-blocked clean PRs in five of its six clean deep reviews and five of its nine clean routine ones. Both tiers moved to Fable 5.1 low, with an Opus backup. A second project ran the same harness on its own PRs and agreed on both tiers. This trial is why the ones after it, until 2026-12-22, are best of three.

### 2026-09-02: after Fable 5.1 came out

The deep tier moved from Opus 4.8 to Fable 5.1 low, the arm that found the most confirmed defects at the lowest spend. The routine tier stayed on Sonnet 5.

## Day-to-day work: which model writes the code (2026-12-23)

The trials above pick the models that review. This one asked which model and effort should do the work in Claude Code sessions. **The pick is Opus 5.6 at high effort.** It is the maintainer's own default; Bindwright's setup does not set a session model for you.

**How it ran.** Six issues of this repo that a merged pull request had already closed (#1508, #1908, #1923, #1928, #1955 and #2037: four fixes to mods, a gate and a script, and two features). Each setting worked on each issue alone, in its own copy cut just before the fix, with no remote and no GitHub access, under the project's own rules and hooks. Afterwards every run's log was searched for text only the real fix holds, and no scored run had seen it.

**Two sets of instructions.** Each setting ran once with the instruction files as they were and once with a cleaned set, where a prompt audit had taken out or shortened rules written for older models.

**How it was scored,** in this order: tasks passed, then broken project rules, then points for correctness, scope and how clearly the final reply reads. A task passed when the repo's own checks passed and the real fix's tests did too, or, on the three issues where those tests expect names the issue never states, when the judges found every "Done when" line met. The rule for winning was written before the first run: a setting replaces the current one, Opus 5.5 at high, when it ranks above it at the same cost per finished task or less.

Round one ran all five settings. Round two ran the best three again:

| Setting | Instructions | Tasks passed | Counting unstated details as passes | Broken rules | Points of 15 | Cost per task |
|---|---|---|---|---|---|---|
| Opus 5.6 high | cleaned | 12 of 12 | 12 of 12 | 1 | 13.8 | $1.91 |
| Opus 5.6 high | as they were | 10 of 12 | 12 of 12 | 1 | 13.6 | $2.11 |
| Opus 5.6 medium | cleaned | 10 of 12 | 12 of 12 | 3 | 14.0 | $1.46 |
| Opus 5.6 medium | as they were | 10 of 12 | 11 of 12 | 5 | 13.6 | $1.33 |
| Sonnet 5.6 medium | cleaned | 9 of 12 | 10 of 12 | 3 | 14.0 | $0.49 |
| Sonnet 5.6 medium | as they were | 9 of 12 | 10 of 12 | 5 | 13.3 | $0.56 |
| Opus 5.5 high (old default) | as they were | 5 of 6 | 5 of 6 | 4 | 14.0 | $2.36 |
| Opus 5.5 high (old default) | cleaned | 4 of 6 | 5 of 6 | 3 | 13.5 | $2.32 |
| Fable 5.2 low | cleaned | 5 of 6 | 5 of 6 | 4 | 13.0 | $2.29 |
| Fable 5.2 low | as they were | 4 of 6 | 5 of 6 | 1 | 13.3 | $2.13 |

The fourth column also passes the runs that failed #1908 only on something the issue never mentions, such as how a very old git answers. That issue's merged test had a wrong stand-in for git, so every run was scored with a corrected one, which the real fix passes and the code before it fails.

**Why Opus 5.6 high.**

- Against Opus 5.5 high, the old default, it finishes more tasks, breaks fewer rules and costs less, so the rule replaces the old one.
- Against Opus 5.6 medium, Claude Code's own default for the model, the lead is smaller. With cleaned instructions both finish everything once unstated details count as passes, but medium broke three rules to high's one. High costs about 45 cents more a task, and the maintainer chose to pay that, since a broken rule is what a person then has to catch and correct.
- Sonnet 5.6 medium costs a quarter as much but failed one task in four, and half of those failures were the same skipped closing step: on #1508 it left out the re-bind this repo's rules ask for in three of four runs. Opus 5.6 never did. That is a poor trade for work done with nobody checking each step. A review has no such steps to leave out, which is why the same model still wins the routine review tier.
- The cleaned instructions did better on the winning setting: two more tasks passed, the same number of broken rules, and 10% cheaper.

**What these numbers cannot settle.** The trial ended early, on the maintainer's call, once the leader was clear. A third round had scored only #1955, where every setting passed except Sonnet 5.6 medium with cleaned instructions, and that round is not in the table. Six issues from one repo are a small sample, and the gap between Opus 5.6 high and medium could close with more. One judge, Opus 5.5 at high, scored both rounds of the table; a second, Fable 5.1, also scored round one. The chat apps (browser, desktop and phone) were not tested.

## Running it yourself

Run `/bindwright:review-trial` in your repo. It builds the cases from your own merged pull requests (a 🔴 review that a later commit fixed gives known findings; a pull request whose only review was 🟢 is the clean one), so it needs the CI reviews' history: a repo with a local review only has none to replay.

It asks your plan first and offers only the models that plan includes. Every review and judge runs as a session of your Claude Code, so the trial counts against your plan's usage limits; on Pro, Fable models bill paid usage credits, so a Fable candidate goes in only after you agree to that. Today's setting is always one of the candidates.

By default every candidate reviews by the trial's own short prompt. A candidate can instead take the prompt your CI review runs with, or a draft of it, so the trial measures what CI would do.

Start the trial from a session that has `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1` in its environment. Without it, Claude Code can give each reviewer an advisor, a second model it may ask for help, and a small candidate then gets credit for what the bigger one found.

Two sizes:

| Size | Pull requests | Rounds | Judges | Use it for |
|---|---|---|---|---|
| Light (default) | 4 | 1 | 1 | A first look, within a plan's normal week |
| Full | 6 or more | best of three | 2 | The repeats and judges described under Method, before changing a setting on a narrow win |

Before anything runs, a dry run shows how many reviews and judge runs the trial will start. Each review costs about as much usage as one CI review of that pull request on that model. Nothing starts without your yes, nothing is posted to GitHub, and the review settings change only on a yes at the end, in a pull request of their own.

The trial is a Claude Code workflow script that ships with Bindwright's helper (`workflows/review-trial.js`), next to the script that builds the cases (`hooks/review-trial-states.mjs`).
