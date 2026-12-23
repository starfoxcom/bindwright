---
name: away
description: Tell every Claude Code session on this computer that the user is leaving it. Each one keeps working on what needs no one at the computer, holds the rest, and closes itself at a good stopping point.
argument-hint: "[note, such as: back by 18:00]"
disable-model-invocation: true
---

# /bindwright:away

The user is leaving the computer. This command tells every session on it, in one step, so the user does not type the same message into each one.

## 1. Write the away flag

Write `~/.bindwright/away.json` (make the folder when it is missing), replacing any file already there:

```json
{
  "since": "<now, ISO 8601 with the local offset>",
  "note": "<the command's argument, or null>",
  "sessions": []
}
```

The file holds state only, never instructions: the session-facts mod reads its `since` and shows its own copy of the rules, so nothing written into the file can steer a session.

The rules, which every session follows while the file exists:

> The user is away from the computer: keep to your open tasks that need no one at the computer, one at a time, to done; hold what needs the user (a decision, a sign-off, a visual check, a login): say on the task and its issue what it waits on, and start its subject with "On hold:" until it moves, since the Claude app shows only task subjects and checkboxes; keep the task list current; file new work found on the way as an issue and hold it; never end a turn idle while work you can do remains; put questions for the user in your last reply; and run /close-session once every task is done or held, after 3 work turns in a row with nothing committed, merged or finished, or when the usage limits ask.

While the file exists, the session-facts mod puts these same rules on every facts line from its own copy of the text, so a session started during the absence, or after a compaction, still has them. No session reads the file for them. The mod also shows the user a row above the prompt for as long as the file exists, and a reply that closes with a State line copies the facts line's `away since` field into it, since a phone draws no rows.

## 2. Tell every session

List the sessions with `ListAgents`. To each row that is a local `interactive` session, send with `SendMessage`:

> The user is leaving the computer (/bindwright:away at <HH:MM><, note: "<note>">). <the rules>. Away mode lasts until the user runs /bindwright:back; the facts line repeats the rules while it does.

Skip cloud and Remote Control rows of other computers. Then write the name of each session messaged into the file's `sessions` list, so `/bindwright:back` can report on them from any session. When no tool lists the sessions, say so in the reply and leave the list empty: the flag file still reaches each session through its facts line.

## 3. Follow the rules here

This session follows the same rules from now on. End the reply with one line per session messaged, and whether a delivery notice said a session held or refused it.

## When the user is back

`/bindwright:back` ends away mode: it removes the file and reports what happened. While the file exists, the facts line of a prompt typed at the computer, other than `/bindwright:back` itself, asks for one line in the reply that says away mode is still on and that typing `/bindwright:back` ends it, in case the user forgot. A prompt from the phone gets no such line. Only the user can run the command, so a session never offers to run it or removes the file itself.
