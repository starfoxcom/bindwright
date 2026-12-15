"""PreToolUse hook, this repo's own: refuse a git or GitHub write whose text the `No AI attribution`
check would refuse for a character outside English text, common symbols and emoji.

The check fails a PR whose title, body or commit message uses such a character, but only after the
push, which costs a fix, a push and a review round. This hook reads what the attribution guard
beside it reads, the command text of a git or gh write and every message or body file it names, by
loading that guard and running its own flow, and checks each text against the rule in
`.github/scripts/attribution_chars.py`, the file the workflow reads. The guard's other refusals stay
its own: this copy refuses only the characters.
Not a template: `_core/` has no copy, and no other project gets it, since only this repo's check
refuses these characters.
"""

import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))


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


def main():
    sys.dont_write_bytecode = True
    chars = load("attribution_chars", os.path.join(ROOT, ".github", "scripts", "attribution_chars.py"))
    guard = load("attribution_guard", os.path.join(HERE, "no-ai-attribution.py"))

    def scan_text(text, where):
        odd = chars.first_foreign(guard.strip_paths(text))
        if odd:
            refuse(chars.refusal(where, odd))

    guard.scan_text = scan_text
    guard.deny = lambda reason: sys.exit(0)
    guard.main()


if __name__ == "__main__":
    main()
