# Tracker

The work state lives in GitHub issues, not in the repo. The repo holds the rules; the issues hold where each piece of work stands.

<!-- TOGGLE:tracker_board START -->
The board is `advanced.trackerProject` in `.bindwright/project.json`, written `"<owner>/<number>"`.
<!-- TOGGLE:tracker_board END -->
<!-- TOGGLE:tracker_board:off START -->
This project has no board (`advanced.trackerProject` is `null` in `.bindwright/project.json`): issues alone, with project status in a pinned issue (see Project status updates).
<!-- TOGGLE:github_actions START -->
To add a board, write it there as `"<owner>/<number>"` and run `/bindwright:update`, which brings in its commands.
<!-- TOGGLE:github_actions END -->
<!-- TOGGLE:tracker_board:off END -->

The issues live in this repo unless `advanced.trackerRepo` names another, written `"<owner>/<repo>"`: a private repo that keeps the work items apart from code that is public. Then every `gh issue` command below takes `--repo <that repo>`.
<!-- TOGGLE:tracker_board:off START -->
A public repo's issues are public, so a project with public code keeps its full-detail issues in a private `trackerRepo`.
<!-- TOGGLE:tracker_board:off END -->
<!-- TOGGLE:tracker_board START -->

## Board visibility

The board holds the project's full engineering details, so it stays private. Before every board read (the open items, the newest status update), check its visibility: `gh project view <number> --owner <owner> --format json --jq .public`. When it prints `true`, open the reply with a plain warning, before anything else: the board is public, so anyone, crawlers included, can read its fields, status updates and item notes. The fix is `gh project edit <number> --owner <owner> --visibility PRIVATE`; a clean public copy (`advanced.publicRoadmap`) is the safe way to show outsiders the plan. Warn on every read, since the board can be made public on GitHub at any time. A public repo's issues are public whatever the board's setting, so a project with public code keeps its full-detail issues in a private `trackerRepo`.
<!-- TOGGLE:tracker_board END -->

## Work items

Every piece of work has an issue. Work found during a session gets a new one at once, from `.github/ISSUE_TEMPLATE/work-item.md`, linked to its parent with a `Part of #N` line.

The issue body, not a comment thread, carries the state, so the latest state sits at the top of one page:

- `### Current state`: where the work stands, the next step, measurements and dead ends, newest first.
- When it grows long, older detail moves into the `Full history` block at the end of the body.
- An item on hold says so in a `Waits on:` line under its current state.

A PR body carries only its `Resolves #N` or `Part of #N` line (`Resolves <owner>/<repo>#N` when the issues live in a `trackerRepo`) and the usual What and Why. It never holds hand-off state.

## Issue status

GitHub issues can carry a status beyond open and closed: Backlog, Todo, In progress, In review, Done, Not planned and Duplicate. Not every repo has them, so list the repo's statuses first. An empty list means this section does not apply. A query that fails says nothing about the statuses: say what failed, as when the tracker is offline, and leave them as they are.

- When work on an issue starts, set it to In progress.
- GitHub moves an issue to Todo when someone is assigned. A PR into the default branch that links it (`Resolves #N`) moves it to In review while open and to Done when it merges; set nothing for those.
- A PR into any other branch links nothing, even with `Resolves #N`, since GitHub reads closing keywords only on the default branch. So set In review when the PR that resolves the issue opens, and Done when it merges, closing the issue if it is still open. A `Part of #N` PR moves its issue on neither path.
- An item that will not be done gets Not planned, and one that repeats another gets Duplicate with the other issue's id. Either status closes the issue with the matching reason, so no separate close is needed.
<!-- TOGGLE:tracker_board START -->
- The board's Status field follows the issue's status, and the other way round, wherever the field has an option of the same name, so set the issue's status, not the board field. Where it has none, as on a board with options of its own (Dropped where the issue says Not planned, say), also set the board field to the option that means the same: `gh project item-edit --project-id <board id> --id <item id> --field-id <field id> --single-select-option-id <option id>`. The board's owner and number are the two halves of `advanced.trackerProject`: `gh project view <board number> --owner <board owner> --format json --jq .id` prints the board id, `gh project field-list <board number> --owner <board owner> --format json` lists the Status field's id with each option's id, and the Open items read in § Commands gives each item's `id` beside its issue's `content.url`.
<!-- TOGGLE:tracker_board END -->

In both commands, `<owner>` and `<repo>` name the repo the issues live in: `advanced.trackerRepo` when it names one, otherwise this one.

| Job | Command |
|---|---|
| List the statuses | `gh api graphql -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){planningStatuses(first:20){nodes{id name}} issue(number:$n){id status{name}}}}' -f o=<owner> -f r=<repo> -F n=<issue>`: each status's id, and the issue's id and current status |
| Set a status | `gh api graphql -f query='mutation($i:ID!,$s:ID!){setIssueStatus(input:{issueId:$i,statusId:$s}){issue{status{name}}}}' -f i=<issue id> -f s=<status id>`; for Duplicate, add `duplicateIssueId:$d` to the input, `$d:ID!` to the arguments and `-f d=<the other issue's id>` |

## Project status updates

A status update says the project's state changed. It is not a session log. Post one only when:

1. A milestone, or a major arc of one, completes: health `COMPLETE`, with a short recap naming the issues and PRs, up to 150 words.
2. The health colour changes between `ON TRACK`, `AT RISK` and `OFF TRACK`.
3. The plan changes: a milestone goal is redefined, a date moves, or a direction call is made.

Most sessions post none. Shape, about 60 to 100 words:

```
## <headline> (<YYYY-MM-DD>)
- Health: <ON TRACK | AT RISK | OFF TRACK | COMPLETE>, <why: required for AT RISK and OFF TRACK>
- Plan: <what changed in the plan, or "unchanged">
```

The update's own status field matches its Health line. Root causes, file names and dead ends stay on the issues.

<!-- TOGGLE:roadmap START -->
## Roadmap

`ROADMAP.md` holds the plan: every milestone in delivery order, each with a rough size, a commitment level and a definition of done the running product shows, then the release gates. It never holds status; the issues do. When the two disagree on the order, the file is right.

- Each milestone has one parent issue with the milestone's name as its title (`M2 Saved carts`), and its work items are sub-issues of it: add `--parent <parent issue>` to the "New item" command, or run `gh issue edit <n> --parent <parent issue>` on an item that exists. When this `gh` has no `--parent`, the `Part of #N` line alone links it.
- Work on the first milestone that is not finished. The next one starts once that one's definition of done was seen in the running product; then close its parent issue. A finished milestone stays in the file.
- A bug, or work the current milestone turns out to need, goes into that milestone. A new idea does not: file its issue under the Parking parent issue, add its line under Parking in the file, and leave it there until the maintainer gives it a place in the line.
- A change of plan (a milestone added, moved, dropped or redefined) is the maintainer's call. Edit the file first, then bring the issues in step in the same session.
<!-- TOGGLE:tracker_board START -->
- The board's order follows the file: the first unfinished milestone's open items on top, then the next one's, Parking last. A new item goes in at the end of its milestone. Move one with `gh api graphql -f query='mutation($p:ID!,$i:ID!,$a:ID){updateProjectV2ItemPosition(input:{projectId:$p,itemId:$i,afterId:$a}){clientMutationId}}' -f p=<board id> -f i=<item id> -f a=<id of the item it goes under>`; leave out `-f a=` to put it first. `gh project view <number> --owner <owner> --format json --jq .id` prints the board id, and the Open items read in § Commands gives each item's `id`.
<!-- TOGGLE:tracker_board END -->

<!-- TOGGLE:roadmap END -->
<!-- TOGGLE:public_roadmap START -->
## Public roadmap

`advanced.publicRoadmap` in `.bindwright/project.json` names a public repo that mirrors chosen items of this roadmap for outsiders. `.github/scripts/public_roadmap.py` writes every public item from its private issue; nobody edits one by hand.

- An issue goes public only when its body has a `### Public summary` section, written for outsiders. That section becomes the public body under the same number, and the title goes with it. Every other issue stays private.
- GitHub never reuses an issue number, and the public side skips each private number below its newest item. So give an issue its summary before a later issue goes public; afterwards `check` reports it as unable to go public.
- The public text carries no brackets or angle brackets (they make links, images and HTML), no history, code, file paths, links, commit hashes, references to other repos, @mentions, branch or pull request references, identifiers, tuning constants, links to private issues, or wording about AI models and code review. The tool refuses such text, but its patterns are a safety net, not a review: write each summary for outsiders from scratch instead of pasting internal notes.
- The tool ends every body it writes with a hidden `<!-- public-roadmap -->` line and a `public-roadmap` label, and edits only issues that carry both. Only people with triage or write access can label an issue, so teammates share the mirror and other people's issues stay untouched; keep that label out of the public repo's issue templates, which would let anyone apply it. Anyone can open issues, pull requests and discussions in a public repo, though, and each takes a number: `check` reports a private item whose number is taken, which then needs a new issue.
- Deleting an issue's public summary withdraws it: the public item is blanked and closed.
- `.github/public-roadmap.json` holds the rest: `rename` maps internal names to public ones, `hidden` lists names that must never appear, `allowed` lists public words the checks would take for code or a path (such as `iOS` or `Node.js`), `project` is the public board's number (or `null` for none), and `fields` names the board fields copied from the private board.

At session close, after the issues are updated, run `python3 .github/scripts/public_roadmap.py check` (`python` on Windows). Fix what it lists in the public summaries, then run it with `push`. `push` refuses while `check` reports anything, and needs admin rights on the public repo: it deletes the placeholders that keep the numbers matched.

<!-- TOGGLE:public_roadmap END -->
## Commands

<!-- TOGGLE:tracker_board START -->
Board commands need the `project` scope: `gh auth refresh -s project` adds it. Write every body to a file first and pass it with `--body-file`, or `-F body=@<file>` for `gh api`.

| Job | Command |
|---|---|
| Open items | `gh project item-list <number> --owner <owner> --format json --limit 200`, in board order; when its `totalCount` is larger than the items it returned, run it again with a `--limit` above that count. Skip items whose `status` is `Done`, those whose `content.type` is not `Issue` (pull requests, drafts), those whose `content.repository` is not the tracker repo (`advanced.trackerRepo`, or this one when it is `null`: `gh repo view --json nameWithOwner -q .nameWithOwner`; a board can span repos, and the commands below act on that one), and issues the read below shows closed |
| Read an item | `gh issue view <n> --json title,state,body,labels` |
| Update its state | `gh issue edit <n> --body-file <file>` |
| New item | `gh issue create --assignee @me --title <title> --body-file <file>`, then `gh project item-add <number> --owner <owner> --url <issue url>` |
| Newest status update | `gh api graphql -f query='query($o:String!,$n:Int!){repositoryOwner(login:$o){... on ProjectV2Owner{projectV2(number:$n){id statusUpdates(first:1,orderBy:{field:CREATED_AT,direction:DESC}){nodes{createdAt status body}}}}}}' -f o=<owner> -F n=<number>`; the order must be explicit, since `last:1` without it returns the oldest |
| Post a status update | The query above gives the board's `id`; then `gh api graphql -f query='mutation($p:ID!,$s:ProjectV2StatusUpdateStatus!,$b:String!){createProjectV2StatusUpdate(input:{projectId:$p,status:$s,body:$b}){statusUpdate{id}}}' -f p=<id> -f s=<ON_TRACK, AT_RISK, OFF_TRACK or COMPLETE> -F b=@<file>` |
<!-- TOGGLE:tracker_board END -->
<!-- TOGGLE:tracker_board:off START -->
Write every body to a file first and pass it with `--body-file`.

| Job | Command |
|---|---|
| Open items | `gh issue list --state open --assignee @me --limit 1000` (without `--limit` it stops at 30); when it returns exactly 1000, run it again with a higher `--limit` |
| Read an item | `gh issue view <n> --json title,state,body,labels` |
| Update its state | `gh issue edit <n> --body-file <file>` |
| New item | `gh issue create --assignee @me --title <title> --body-file <file>`; the `--assignee @me` is what lets the open-items list find it |
| Newest status update | The newest comment on the pinned `Project status` issue |
| Post a status update | `gh issue comment <status issue> --body-file <file>`; create and pin the issue (`gh issue pin`) the first time |
<!-- TOGGLE:tracker_board:off END -->


Offline or signed out, say the tracker cannot be read and plan from git alone. At close, write what could not be posted (each issue's new current state, any status update) to `.bindwright/pending-tracker.md`, and the first time add that path to the file `git rev-parse --git-path info/exclude` prints, so no commit picks it up; the next `/start-session` posts it once the tracker answers, then deletes the file.
