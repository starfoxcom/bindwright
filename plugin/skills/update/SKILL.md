---
name: update
description: Bring a repo set up with /bindwright:setup up to today's Bindwright templates. Rebuilds the files from the saved answers and merges each one with the repo's own edits, stopping on any real clash.
disable-model-invocation: true
---

# /bindwright:update

This skill rebuilds the repo's Bindwright files from the answers saved at setup, with today's templates, and merges each one three ways: the file as the last setup or update wrote it, the repo's copy, and the new text. Edits the repo made survive; a file where both sides changed the same lines is left alone for the user to settle. The update itself stays uncommitted until the user asks. The only other commit is the helper pin's, after the user's yes to landing it (step 2, or step 8 after a no there).

The eight steps below run in order. Six of them live in a file of their own beside this one, short enough to come back whole from one read. Right before such a step, read its file to the last line, and do what it says before you go on. Read it again when the conversation was compacted since: a summary keeps no step word for word. Where a step points at another one ("as in step 3", "the test of step 2"), read that step's file too before you act on the part it names, unless you read it since the last compaction. That holds as well when this run leaves the other step out or has not reached it: then use only the part named.

In those files `<plugin>` stands for this plugin's own folder, `${CLAUDE_PLUGIN_ROOT}`, two folders above this file's. Setup's file, `${CLAUDE_PLUGIN_ROOT}/skills/setup/SKILL.md`, is too long for one read, so where a step points at a part of it, find that part's heading there and read that part alone, to its last line.

## 1. Check the repo

What this run is for, whether the repo and its branch can take an update now, and what has to be settled first. Read `${CLAUDE_PLUGIN_ROOT}/skills/update/check-repo.md` and follow it.

## 2. Run the update

Bring the plugins, the helper and its pin current, put the run on its own branch, run the merge and read what it printed. Read `${CLAUDE_PLUGIN_ROOT}/skills/update/run-update.md` and follow it.

## 3. Settle what was staged

Go through each file the merge could not settle alone, and check that the reviews still run on what the user chose. Read `${CLAUDE_PLUGIN_ROOT}/skills/update/settle-staged.md` and follow it.

## 4. Fill and check the new text

Fill the placeholders in new text, and fit the new rules to what this project holds. Read `${CLAUDE_PLUGIN_ROOT}/skills/update/fill-and-check.md` and follow it.

## 5. Offer the removals

Offer to delete what the templates no longer ship, and bring this computer's own parts current. Read `${CLAUDE_PLUGIN_ROOT}/skills/update/offer-removals.md` and follow it.

## 6. Skill contracts

When the skill-check mod is installed and `python "<helper>/engine/home.py" project-mods <repo root>` does not list it as off here, run `python "<helper>/engine/home.py" skill-contracts <repo root>`. It builds this project's contracts from the template's example file and the answers in `.bindwright/project.json`, merges them into this repo folder's key in `skill-contracts.json`, and prints the `file`, the `key`, the `steps` it offers, the key's `current` steps (`null` when it has none), a `case` and the `conflicts`. The key's `"_base"` entry holds the template's steps it last settled on and `"_offered"` the steps a no turned down; skill-check reads neither, since it looks a contract up by skill name. The merge lines steps up by their `id`: a field the project changed keeps its value while the template leaves that field alone, so a project that names its own hand-off file keeps it, and the template's changes to other fields still arrive. Each entry in `conflicts` names a `skill`, a `step` id and a `field` that both the project and the template changed, offered with the template's value; a `field` of `null` is a whole step one side dropped and the other changed.

- `same` or `declined`: leave the key as it is.
- `missing`, `merged` or `differs`: show what changes between `current` and `steps`, name each conflict in plain words, and ask. On a yes, run the same command with `accept`, which writes the offered steps as the key. On a no, run it with `decline`, which keeps the key's own steps, so later runs ask again only once the template's steps change. Both keep every other key in the file.

## 7. Review counts

When Node is there and `node "<helper>/hooks/counts.mjs" status` shows `"share": true` with no entry for this repo root, this repo was set up before sharing was turned on. Ask setup's "What kind of project is this?" question (`${CLAUDE_PLUGIN_ROOT}/skills/setup/SKILL.md`, step 3) with its "leave this project out" option, and its batch question when the history check calls for it, and save the answers the same way.

When the status shows `"share": true` and an entry for this repo root whose `kind` is `other` with no `label`, the kind was saved before setup offered its longer list of kinds and its help for other, since that help always ends in a listed kind or a saved label. Say the list has grown, then run setup's steps for an answer of other (`${CLAUDE_PLUGIN_ROOT}/skills/setup/SKILL.md`, step 3, from "When the answer is other"), with "leave this project out" offered too, and save the answer the same way. A kind other than `other`, or `other` with a label, is the person's settled answer: leave it.

When the status shows `"share": true` and an entry for this repo root whose `kind` is set, the counts go out after each merge, by the step in `.claude/rules/git.md` § Merging that runs `counts.mjs send`, and at `/start-session`. When `advanced.codeHost` in `.bindwright/project.json` is not `"local"` (a local project merges nothing), `.bindwright/owned` lists `.claude/rules/git.md` and no file in `.claude/rules/` names `counts.mjs`, the repo's own git rules lack that step, so its counts go out only when a session starts fresh, and a long session sends none. Say so, show the bullet from `<helper>/_core/project-template/.claude/rules/git.md` § Merging that starts "Then, when Bindwright's helper is installed", and add it after the repo's own merge steps on a yes.

## 8. Finish

Say what changed and what is left to do, and open the pull requests in the right order when the user asks for them. Read `${CLAUDE_PLUGIN_ROOT}/skills/update/finish.md` and follow it.
