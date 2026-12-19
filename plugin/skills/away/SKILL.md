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
  "rules": "<the rules below, word for word, as one string>"
}
```

The rules, which every session follows while the file exists:

> The user is away from the computer. Keep working on the tasks you already have that need no one at the computer, one at a time, to done. Work that needs the user (a decision, a sign-off, a visual check, a login) is held: say on its task and in its issue what it waits on. The Claude app shows each session's task list over Remote Control, its subjects and checkboxes only, so keep it current: mark a task in progress or completed the moment that changes, and start a held task's subject with "On hold:" until it moves again. New work found on the way is filed as an issue and held, not started. Run /close-session when every open task is done or held, after 3 work turns in a row that ended with no commit, merge or finished task, or when the usage limits ask you to wrap up. Never end a turn idle while work you can do remains, and never start more of it than the tasks you had. Questions for the user go in your last reply, where they read it on return.

Other sessions read this file while it exists: the session-facts mod names it on every facts line, so a session started during the absence, or after a compaction, still knows.

## 2. Tell every session

List the sessions with `ListAgents`. To each row that is a local `interactive` session, send with `SendMessage`:

> The user is leaving the computer (/bindwright:away at <HH:MM><, note: "<note>">). <the rules>. The rules stay in ~/.bindwright/away.json until the user returns.

Skip cloud and Remote Control rows of other computers. When no tool lists the sessions, say so in the reply: the flag file still reaches each session through its facts line.

## 3. Follow the rules here

This session follows the same rules from now on. End the reply with one line per session messaged, and whether a delivery notice said a session held or refused it.

## When the user is back

`/bindwright:back` ends away mode: it removes the file and reports what happened. A prompt typed at the computer while the file exists gets a reminder on the facts line to run it.
