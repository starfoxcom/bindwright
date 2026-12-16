"""PreToolUse hook, this repo's own: refuse a commit message or PR title or body that the
`No AI attribution` check would refuse for a character outside English text, common symbols and
emoji.

The check fails a PR for such a character, but only after the push, which costs a fix, a push and
a review round. The check reads commit messages and the PR's title and body, so this hook reads
exactly those: the message of `git commit` and `git merge` (`-m`, `--message` and the files `-F`,
`--file` and `--template` name), and the title and body of `gh pr create` and `gh pr edit`
(`--title`, `--body` and the file `--body-file` names). Every other text, the rest of the command
included, is the check's to ignore and this hook's too. It reads a command with the attribution
guard's own parser, and a command that parser cannot read passes: the guard beside it refuses
what it cannot read, and the check still runs after the push. The rule lives in
`.github/scripts/attribution_chars.py`.
Not a template: `_core/` has no copy, and no other project gets it, since only this repo's check
refuses these characters.
"""

import importlib.util
import json
import os
import re
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
GIT_MESSAGE_WRITES = {"commit", "merge"}
GH_MESSAGE_WRITES = {"create", "edit"}
GIT_MESSAGE_FLAGS = {"-m", "--message"}
GH_MESSAGE_FLAGS = {"-t", "--title", "-b", "--body"}
GH_FILE_FLAGS = {"-F", "--body-file"}


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def refuse(reason):
    sys.stdout.write(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse", "permissionDecision": "deny",
            "permissionDecisionReason": "BLOCKED (attribution characters): " + reason
                + ". The No AI attribution check refuses it after the push; write it in English "
                  "(an accent written as the plain letter) and run the command again.",
        }
    }))
    sys.exit(0)


def attached(text, flags):
    """The value written onto a short flag in `flags` (`-mfix`, `-tTitle`), or None."""
    if text.startswith("--") or len(text) <= 2 or text[:2] not in flags:
        return None
    return text[2:]


def messages(words, files):
    """(message texts, message files) of one command the check reads, or ([], []) for any other."""
    name = files.program(words)
    if name == "git":
        i = files.git_subcommand(words)[0]
        if i >= len(words) or files.text_of(words[i]) not in GIT_MESSAGE_WRITES:
            return [], []
        letters = files.git_value_letters(words)
        pairs = files.flag_values(words[i:], files.ATTACHED, files.GIT_MESSAGE_FLAGS, value_letters=letters)
        # `-am msg`: switches, then -m, as the guard reads a git cluster.
        cluster = re.compile(r"-(?:(?![m%s])[a-z])*m" % letters)
        flags, found = GIT_MESSAGE_FLAGS, files.git_files(words)
    elif name == "gh" and [files.text_of(w) for w in words[1:2]] == ["pr"] \
            and len(words) > 2 and files.text_of(words[2]) in GH_MESSAGE_WRITES:
        pairs = files.flag_values(words, files.ATTACHED, files.GH_MESSAGE_FLAGS)
        flags, cluster = GH_MESSAGE_FLAGS, None
        found = files.body_files(words, GH_FILE_FLAGS, files.GH_MESSAGE_FLAGS, "@")
    else:
        return [], []
    texts = []
    for flag, value in pairs:
        text = files.text_of(flag)
        if text in flags or (cluster is not None and cluster.fullmatch(text)):
            texts.append(files.text_of(value) if value is not None else "")
        elif attached(text, flags) is not None:
            texts.append(attached(text, flags))
    return texts, found


def main():
    sys.dont_write_bytecode = True
    chars = load("attribution_chars", os.path.join(ROOT, ".github", "scripts", "attribution_chars.py"))
    guard = load("attribution_guard", os.path.join(HERE, "no-ai-attribution.py"))
    try:
        data = json.loads(sys.stdin.buffer.read().decode("utf-8-sig"))
        cmd, cwd = data["tool_input"]["command"], data.get("cwd") or os.getcwd()
    except Exception:
        sys.exit(0)
    if not isinstance(cmd, str) or not guard.routes_in(cmd)[0]:
        sys.exit(0)
    guard.deny = lambda reason: sys.exit(0)  # what the parser cannot read is the guard's to refuse
    parse, with_nested, _, _ = guard.readers(True)
    files = sys.modules["no_ai_attribution.files"]
    shell = "powershell" if data.get("tool_name") == "PowerShell" else "bash"
    deadline = time.monotonic() + guard.ALL_PARSES_SECONDS
    parsed, assignments, problem = parse(cmd, shell, cwd, deadline)
    if problem:
        sys.exit(0)
    groups, _, problem = with_nested(parsed, assignments, shell, cwd, deadline, [])
    if problem:
        sys.exit(0)
    for commands, placing, group_shell in groups:
        places = files.folder_places(placing, cwd)
        for words in commands:
            texts, named = messages(words, files)
            for text in texts:
                odd = chars.first_foreign(text)
                if odd:
                    refuse(chars.refusal("the message", odd))
            for value in named:
                for path, error in (files.resolve(value, places) if value != "-" else ()):
                    if error:
                        continue
                    try:
                        text = open(path, encoding="utf-8-sig", errors="replace").read()
                    except OSError:
                        continue
                    odd = chars.first_foreign(text)
                    if odd:
                        refuse(chars.refusal(f"file {path}", odd))
    sys.exit(0)


if __name__ == "__main__":
    main()
