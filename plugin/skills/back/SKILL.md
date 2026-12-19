---
name: back
description: End away mode when the user is back at the computer. Removes the away flag, tells the other sessions, and reports what happened while the user was out.
disable-model-invocation: true
---

# /bindwright:back

Ends what `/bindwright:away` started.

## 1. Read and remove the flag

Read `~/.bindwright/away.json` and keep its `since` and its `sessions` list. Then delete the file. When it is missing, say away mode was not on, and still give the report below from this session's own work, with no `since`: its Merged item lists only the pull requests this session merged and says the start of the absence is unknown.

## 2. Tell the other sessions

List the sessions with `ListAgents` and send each local `interactive` one: "The user is back at the computer (/bindwright:back at <HH:MM>). Away mode is over: work as usual, and bring up anything you held for them." Skip the rest, as `/bindwright:away` does. When no tool lists or messages the sessions, skip this step and say so in the report.

## 3. Report

One short report, newest first, in plain words:

- **Merged:** the pull requests this session merged since `since`, with their numbers and what each changed for the user, and for each repo this session worked in, the others `gh pr list --state merged --search "merged:>=<since>"` lists.
- **Held for you:** every task or issue waiting on the user, with the one thing each needs, so they can answer from here.
- **Sessions:** which of the listed sessions closed during the absence and which are still working, from `ListAgents` now against the file's `sessions` list (the ones `/bindwright:away` messaged); with no list, name the sessions running now and say the earlier ones are unknown; with no tool to list them, say which sessions closed is unknown.

End with the questions that wait on the user, one per line, last.
