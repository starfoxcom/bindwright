r"""Stop hook for cloud sessions: a turn ends only once the project's checks pass.

Cloud sessions set CLAUDE_CODE_REMOTE to true, and only those run the checks; a local session
has its own pre-commit gate and ends its turn at once. The checks are the commands listed under
"commands" in `.claude/stop-checks.json`, run in order from the project folder. The turn ends when:

- every check passes (the try counter is cleared),
- there is no config, or it holds no usable command,
- three attempts have failed in a row: the hook stops asking and clears the counter, so the
  next turn starts with three fresh tries.

Otherwise the first failing command's name, exit code and last lines of output go back to the
session on stderr with exit 2, and the session fixes them before it ends the turn. Each failed
attempt adds one to the try counter, kept per session in the repo's git folder. The counter is
the loop guard, so a stop the hook itself caused (`stop_hook_active`) is checked like any other.

Any unexpected error ends the turn: a hook must never trap a session.
"""

import json
import os
import re
import signal
import subprocess
import sys

CLOUD_VARIABLE = "CLAUDE_CODE_REMOTE"
PROJECT_VARIABLE = "CLAUDE_PROJECT_DIR"
CONFIG = os.path.join(".claude", "stop-checks.json")
PLACEHOLDER = re.compile(r"\{\{[A-Z0-9_]+\}\}")
UNSAFE_ID_CHARS = re.compile(r"[^A-Za-z0-9_-]")
COUNTER_FOLDER = "stop-checks"
MAX_TRIES = 3
COMMAND_SECONDS = 600
GIT_SECONDS = 30
TAIL_LINES = 40


def project_dir(event):
    """The project folder: CLAUDE_PROJECT_DIR, else the folder the session reports."""
    return os.environ.get(PROJECT_VARIABLE) or event.get("cwd") or os.getcwd()


def usable_commands(folder):
    """The config's commands that are non-empty and hold no unfilled placeholder; empty when the
    config is missing or does not parse."""
    try:
        with open(os.path.join(folder, CONFIG), encoding="utf-8") as handle:
            config = json.load(handle)
    except (OSError, ValueError):
        return []
    commands = config.get("commands") if isinstance(config, dict) else None
    if not isinstance(commands, list):
        return []
    return [command for command in commands
            if isinstance(command, str) and command.strip() and not PLACEHOLDER.search(command)]


def counter_path(folder, session_id):
    """The session's try counter file in the repo's git folder, or None outside a repo."""
    try:
        done = subprocess.run(["git", "rev-parse", "--git-dir"], cwd=folder, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=GIT_SECONDS)
    except (OSError, subprocess.SubprocessError):
        return None
    if done.returncode != 0:
        return None
    git_dir = done.stdout.decode("utf-8", "replace").strip()
    name = UNSAFE_ID_CHARS.sub("", session_id) or "session"
    return os.path.join(folder, git_dir, COUNTER_FOLDER, name + ".json")


def read_tries(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return int(json.load(handle)["tries"])
    except (OSError, ValueError, KeyError, TypeError):
        return 0


def write_tries(path, tries):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump({"tries": tries}, handle)


def clear_tries(path):
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


def last_lines(output):
    """The last TAIL_LINES lines of a command's output bytes, decoded."""
    text = output.decode("utf-8", "replace") if output else ""
    return "\n".join(text.splitlines()[-TAIL_LINES:])


def stop_tree(process):
    """Kills a timed-out command with what it started: its process group where there is one."""
    try:
        if os.name == "nt":
            process.kill()
        else:
            os.killpg(process.pid, signal.SIGKILL)
    except OSError:
        pass


def run_command(command, folder):
    """(exit code, output) of a command run through the shell; the code is None on a timeout."""
    process = subprocess.Popen(command, shell=True, cwd=folder, stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                               start_new_session=os.name != "nt")
    try:
        output, _ = process.communicate(timeout=COMMAND_SECONDS)
    except subprocess.TimeoutExpired as expired:
        # No second wait for the output: a child still holding the pipe would outlast the hook.
        stop_tree(process)
        return None, expired.output
    return process.returncode, output


def first_failure(commands, folder):
    """(command, exit code, output) of the first command that does not exit 0, or None."""
    for command in commands:
        code, output = run_command(command, folder)
        if code != 0:
            return command, code, output
    return None


def failure_text(command, code, output):
    status = "timed out" if code is None else "exited with code %d" % code
    return ("Stop check failed: `%s` %s. Its output's last lines:\n%s\n"
            "Fix it before ending the turn.\n" % (command, status, last_lines(output)))


def say(text):
    """Writes to stderr as UTF-8, whatever the console's code page is."""
    sys.stderr.buffer.write(text.encode("utf-8", "replace"))
    sys.stderr.flush()


def stop(event):
    """The exit code that ends the turn: 2 to send the session back to fix a failure, else 0."""
    if os.environ.get(CLOUD_VARIABLE) != "true":
        return 0
    folder = project_dir(event)
    commands = usable_commands(folder)
    if not commands:
        return 0
    counter = counter_path(folder, str(event.get("session_id") or ""))
    if counter is None:
        return 0
    tries = read_tries(counter)
    if tries >= MAX_TRIES:
        clear_tries(counter)
        say("Stop checks still fail; the hook stopped asking after %d tries, so the turn ends.\n"
            % MAX_TRIES)
        return 0
    failure = first_failure(commands, folder)
    if failure is None:
        clear_tries(counter)
        return 0
    write_tries(counter, tries + 1)
    say(failure_text(*failure))
    return 2


def main():
    try:
        return stop(json.loads(sys.stdin.buffer.read().decode("utf-8", "replace")))
    except Exception:  # a failing hook must never trap the session
        return 0


if __name__ == "__main__":
    sys.exit(main())
