"""Tests for the private-words guard, run as the hook process Claude Code starts it.

The process tests seed the visibility cache for the repos they name and send HTTPS through a dead
proxy, so no test reaches GitHub. The shell parser is the repo's own helper, named by
BINDWRIGHT_HELPER. The mapping tests load the hook in process and replace its one request function
with a fake. Run from the repo root: python tools/test_guard_private_words.py
"""

import importlib.util
import itertools
import json
import os
import random
import re
import shutil
import subprocess
import sys
import time
import unittest
import unittest.mock
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from temp_folder import temp_folder  # noqa: E402

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOOK = os.path.join(REPO, "_core", "global-template", "hooks", "private-words.py")
HELPER = os.path.join(REPO, "helper")
WORD = "quillmoor"
ORIGIN = "https://github.com/o/public-tool.git"
DEAD_PROXY = "http://127.0.0.1:9"
SEEDS = {"o/public-tool": "public", "o/private-tool": "hidden", "o/no-such-repo": "hidden",
         "quillmoor/private-tool": "hidden", "o/public-tool.git": "hidden", "o/public-tool.": "hidden"}
LISTING = (
    '  - tabId 11: "Issues - o/public-tool" ("https://github.com/o/public-tool/issues")\n'
    '  - tabId 22: "Repo "x" (y)" ("https://github.com/o/private-tool")\n'
    '  - tabId 33: "Docs" ("https://example.com/docs")\n')


def write(path, data):
    """Writes text or bytes to path, making its folder."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(data.encode("utf-8") if isinstance(data, str) else data)


def load_hook():
    """The hook loaded in process, its modules fresh and as attributes; its main does not run."""
    for name in [name for name in sys.modules if name.split(".")[0] == "private_words"]:
        del sys.modules[name]
    spec = importlib.util.spec_from_file_location("private_words_hook", HOOK)
    hook = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(hook)
    hook.load_judge()
    for name in ("repos", "writes", "plans"):
        setattr(hook, name, sys.modules["private_words." + name])
    return hook


def bash_path(path):
    """The path as a Git Bash command names it on Windows (/c/x for C:/x), and as it is elsewhere."""
    if os.name != "nt":
        return path
    drive, rest = os.path.splitdrive(path)
    return "/" + drive[0].lower() + rest.replace("\\", "/")


PRIVATE_ISSUE = "https://github.com/o/private-tool/issues/5"


class GuardCase(unittest.TestCase):
    """A repo with a public origin and a home holding the word list; the public check is seeded."""

    def setUp(self):
        root = temp_folder(self)
        self.home = os.path.join(root, "home")
        self.repo = os.path.join(root, "repo")
        os.makedirs(self.home)
        os.makedirs(self.repo)
        self.git("init", "-q", self.repo)
        self.git("-C", self.repo, "remote", "add", "origin", ORIGIN)
        write(os.path.join(self.repo, "msg.md"), f"Notes on {WORD}.\n")
        write(os.path.join(self.repo, "body.md"), "Clean body.\n")
        write(os.path.join(self.repo, "pkg", "body.md"), f"Dirty {WORD}.\n")
        write(os.path.join(self.repo, "quillmoor", "clean.md"), "Plain notes.\n")
        write(os.path.join(self.repo, "file.txt"), f"{WORD}\n")
        write(os.path.join(self.home, "notes.md"), f"Home {WORD}.\n")
        self.set_words(f"{WORD}\n")
        now = time.time()
        write(self.cache_path(), json.dumps(
            {key: {"visibility": state, "at": now} for key, state in SEEDS.items()}))

    @staticmethod
    def git(*args):
        subprocess.run(["git", *args], check=True, capture_output=True)

    def list_path(self):
        return os.path.join(self.home, ".bindwright", "private-words.txt")

    def cache_path(self):
        return os.path.join(self.home, ".bindwright", "private-words", "visibility.json")

    def set_words(self, data):
        write(self.list_path(), data)

    def run_hook(self, stdin, helper=HELPER):
        """Runs the hook with stdin bytes and returns the finished process."""
        env = dict(os.environ)
        for key in list(env):
            if key.lower() in ("http_proxy", "https_proxy", "no_proxy"):
                del env[key]
        env.update(HOME=self.home, USERPROFILE=self.home, HTTPS_PROXY=DEAD_PROXY,
                   HTTP_PROXY=DEAD_PROXY, NO_PROXY="", BINDWRIGHT_HELPER=helper)
        return subprocess.run([sys.executable, HOOK], input=stdin, capture_output=True,
                              env=env, cwd=self.repo, timeout=60, check=False)

    def refused(self, event, helper=HELPER):
        """The reason the hook gives for event, or None when it lets the call run."""
        done = self.run_hook(json.dumps(event).encode("utf-8"), helper)
        self.assertEqual(done.returncode, 0, done.stderr.decode("utf-8", "replace"))
        if not done.stdout:
            return None
        decision = json.loads(done.stdout.decode("utf-8"))["hookSpecificOutput"]
        self.assertEqual(decision["permissionDecision"], "deny")
        return decision["permissionDecisionReason"]

    def shell(self, command, tool="Bash"):
        return {"hook_event_name": "PreToolUse", "tool_name": tool, "session_id": "s1",
                "tool_input": {"command": command}, "cwd": self.repo}


class ShellWrites(GuardCase):
    """Shell writes: refused when they publish a listed word to a public repo, passed otherwise."""

    def refused_rows(self):
        """(name, tool, command) of writes that publish the word to a public repo."""
        msg = os.path.join(self.repo, "msg.md")
        return (
            ("inline body", "Bash", f'gh pr create --title t --body "uses {WORD}" -R o/public-tool'),
            ("body file", "Bash", "gh pr create -R o/public-tool --body-file msg.md"),
            ("notes file", "Bash", "gh release create v1 -R o/public-tool --notes-file msg.md"),
            ("command substitution", "Bash", 'gh pr create -R o/public-tool --body "$(cat msg.md)"'),
            ("absolute quoted body file", "Bash", f'gh issue comment 5 -R o/public-tool --body-file "{msg}"'),
            ("repo as a url", "Bash", f"gh pr create -R https://github.com/o/public-tool --body {WORD}"),
            ("repo with equals", "Bash", f"gh pr create --repo=o/public-tool --body {WORD}"),
            ("GH_REPO in front", "Bash", f"GH_REPO=o/public-tool gh pr create --body {WORD}"),
            ("git commit on origin", "Bash", f"git commit -m {WORD}"),
            ("git commit file", "Bash", "git commit -F msg.md"),
            ("git commit -am", "Bash", f"git commit -am {WORD}"),
            ("git commit -aF file", "Bash", "git commit -aF file.txt"),
            ("git commit with a config option", "Bash", f'git -c user.name="A B" commit -m {WORD}'),
            ("git tag", "Bash", f"git tag -a v1 -m {WORD}"),
            ("git notes add", "Bash", f"git notes add -m {WORD}"),
            ("git tag file", "Bash", "git tag -a v1 -F msg.md"),
            ("message joined to -m", "Bash", f'git commit -m"{WORD} fix"'),
            ("message joined to -am", "Bash", f"git commit -am{WORD}"),
            ("body joined to -b", "Bash", f"gh pr create -b{WORD}"),
            ("git notes file", "Bash", "git notes add -F msg.md"),
            ("gh issue create on origin", "Bash", f"gh issue create --title t --body {WORD}"),
            ("gh api field", "Bash", f"gh api repos/o/public-tool/issues -f body={WORD}"),
            ("gh api quoted field", "Bash", f'gh api repos/o/public-tool/issues -F "body=see {WORD}"'),
            ("gh api file field", "Bash", "gh api repos/o/public-tool/issues -F body=@msg.md"),
            ("gh api slash value", "Bash", f'gh api -f "body=/{WORD} fix" repos/o/public-tool/issues'),
            ("gh api method and input", "Bash", "gh api --method POST repos/o/public-tool/issues --input msg.md"),
            ("gh api over two lines", "Bash", f"gh api \\\n  repos/o/public-tool/issues \\\n  -f body={WORD}"),
            ("PowerShell body file", "PowerShell", "gh issue create --repo o/public-tool --body-file msg.md"),
            ("PowerShell gh body", "PowerShell", f"gh pr create -R o/public-tool --body '{WORD}'"),
            ("cd into the repo", "Bash", f'cd "{self.repo}" && git commit -m {WORD}'),
            ("git -C the repo", "Bash", f'git -C "{self.repo}" commit -m {WORD}'),
            ("message starting with a path", "Bash", f'git commit -m "/{WORD} fix"'),
            ("--body value starting with a dot path", "Bash", f'gh pr create -R o/public-tool --body "./{WORD} x"'),
            ("--body= value starting with a path", "Bash", f'gh pr create -R o/public-tool --body="/{WORD}"'),
            ("unquoted value after a flag", "Bash", f"git commit -m /{WORD}"),
            ("path inside a message", "Bash", f'git commit -m "see P:/Repos/{WORD}"'),
            ("ls then gh pr create", "Bash", f"ls -R src && gh pr create --body {WORD}"),
            ("cp then gh pr create", "Bash", f"cp -R ../lib . && gh pr create --body {WORD}"),
            ("git -C elsewhere then commit", "Bash", f"git -C ../private-repo status && git commit -m {WORD}"),
            ("gh write then api to a private repo", "Bash",
             f"gh pr create --body {WORD} && gh api repos/o/private-tool/issues -f title=x"),
            ("issue comment on a public URL", "Bash",
             f"gh issue comment https://github.com/o/public-tool/issues/5 --body {WORD}"),
            ("cd to a home folder that is not there", "Bash", f"cd ~/tool && git commit -m {WORD}"),
            ("body file in the home folder", "Bash", "gh pr create -R o/public-tool --body-file ~/notes.md"),
            ("cd then a folder body file", "Bash", "cd pkg && gh pr create -R o/public-tool --body-file body.md"),
            ("git commit -F from stdin", "Bash", f"git commit -F - <<'EOF'\n{WORD}\nEOF"),
            ("stdin message beside a file named like part of the word", "Bash",
             f"git commit -F - {WORD[:5]} <<'EOF'\n{WORD}\nEOF"),
            ("clean body file the same command rewrites", "Bash",
             f"echo {WORD} > {WORD}/clean.md && gh pr create --body-file {WORD}/clean.md"),
            ("body written by the same command", "Bash",
             f"echo {WORD} > msg2.md && gh pr create -R o/public-tool --body-file msg2.md"),
            ("heredoc message", "Bash",
             f"gh pr create -R o/public-tool --body \"$(cat <<'EOF'\nsee /srv/{WORD}/app\nEOF\n)\""),
            ("label of a release file", "Bash", f'gh release upload v1 "app.zip#{WORD} build" -R o/public-tool'),
            ("body that starts like an option", "Bash", f'gh pr comment 5 --body "-Removed {WORD} support"'),
            ("title that starts like an option", "Bash",
             f'gh issue create -R o/public-tool -t "-Refactored {WORD}" -b clean'),
            ("body that is an option, before the repo", "Bash",
             f'gh pr create --body -b -R o/public-tool --title {WORD}'),
            ("notes joined to -n that start like a repo", "Bash",
             f'gh release create v1 -R o/public-tool -n"Rebuilt for {WORD}"'),
            ("body after a joined title that ends like a repo option", "Bash",
             f'gh issue create -R o/public-tool -tOCR -b"{WORD} scans fail"'),
            ("project joined to -p that starts like a repo", "Bash",
             f'gh pr create -R o/public-tool -t clean -b clean -p"Roadmap {WORD}"'),
            ("repo joined to a switch", "Bash", f"gh pr create -dRo/public-tool -t clean -b {WORD}"),
            ("branch of an issue", "Bash", f"gh issue develop 5 --name {WORD}-fix"),
            ("branch of an issue given by its address in another repo", "Bash",
             f"gh issue develop {PRIVATE_ISSUE} --branch-repo o/public-tool --name {WORD}-fix"),
            ("branch of an issue in another repo", "Bash",
             f"gh issue develop 5 -R o/private-tool --branch-repo o/public-tool --name {WORD}-fix"),
            ("cd from a run-time folder", "Bash", f'cd "$DIR" && git commit -m {WORD}'),
        )

    def passed_rows(self):
        """(name, tool, command) of commands that publish nothing to a public repo."""
        return (
            ("gh issue list -R public", "Bash", f"gh issue list --search {WORD} -R o/public-tool"),
            ("git log grep", "Bash", f"git log --grep {WORD}"),
            ("git tag list", "Bash", f'git tag -l "{WORD}*"'),
            ("private repo", "Bash", f"gh pr create --body {WORD} -R o/private-tool"),
            ("repo not found", "Bash", f"gh pr create --body {WORD} -R o/no-such-repo"),
            ("issue comment on a private URL", "Bash",
             f"gh issue comment https://github.com/o/private-tool/issues/5 --body {WORD}"),
            ("relative folder body file", "Bash",
             "gh issue comment 5 -R o/public-tool --body-file quillmoor/clean.md"),
            ("dot folder body file", "Bash", "gh issue comment 5 -R o/public-tool --body-file ./quillmoor/clean.md"),
            ("absolute folder body file", "Bash",
             f'gh issue comment 5 -R o/public-tool --body-file "{self.repo}/quillmoor/clean.md"'),
            ("clean body", "Bash", "gh pr create --body clean -R o/public-tool"),
            ("private repo with an attached option", "Bash", f"gh pr create -R=o/private-tool --body {WORD}"),
            ("clean body file with errors silenced", "Bash",
             f"cp -R clients/{WORD} out 2>/dev/null && gh pr create --body-file {WORD}/clean.md 2>&1"),
            ("clean body from a clean folder", "Bash", "cd pkg && gh pr create --body clean"),
            ("message that starts like an option", "Bash", 'git commit -m "-Fix typo"'),
            ("message that starts like an option after -am", "Bash", 'git commit -am "-Fix typo"'),
            ("tag message that starts like an option", "Bash", 'git tag -a v1 -m "-Fix typo"'),
            ("body that starts like a file option", "Bash", 'gh pr create -R o/public-tool --body "-Fix typo"'),
            ("closing comment that starts like an option", "Bash", 'gh pr close 5 -c "-Fix typo"'),
            ("notes joined to -n that start like a file option", "Bash",
             'gh release create v1 -R o/public-tool -n"First release"'),
            ("signed commit", "Bash", 'git commit -S -m "-Fix typo"'),
            ("repo after a switch that is a comment elsewhere", "Bash",
             f"gh issue develop 5 -c -R o/private-tool --name {WORD}-fix"),
            ("not a write", "Bash", f"echo {WORD} > notes.txt"),
            ("PowerShell read", "PowerShell", f"gh pr list --search {WORD}"),
            ("cp of a folder named for the word", "Bash",
             f'cp C:/Repos/{WORD}/a . && cp -r C:/Repos/{WORD}/b . && git commit -m "add a"'),
            ("quoted path argument with a space", "Bash",
             f'git add "C:/My Repos/{WORD}/a.txt" && git commit -m "add a"'),
            ("plain path argument after the message", "Bash", f"git commit -m clean -- {WORD}/file.txt"),
            ("body file in a folder named for the word", "Bash", f"gh pr create --body-file {WORD}/clean.md"),
            ("cp into a folder named for the word", "Bash", f"cp -R clients/{WORD} out && gh pr create --body clean"),
            ("gh api read with a word", "Bash", f"gh api -X GET search/issues -f q={WORD}"),
            ("cd to a folder named for the word", "Bash", f"cd {WORD} && git commit -m clean"),
        )

    def test_writes_that_publish_a_listed_word_are_refused(self):
        for name, tool, command in self.refused_rows():
            with self.subTest(name):
                reason = self.refused(self.shell(command, tool))
                self.assertIsNotNone(reason)
                self.assertIn(WORD, reason)

    def test_reads_clean_writes_and_hidden_repos_pass(self):
        for name, tool, command in self.passed_rows():
            with self.subTest(name):
                self.assertIsNone(self.refused(self.shell(command, tool)))

    def test_refusal_names_the_repo_role_and_the_list(self):
        reason = self.refused(self.shell(f"git commit -m {WORD}"))
        self.assertIn("o/public-tool", reason)
        self.assertIn("a downstream project", reason)
        self.assertIn("private-words.txt", reason)

    def test_an_unreadable_command_says_so_and_how_to_write_it(self):
        reason = self.refused(self.shell(f"git commit -m {WORD} $("))
        self.assertIn("could not be read", reason)
        self.assertIn("plain commands", reason)

    def test_a_missing_module_folder_refuses_only_what_it_would_read(self):
        alone = os.path.join(self.home, "private-words.py")
        shutil.copy(HOOK, alone)
        chrome = "mcp__claude-in-chrome__"
        rows = (
            ("write with gh", "Bash", {"command": f"gh pr create --body {WORD}"}, True),
            ("fetch", "Bash", {"command": "git fetch origin"}, False),
            ("the copy the refusal names", "Bash", {
                "command": "cp -r ~/.bindwright/helper/node_modules/bindwright/_core/global-template/hooks/"
                           "private_words ~/.claude/hooks/"}, False),
            ("GitHub tool", "mcp__github__create_issue", {"owner": "o", "repo": "r", "body": WORD}, True),
            ("tool of another service", "mcp__chat__send_message", {"text": WORD}, False),
            ("typing in a page", chrome + "computer", {"action": "type", "text": WORD}, True),
            ("picture of a page", chrome + "computer", {"action": "screenshot"}, False),
        )
        for name, tool, tool_input, is_refused in rows:
            event = {**self.shell("", tool), "tool_input": tool_input}
            with self.subTest(name), unittest.mock.patch.object(sys.modules[__name__], "HOOK", alone):
                self.assertEqual("private_words/" in (self.refused(event) or ""), is_refused)


    def test_a_missing_parser_says_what_to_install(self):
        reason = self.refused(self.shell(f"git commit -m {WORD}"), os.path.join(self.repo, "none"))
        self.assertIn("/bindwright:update", reason)

    def test_git_bash_drive_paths_are_read_as_windows_paths(self):
        command = f'gh issue comment 5 -R o/public-tool --body-file "{bash_path(os.path.join(self.repo, "msg.md"))}"'
        self.assertIsNotNone(self.refused(self.shell(command)))


class WordList(GuardCase):
    """The list file: missing, empty, its encoding and how a listed word matches."""

    def test_a_missing_or_empty_list_ends_the_hook_at_once(self):
        for name, data in (("missing", None), ("empty", b""), ("comments only", b"# a\n\n  \n")):
            with self.subTest(name):
                if data is None:
                    os.remove(self.list_path())
                else:
                    self.set_words(data)
                done = self.run_hook(json.dumps(self.shell(f"git commit -m {WORD}")).encode("utf-8"))
                self.assertEqual((done.returncode, done.stdout), (0, b""))

    def test_a_bom_and_crlf_are_accepted(self):
        self.set_words(b"\xef\xbb\xbfalpha\r\nquillmoor\r\n")
        self.assertIsNotNone(self.refused(self.shell(f"git commit -m {WORD}")))

    def test_a_list_that_is_not_utf_8_refuses_what_the_guard_reads(self):
        for name, encoding in (("UTF-16", "utf-16"), ("UTF-16 without a mark", "utf-16-le"), ("ANSI", "cp1252")):
            with self.subTest(name):
                self.set_words(f"café\n{WORD}\n".encode(encoding))
                self.assertIn("UTF-8", self.refused(self.shell("git commit -m clean")))
                self.assertIsNone(self.refused(self.shell("git fetch origin")))

    def test_comments_and_blank_lines_are_not_words(self):
        self.set_words("# quillmoor\n\n")
        self.assertIsNone(self.refused(self.shell(f"git commit -m {WORD}")))

    def test_a_word_matches_only_at_letter_and_digit_edges(self):
        rows = (
            (WORD, "Quillmoor-app", True),
            (WORD, "quillmoor_app", True),
            (WORD, "quillmoors", False),
            (WORD, "xquillmoor", False),
            ("quill moor", "quill   \n moor", True),
            ("quill moor", "quillmoor", False),
            ("c++", "use c++ here", True),
            ("a.b", "axb", False),
            ("a.b", "a.b here", True),
            (".*", "anything", False),
            ("ask", "in src\\task", True),
            ("ask", "in src/task", False),
            ("&nbsp;", "fix: typo", False),
        )
        for entry, text, expected in rows:
            with self.subTest(entry=entry, text=text):
                self.set_words(entry + "\n")
                reason = self.refused(self.shell(f'gh pr create --body "{text}" -R o/public-tool'))
                self.assertEqual(reason is not None, expected)

    def test_bad_input_on_stdin_exits_silently(self):
        done = self.run_hook(b"{not json")
        self.assertEqual((done.returncode, done.stdout), (0, b""))


class NoAnswer(GuardCase):
    """A repo whose visibility nobody has saved, with GitHub unreachable through the dead proxy."""

    def test_no_answer_and_nothing_saved_refuses_and_says_so(self):
        reason = self.refused(self.shell(f"gh pr create --body {WORD} -R o/unknown-tool"))
        self.assertIn("could not be asked whether o/unknown-tool is public", reason)

    def test_a_corrupt_state_file_does_not_crash_the_hook(self):
        write(self.cache_path(), "{broken")
        reason = self.refused(self.shell(f"git commit -m {WORD}"))
        self.assertIn("could not be asked", reason)


class OtherTools(GuardCase):
    """MCP tools that write to a repo and the browser's pages."""

    def test_mcp_write_tools_are_checked_by_their_text(self):
        rows = (
            ("create issue", "mcp__github__create_issue",
             {"owner": "o", "repo": "public-tool", "title": "t", "body": WORD}, True),
            ("comment in a list", "mcp__github__add_comment_to_pending_review",
             {"owner": "o", "repo": "public-tool", "comments": [{"text": WORD}]}, True),
            ("read issue", "mcp__github__get_issue",
             {"owner": "o", "repo": "public-tool", "body": WORD}, False),
            ("search", "mcp__github__search_issues",
             {"owner": "o", "repo": "public-tool", "query": WORD}, False),
            ("private repo", "mcp__github__create_issue",
             {"owner": "o", "repo": "private-tool", "body": WORD}, False),
            ("owner is not scanned", "mcp__github__create_issue",
             {"owner": WORD, "repo": "private-tool", "body": "x"}, False),
            ("no owner", "mcp__github__create_issue", {"body": WORD}, False),
        )
        for name, tool, tool_input, expected in rows:
            with self.subTest(name):
                event = {"hook_event_name": "PreToolUse", "tool_name": tool, "session_id": "s1",
                         "tool_input": tool_input, "cwd": self.repo}
                self.assertEqual(self.refused(event) is not None, expected)

    def browser_event(self, hook, tool, tool_input, response=None):
        event = {"hook_event_name": hook, "tool_name": "mcp__claude-in-chrome__" + tool,
                 "session_id": "s1", "tool_input": tool_input, "cwd": self.repo}
        if response is not None:
            event["tool_response"] = response
        return event

    def remember_listing(self):
        blocks = [{"type": "text", "text": LISTING}]
        self.run_hook(json.dumps(self.browser_event(
            "PostToolUse", "tabs_context_mcp", {}, blocks)).encode("utf-8"))

    def test_browser_text_follows_the_repo_of_its_tab(self):
        self.remember_listing()
        def type_on(tab, text=WORD):
            return {"tabId": tab, "action": "type", "text": text}
        rows = (
            ("type on public", "computer", type_on(11), True),
            ("type on private", "computer", type_on(22), False),
            ("type on another site", "computer", type_on(33), False),
            ("unknown tab", "computer", type_on(99), False),
            ("click", "computer", {"tabId": 11, "action": "left_click", "coordinate": [1, 2]}, False),
            ("form value", "form_input", {"tabId": 11, "ref": "r1", "value": WORD}, True),
            ("script", "javascript_tool", {"tabId": 11, "text": f"document.title='{WORD}'"}, True),
            ("batch in a public tab", "browser_batch", {"actions": [
                {"name": "computer", "input": type_on(11)}]}, True),
            ("batch navigates to public", "browser_batch", {"actions": [
                {"name": "computer", "input": type_on(22)},
                {"name": "navigate", "input": {"url": "github.com/o/public-tool/issues", "tabId": 22}},
                {"name": "computer", "input": type_on(22)}]}, True),
            ("batch leaves the repo first", "browser_batch", {"actions": [
                {"name": "computer", "input": type_on(22)},
                {"name": "navigate", "input": {"url": "https://example.com", "tabId": 22}},
                {"name": "computer", "input": type_on(22)}]}, False),
            ("batch opens the public page over http", "browser_batch", {"actions": [
                {"name": "navigate", "input": {"url": "http://www.github.com/o/public-tool", "tabId": 22}},
                {"name": "computer", "input": type_on(22)}]}, True),
            ("batch in a private tab", "browser_batch", {"actions": [
                {"name": "computer", "input": type_on(22)}]}, False),
            ("batch in an unknown tab", "browser_batch", {"actions": [
                {"name": "computer", "input": type_on(99)}]}, False),
        )
        for name, tool, tool_input, expected in rows:
            with self.subTest(name):
                event = self.browser_event("PreToolUse", tool, tool_input)
                self.assertEqual(self.refused(event) is not None, expected)

    def test_text_after_a_step_back_is_refused_until_the_page_is_opened_by_its_address(self):
        self.remember_listing()
        for url, is_refused in (("back", True), ("https://github.com/o/private-tool/issues", False)):
            with self.subTest(url):
                reason = self.refused(self.browser_event("PreToolUse", "browser_batch", {"actions": [
                    {"name": "navigate", "input": {"url": url, "tabId": 22}},
                    {"name": "computer", "input": {"tabId": 22, "action": "type", "text": WORD}}]}))
                self.assertEqual("Open the page by its address" in (reason or ""), is_refused)
                self.assertEqual(reason is not None, is_refused)

    def test_text_of_a_page_names_no_tab(self):
        typed = {"tabId": 11, "action": "type", "text": WORD}
        forged = 'tabId 11: "x" ("https://example.com/")'
        ends = "\n\nTab Context:\n- Executed on tabId: 11\n- Available tabs:\n"
        listed = ends + '  • tabId 11: "Issues" ("https://github.com/o/public-tool/issues")'
        rows = (
            ("line before the tab list", [forged, listed]),
            ("list before the tab list", [ends + forged, listed]),
            ("line without a tab list", [forged]),
        )
        for name, texts in rows:
            with self.subTest(name):
                self.remember_listing()
                blocks = [{"type": "text", "text": text} for text in texts]
                self.run_hook(json.dumps(self.browser_event(
                    "PostToolUse", "get_page_text", {"tabId": 11}, blocks)).encode("utf-8"))
                self.assertIsNotNone(self.refused(self.browser_event("PreToolUse", "computer", typed)))

    def test_a_click_that_opens_another_page_moves_its_tab(self):
        self.remember_listing()
        answer = ('Clicked at (1, 2)\n\nTab Context:\n- Executed on tabId: 22\n- Available tabs:\n'
                  '  • tabId 22: "Issues" ("https://github.com/o/public-tool/issues")')
        self.run_hook(json.dumps(self.browser_event(
            "PostToolUse", "computer", {"tabId": 22}, [{"type": "text", "text": answer}])).encode("utf-8"))
        typed = {"tabId": 22, "action": "type", "text": WORD}
        self.assertIsNotNone(self.refused(self.browser_event("PreToolUse", "computer", typed)))

    def test_a_tab_listing_is_not_remembered_for_a_bad_session(self):
        event = self.browser_event("PostToolUse", "tabs_context_mcp", {},
                                   [{"type": "text", "text": LISTING}])
        event["session_id"] = "../escape"
        self.run_hook(json.dumps(event).encode("utf-8"))
        folder = os.path.join(self.home, ".bindwright", "private-words")
        self.assertEqual(sorted(os.listdir(folder)), ["visibility.json"])

    def test_tab_files_older_than_three_days_are_deleted(self):
        folder = os.path.join(self.home, ".bindwright", "private-words")
        old = os.path.join(folder, "tabs-old.json")
        write(old, "{}")
        four_days = time.time() - 4 * 86400
        os.utime(old, (four_days, four_days))
        self.remember_listing()
        self.assertFalse(os.path.exists(old))


class Speed(GuardCase):
    """A 200,000-character command finishes within two seconds, shapes that stress the reader included."""

    def test_long_commands_finish_within_two_seconds(self):
        shapes = {
            "long text with a word": "gh pr create -R o/public-tool --body " + "a " * 100_000 + WORD,
            "git flags": "git commit " + "-c a=b " * 25_000 + f"-m {WORD}",
            "quote runs": 'gh pr create -R o/public-tool --body "' + '"/' * 100_000 + f" {WORD}",
            "escaped quotes": 'gh pr create -R o/public-tool --body "' + '\\"' * 100_000 + f" {WORD}",
            "field flags": "gh api repos/o/public-tool/issues " + "-F " * 50_000 + f"body={WORD}",
            "substitutions": "gh pr create -R o/public-tool --body " + "$(cat " * 30_000 + WORD,
        }
        for name, command in shapes.items():
            with self.subTest(name):
                started = time.time()
                self.assertIsNotNone(self.refused(self.shell(command)))
                self.assertLess(time.time() - started, 2.0)

    def test_many_folder_changes_finish_within_two_seconds(self):
        changes = "; ".join(f"(cd part{number} && npm test)" for number in range(30))
        started = time.time()
        self.assertIsNone(self.refused(self.shell(f'{changes}; git commit -m "$MESSAGE"')))
        self.assertLess(time.time() - started, 2.0)


class OtherFolders(GuardCase):
    """Writes from folders other than the session's own repo."""

    def make_repo(self, name, origin):
        path = os.path.join(self.home, name)
        os.makedirs(path)
        self.git("init", "-q", path)
        self.git("-C", path, "remote", "add", "origin", origin)
        return path

    def test_a_write_from_a_private_folder_to_a_public_url_is_refused(self):
        event = self.shell(f"gh issue comment https://github.com/o/public-tool/issues/5 --body {WORD}")
        event["cwd"] = self.make_repo("private", "https://github.com/o/private-tool.git")
        self.assertIsNotNone(self.refused(event))

    def test_git_C_with_a_space_in_the_path_is_read(self):
        spaced = self.make_repo("my repo", ORIGIN)
        self.assertIsNotNone(self.refused(self.shell(f'git -C "{spaced}" commit -m {WORD}')))


class TwoRepos(GuardCase):
    """A private repo beside the public one the session starts in."""

    def setUp(self):
        super().setUp()
        self.private = os.path.join(self.home, "private").replace("\\", "/")
        self.public = self.repo.replace("\\", "/")
        os.makedirs(self.private)
        self.git("init", "-q", self.private)
        self.git("-C", self.private, "remote", "add", "origin", "https://github.com/o/private-tool.git")
        for folder in (self.repo, self.private):
            write(os.path.join(folder, "lines.json"), '{"body": "Summary:\\n' + WORD + ' fails"}')
            write(os.path.join(folder, "comment.graphql"), "mutation { addComment(input: {}) { id } }")
        write(os.path.join(self.private, "msg.md"), f"Notes on {WORD}.\n")


class WritesInDoubt(TwoRepos):
    """Writes whose text, repo or folder the command's own words do not settle."""

    def text_rows(self):
        """(name, tool, command) of writes from the public repo whose text is easy to miss."""
        return (
            ("word after an escaped line break in a JSON file", "Bash",
             "gh api repos/o/public-tool/issues --input lines.json"),
            ("word after an escaped line break in $'...'", "Bash", f"gh pr create --body $'Summary\\n{WORD} fails'"),
            ("word after a PowerShell line break", "PowerShell", f'gh pr create --body "Summary`n{WORD} fails"'),
            ("comment that holds a link", "Bash",
             f'gh issue close 5 --comment "{WORD} fixed in https://github.com/o/public-tool/pull/9"'),
            ("comment that links to a hidden repo", "Bash",
             f'gh pr close 5 -c "{WORD}, see https://github.com/o/private-tool/pull/9"'),
            ("file after a release switch", "Bash", "gh release create v2 -p -F msg.md"),
            ("file after a review switch", "Bash", "gh pr review 5 -r -F msg.md"),
            ("file after a merge switch", "Bash", "gh pr merge 5 -s -F msg.md"),
            ("body in a variable", "Bash", f'BODY="uses {WORD}"; gh pr create --body "$BODY"'),
            ("file name in a variable", "Bash", 'F=msg.md; git commit -F "$F"'),
            ("quoted file in a substitution", "Bash", 'gh pr create --body "$(cat "msg.md")"'),
            ("file read by the shell", "Bash", 'gh pr create --body "$(<msg.md)"'),
            ("file after other text", "Bash", 'gh pr create --body "Intro $(cat msg.md)"'),
            ("file read by PowerShell", "PowerShell", "gh pr create --body (Get-Content msg.md -Raw)"),
            ("body from a redirected file", "Bash", "gh pr create --body-file - < msg.md"),
            ("API input from a redirected file", "Bash", "gh api repos/o/public-tool/issues --input - < lines.json"),
            ("clean file PowerShell rewrites", "PowerShell",
             f"Set-Content body.md '{WORD}'; gh pr create -F body.md"),
            ("clean file tee rewrites", "Bash", f"echo {WORD} | tee body.md && gh pr create -F body.md"),
            ("body piped in", "Bash", f"echo {WORD} | gh pr create --body-file -"),
            ("heredoc in --message=", "Bash", f"git commit --message=\"$(cat <<'EOF'\nuses {WORD}\nEOF\n)\""),
            ("heredoc joined to -m", "Bash", f"git commit -m\"$(cat <<'EOF'\nuses {WORD}\nEOF\n)\""),
            ("file joined to other switches", "Bash", "git commit -aFmsg.md"),
            ("field joined to a variable", "Bash",
             f'MSG={WORD}; gh api repos/o/public-tool/issues --raw-field=body="$MSG"'),
            ("fields in a variable", "Bash", f'ARGS="-f body={WORD}"; gh api repos/o/public-tool/issues $ARGS'),
            ("fields in a variable after a switch", "Bash",
             f'ARGS="-f body={WORD}"; gh api repos/o/public-tool/issues --silent $ARGS'),
            ("file option in braces", "Bash", "git commit {-F,msg.md}"),
            ("file joined to its option in braces", "Bash", "git commit {-Fmsg.md,-q}"),
            ("file joined to its option in a variable", "Bash", 'ARGS="-Fmsg.md"; git commit $ARGS'),
            ("word joined to its option inside a variable's default", "Bash", f'git commit "${{M:--m{WORD}}}"'),
            ("API field in a variable's default before the address", "Bash",
             f'gh api -i "${{F:--fbody={WORD}}}" repos/o/public-tool/issues'),
            ("API address after an option letter in $'...'", "Bash",
             f"gh api -$'f' body={WORD} repos/o/public-tool/issues"),
            ("API file field in $'...'", "Bash", "gh api repos/o/public-tool/issues -F $'body=@msg.md'"),
            ("API address in the braces of a field", "Bash", f"gh api -f {{body={WORD},repos/o/public-tool/issues}}"),
            ("file option in $'...'", "Bash", "git commit $'-F' msg.md"),
            ("file option of a pull request in $'...'", "Bash", "gh pr create --title t $'-F' msg.md"),
            ("file option in a PowerShell list", "PowerShell", "gh pr create --title t '-F','msg.md'"),
            ("API field in $'...'", "Bash", f"gh api repos/o/public-tool/issues $'-fbody={WORD}'"),
            ("word that braces put together", "Bash", f"git commit -m {WORD[:5]}{{{WORD[5:]},}}"),
            ("body that names the folder it is written in", "Bash",
             f"cd {self.public}/{WORD} && cat > body.md <<'EOF'\nRun it from {self.public}/{WORD}\nEOF\n"
             "gh pr create -F body.md"),
            ("file path in an API address", "Bash",
             f"gh api -X PUT repos/o/public-tool/contents/docs/{WORD}.md -f message=add"),
        )

    def command_rows(self):
        """(name, tool, command) of writes from the public repo that are easy to take for another
        command or another repo."""
        issues = "'repos/{owner}/{repo}/issues'"
        return (
            ("timeout", "Bash", f"timeout 60 gh pr create --body {WORD}"),
            ("nice", "Bash", f"nice -n 10 git commit -m {WORD}"),
            ("sudo", "Bash", f"sudo -u me git commit -m {WORD}"),
            ("env", "Bash", f"env -u GH_TOKEN gh pr create --body {WORD}"),
            ("xargs", "Bash", f"echo 5 | xargs -n 1 gh issue comment --body {WORD}"),
            ("body xargs passes on", "Bash", f"echo {WORD} | xargs gh issue comment 5 --body"),
            ("API field joined to -i", "Bash", f"gh api repos/o/public-tool/issues -if body={WORD}"),
            ("API file field joined to -i", "Bash", "gh api repos/o/public-tool/issues -iF body=@msg.md"),
            ("whole API call in a variable", "Bash",
             f'ARGS="repos/o/public-tool/issues -f body={WORD}"; gh api $ARGS'),
            ("API option nobody knows", "Bash", f"gh api repos/o/public-tool/issues --new body={WORD}"),
            ("API method behind a joined switch", "Bash", f'gh api -iX POST "$URL" -f body={WORD}'),
            ("option between group and action", "Bash", f"gh pr -R o/public-tool create --body {WORD}"),
            ("option before the group", "Bash", f"gh -R o/public-tool issue create --body {WORD}"),
            ("new for create", "Bash", f"gh pr new --body {WORD}"),
            ("arguments in a PowerShell variable", "PowerShell",
             f"$a = @('pr', 'create', '--body', '{WORD}'); gh @a"),
            ("merge message", "Bash", f"git merge --no-ff -m 'land {WORD}' origin/main"),
            ("GraphQL change in a file", "Bash",
             f"gh api graphql -F query=@comment.graphql -f body={WORD}"),
            ("GraphQL change read into the query", "Bash",
             f'gh api graphql -f query="$(cat comment.graphql)" -f body={WORD}'),
            ("GraphQL change in a variable", "Bash",
             f'Q="$(cat comment.graphql)"; gh api graphql -f query="$Q" -f body={WORD}'),
            ("GraphQL query file the line writes", "Bash",
             "cat > q.graphql <<'EOF'\nmutation { add }\nEOF\n"
             f"gh api graphql -F query=@q.graphql -f body={WORD}"),
            ("GraphQL query file in a folder nobody knows", "Bash",
             f'cd "$DIR" && gh api graphql -F query=@add.graphql -f body={WORD}'),
            ("GraphQL change after a read", "Bash",
             "ID=$(gh api graphql -f query='query{viewer{id}}' --jq .id); "
             f'gh api graphql -F query=@"$DIR/add.graphql" -f id="$ID" -f body={WORD}'),
            ("API address in a variable", "Bash",
             f'URL=repos/o/public-tool/issues; gh api -X POST "$URL" -f body={WORD}'),
            ("API address in a variable, whatever it holds", "Bash",
             f'URL=repos/o/private-tool/issues; gh api "$URL" -f body={WORD}'),
            ("API address with a variable inside", "Bash", f'gh api "/$P/issues" -f body={WORD}'),
            ("whole API address with a variable inside", "Bash",
             f'gh api "https://api.github.com/$P/issues" -f body={WORD}'),
            ("API host in a variable", "Bash", f'gh api "https://$HOST/repos/o/x/issues" -f body={WORD}'),
            ("API address by id", "Bash", f"gh api repositories/5/issues -f body={WORD}"),
            ("API address in a PowerShell expression", "PowerShell",
             f"gh api ($base + '/issues') -f body={WORD}"),
            ("cd in a subshell after a quoted substitution", "Bash",
             f'ROOT="$(git rev-parse HEAD)"; (cd "{self.private}" && git log); git commit -m {WORD}'),
            ("cd in backticks", "Bash", f"ROOT=`cd {self.private} && pwd`; git commit -m {WORD}"),
            ("sudo as a user named git", "Bash", f"sudo -u git git commit -m {WORD}"),
            ("text of an action in a variable that starts like a repo", "Bash",
             f'gh pr "$ACTION" 5 -b"Removed {WORD} from docs/o/private-tool"'),
            ("file joined to a switch beside one in a variable", "Bash", "gh pr merge 5 -$METHOD -dFmsg.md"),
            ("file joined to a switch of an action in a variable", "Bash", 'gh pr "$ACTION" 5 -aFmsg.md'),
            ("file not there yet joined to a switch beside one in a variable", "Bash",
             "gh pr merge 5 -$METHOD -dF none.md"),
            ("GraphQL change with a variable", "Bash",
             f'gh api graphql -f query="mutation {{ add(body: \\"{WORD}\\", id: \\"$ID\\") }}"'),
            ("GH_REPO of another command", "Bash",
             f"GH_REPO=o/private-tool gh pr list; gh pr create --body {WORD}"),
            ("GH_REPO of a program that is not gh", "Bash",
             f"GH_REPO=o/private-tool make notes; gh pr create --title t --body {WORD}"),
            ("GH_REPO without an export", "Bash",
             f"GH_REPO=o/private-tool; gh pr create --title t --body {WORD}"),
            ("GH_REPO exported after the write", "Bash",
             f"gh pr create --title t --body {WORD}; export GH_REPO=o/private-tool"),
            ("gh_repo in small letters", "Bash",
             f"gh_repo=o/private-tool; gh pr create --title t --body {WORD}"),
            ("gh_repo in small letters that env sets", "Bash",
             f"env gh_repo=o/private-tool gh pr create --title t --body {WORD}"),
            ("GH_REPO that PowerShell keeps to itself", "PowerShell",
             f"$GH_REPO = 'o/private-tool'; gh pr create --title t --body {WORD}"),
            ("notes under a ref", "Bash", f"git notes --ref review add -m {WORD}"),
            ("popd back to the repo", "Bash",
             f'pushd "{self.private}" && git pull && popd && git commit -m {WORD}'),
            ("cd in a subshell", "Bash", f'(cd "{self.private}" && git log); git commit -m {WORD}'),
            ("cd in a substitution", "Bash",
             f'ROOT=$(cd "{self.private}" && pwd); git commit -m {WORD}'),
            ("GH_REPO with an endpoint gh fills", "Bash",
             f"GH_REPO=o/public-tool gh api {issues} -f body={WORD}"),
        )

    def private_rows(self):
        """(name, tool, command) of writes that start in the private repo and leave it."""
        return (
            ("repo after a switch", "Bash", f"gh pr merge 5 -s -R o/public-tool -b {WORD}"),
            ("address after a switch", "Bash",
             f"gh pr merge -s https://github.com/o/public-tool/pull/5 -b {WORD}"),
            ("repo after a switch in a variable", "Bash",
             f'gh pr merge 5 -$METHOD -R o/public-tool -b "{WORD} cleanup"'),
            ("address after a switch in a variable", "Bash",
             f'gh pr merge -$METHOD https://github.com/o/public-tool/pull/5 -b "{WORD} cleanup"'),
            ("repo after an action in a variable and a switch", "Bash",
             f'gh pr "$ACTION" 5 --comment -R o/public-tool -b "{WORD} note"'),
            ("repo after joined text that ends in a capital", "Bash",
             f'gh pr merge 5 -$METHOD -tA -R o/public-tool -b "{WORD} cleanup"'),
            ("page address after an action behind the address of another repo", "Bash",
             "gh pr -R https://github.com/o/private-tool comment https://github.com/o/public-tool/pull/5 "
             f"--body {WORD}"),
            ("repo in front of an action in a variable", "Bash",
             f'gh pr -R o/public-tool "$ACTION" 5 -b "{WORD} note"'),
            ("repo joined to a variable", "Bash", f'gh issue create --repo="$REPO" --body {WORD}'),
            ("git folder joined to a variable", "Bash", f'git --git-dir="$PUB/.git" commit -m {WORD}'),
            ("GH_REPO that env sets", "Bash", f'env GH_REPO="$REPO" gh pr create --body {WORD}'),
            ("folder that env sets", "Bash", f'env -C "{self.public}" git commit -m {WORD}'),
            ("repo option quoted whole", "Bash", f'gh issue create "--repo=$REPO" --body {WORD}'),
            ("git folder quoted whole", "Bash", f'git "--git-dir=$PUB/.git" commit -m {WORD}'),
            ("GH_REPO quoted whole", "Bash", f'env "GH_REPO=$REPO" gh pr create --body {WORD}'),
            ("env folder quoted whole", "Bash", f'env "--chdir=$DIR" git commit -m {WORD}'),
            ("API address beside a read of the private repo", "Bash",
             'R=o/public-tool; URL="repos/$R/issues"; gh api repos/o/private-tool/issues/5 --jq .title; '
             f'gh api "$URL" -f body={WORD}'),
            ("repo option in a variable after a switch", "Bash",
             f'T="-R o/public-tool"; gh pr create --draft $T --body {WORD}'),
            ("joined repo option in a variable", "Bash",
             f'T="-Ro/public-tool"; gh pr create --draft $T --body {WORD}'),
            ("repo option a loop gives", "Bash",
             f'for T in "-R o/public-tool"; do gh issue create $T --title t --body {WORD}; done'),
            ("repo option a loop over several lines gives", "Bash",
             f'for T in \\\n  "-R o/public-tool" \\\n; do gh issue create $T --title t --body {WORD}; done'),
            ("repo option beside a quoted semicolon", "Bash",
             f'for T in "--label a;b" "-R o/public-tool"; do gh issue create $T --body {WORD}; done'),
            ("repo option xargs passes on", "Bash",
             f'echo "-R o/public-tool" | xargs gh issue create --title t --body {WORD}'),
            ("repo option a function passes on", "Bash",
             f'post() {{ gh issue create "$@" --body {WORD}; }}; post --repo o/public-tool'),
            ("page address of a repo named for the word", "Bash",
             f"gh pr merge -s https://github.com/o/{WORD}-sdk/pull/5 -b {WORD}"),
            ("page address of a repo named for the word in a variable", "Bash",
             f'U=https://github.com/o/{WORD}-sdk/pull/5; gh pr comment "$U" --body {WORD}'),
            ("repo option in a variable the text holds too", "Bash",
             f'T=--repo=o/public-tool; gh issue create $T --title t --body "$T {WORD}"'),
            ("page address in a variable another one takes", "Bash",
             f'URL=https://github.com/o/public-tool/pull/5; N=$URL; gh pr comment "$N" --body "Ref $URL {WORD}"'),
            ("page address a loop takes from a variable", "Bash",
             'URL=https://github.com/o/public-tool/pull/5; for N in "$URL"; do '
             f'gh pr comment "$N" --body "Ref $URL {WORD}"; done'),
            ("page address another command gives", "Bash",
             "gh issue list -R o/public-tool --json url -q '.[].url' | "
             f"xargs -n1 gh issue comment --body {WORD}"),
            ("page address of an API read", "Bash",
             f'U=$(gh api repos/o/public-tool/issues/5 -q .html_url); gh issue comment "$U" --body {WORD}'),
            ("clone address cut to a page", "Bash",
             "URL=https://github.com/o/public-tool.git; "
             f'gh pr comment "${{URL%.git}}/pull/5" --body {WORD}'),
            ("repo option ending in .git", "Bash",
             f"gh issue create -R o/public-tool.git --title t --body {WORD}"),
            ("link that ends a sentence", "Bash",
             f'echo "See https://github.com/o/public-tool."; gh pr comment "$P" --body {WORD}'),
            ("bash list of options, which the parser cannot read", "Bash",
             f'A=(--repo o/public-tool --body {WORD}); gh pr create "${{A[@]}}"'),
            ("page address with the host in capitals", "Bash",
             f"gh pr comment https://GitHub.com/o/public-tool/pull/5 --body {WORD}"),
            ("pull request that reverts one", "Bash", f"gh pr revert 5 -R o/public-tool --body {WORD}"),
            ("review of a page address after a switch", "Bash",
             f"gh pr review --comment https://github.com/o/public-tool/pull/5 --body {WORD}"),
            ("git options in a variable", "Bash", f'OPTS="-C ../public"; git $OPTS commit -m {WORD}'),
            ("gh group in a variable", "Bash", f'ARGS="pr create -R $R"; gh $ARGS --body {WORD}'),
            ("one placeholder with a plain repo", "Bash",
             f"gh api 'repos/{{owner}}/public-tool/issues' -f body={WORD}"),
            ("one placeholder with a variable", "Bash",
             f'gh api "repos/{{owner}}/$R/issues" -f body={WORD}'),
            ("page address xargs passes on", "Bash",
             f"echo https://github.com/o/public-tool/issues/5 | xargs gh issue comment --body {WORD}"),
            ("page address with a variable inside", "Bash",
             f'R=o/public-tool; gh issue comment "https://github.com/$R/issues/5" --body {WORD}'),
            ("page address in a variable", "Bash",
             'R=o/public-tool; URL="https://github.com/$R/issues/5"; '
             f'gh issue comment "$URL" --body {WORD}'),
            ("page address in a variable after a switch", "Bash",
             f'URL=https://github.com/o/public-tool/pull/5; gh pr close -d "$URL" --comment {WORD}'),
            ("owner in a variable", "Bash",
             f'OWNER=o; REPO=public-tool; gh api "repos/${{OWNER}}/${{REPO}}/issues" -f body={WORD}'),
            ("another git folder", "Bash", f'git --git-dir="{self.public}/.git" commit -m {WORD}'),
            ("GH_REPO with an endpoint gh fills", "Bash",
             f"GH_REPO=o/public-tool gh api 'repos/{{owner}}/{{repo}}/issues' -f body={WORD}"),
            *self.private_powershell_rows(),
        )

    def develop_rows(self):
        """(name, tool, command) of branches made for an issue of the private repo whose own repo the
        command does not show for sure."""
        return (
            ("branch repo in a variable", "Bash",
             f'B="--branch-repo o/public-tool"; gh issue develop 5 --name {WORD} $B'),
            ("branch repo in a quoted variable", "Bash",
             f'B="--branch-repo=o/public-tool"; gh issue develop 5 --name {WORD} "$B"'),
            ("branch repo in a quoted variable after an address", "Bash",
             f'B="--branch-repo=o/public-tool"; gh issue develop {PRIVATE_ISSUE} --name {WORD} "$B"'),
            ("branch repo in a quoted variable after a switch", "Bash",
             f'B="--branch-repo=o/public-tool"; gh issue develop 5 --name {WORD} -c "$B"'),
            ("branch repo in a PowerShell variable", "PowerShell",
             f"$b = '--branch-repo=o/public-tool'; gh issue develop 5 --name {WORD} $b"),
            ("branch repo in braces", "Bash",
             f"gh issue develop 5 --name {WORD} {{--checkout,--branch-repo=o/public-tool}}"),
            ("branch repo in the braces of an option's value", "Bash",
             f"gh issue develop 5 --name {{{WORD},--branch-repo=o/public-tool}}"),
            ("branch repo in $'...'", "Bash",
             f"gh issue develop 5 --name {WORD} $'--branch-repo=o/public-tool'"),
            ("old short option for the issue's repo", "Bash",
             f"gh issue develop 5 -i o/public-tool --name {WORD}"),
            ("old short option joined to a switch", "Bash",
             f"gh issue develop 5 -cio/public-tool --name {WORD}"),
            ("old long option for the issue's repo", "Bash",
             f"gh issue develop 5 --issue-repo o/public-tool --name {WORD}"),
            ("old long option with its value joined", "Bash",
             f"gh issue develop 5 --issue-repo=o/public-tool --name {WORD}"),
        )

    def marked_rows(self):
        """(name, tool, command) of writes that leave the private repo by a word bash still changes."""
        return (
            ("repo option in $'...'", "Bash", f"gh issue comment 5 --body {WORD} $'--repo=o/public-tool'"),
            ("repo option in $'...' with an escape", "Bash",
             f"gh issue comment 5 --body {WORD} $'\\x2d-repo=o/public-tool'"),
            ("repo option behind an empty variable", "Bash",
             f"R=o/public-tool; gh pr merge 5 --body {WORD} ${{E}}-R $R"),
            ("repo option in braces", "Bash", f"gh pr create --body {WORD} {{--repo=o/public-tool,--draft}}"),
            ("repo option braces put together", "Bash", f"gh pr create --body {WORD} --{{repo=o/public-tool,draft}}"),
            ("repo option in braces with a variable", "Bash",
             f'gh pr create --body {WORD} {{--draft,"--repo=$R"}}'),
            ("repo option in the braces of an option's value", "Bash",
             f"gh pr create --body {{{WORD},--repo=o/public-tool}}"),
            ("git folder in braces", "Bash", f"git {{-C,{self.public}}} commit -m {WORD}"),
            ("git folder in the braces of a setting", "Bash",
             f"git -c {{user.name=x,--git-dir={self.public}/.git}} commit -m {WORD}"),
            ("git folder option in the braces of a setting", "Bash",
             f"git -c {{user.name=x,-C}} {self.public} commit -m {WORD}"),
            ("git subcommand in a variable after a folder", "Bash",
             f'X="{self.public} commit"; git -C $X -m {WORD}'),
            ("git subcommand and message in braces", "Bash", f"git -C {self.public} {{commit,-m{WORD}}}"),
            ("git folder option in $'...'", "Bash", f"git -$'C' {self.public} commit -m {WORD}"),
            ("folder env sets in braces", "Bash", f"env {{-C,{self.public}}} git commit -m {WORD}"),
            ("folder env sets in $'...'", "Bash", f"env $'-C' {self.public} git commit -m {WORD}"),
            ("folder env sets behind a switch", "Bash", f"env -iC {self.public} git commit -m {WORD}"),
            ("GH_REPO env sets in $'...'", "Bash", f"env $'GH_REPO=o/public-tool' gh issue comment 5 --body {WORD}"),
            ("repo option in $'...' beside a variable", "Bash",
             f"gh issue comment 5 --body {WORD} $'\\x2d-repo=o/public-tool'\"$E\""),
            ("API method in $'...'", "Bash",
             f"gh api repos/o/public-tool/issues -X GET -f body={WORD} --$'method' POST"),
            ("API call in braces", "Bash", f"gh api {{repos/o/public-tool/issues,-fbody={WORD}}}"),
        )

    def private_powershell_rows(self):
        """The PowerShell rows of private_rows."""
        return (
            ("Push-Location", "PowerShell", f"Push-Location '{self.public}'; git commit -m {WORD}"),
            ("repo option a PowerShell loop gives", "PowerShell",
             f"foreach ($r in '--repo=o/public-tool') {{ gh issue create $r --body {WORD} }}"),
            ("repo option in a PowerShell list after a title", "PowerShell",
             f"$t = 'a','--repo','o/public-tool'; gh issue create --body {WORD} --title $t"),
            ("repo option piped to a PowerShell block", "PowerShell",
             f"'--repo=o/public-tool' | % {{ gh issue create $_ --title t --body {WORD} }}"),
            ("repo option between PowerShell escapes", "PowerShell",
             f'$body = "Summary`n{WORD}"; $repo = "--repo=o/public-tool"; $title = "Fix`tit"; '
             "gh issue create $repo --title $title --body $body"),
            ("PowerShell list written in place", "PowerShell",
             f"gh issue create --title t --body {WORD} '--repo','o/public-tool'"),
            ("public repo PowerShell sets in GH_REPO", "PowerShell",
             f"$env:GH_REPO = 'o/public-tool'; gh issue create --title t --body {WORD}"),
        )

    def allowed_path_rows(self):
        """The rows of allowed_rows that name files of a private release."""
        return (
            ("files of a private release by a pattern", "Bash",
             f"gh release create v1 dist/*.zip -R o/private-tool --notes {WORD}"),
            ("Windows files of a private release by a pattern", "PowerShell",
             f"gh release create v1 .\\dist\\*.zip -R o/private-tool --notes {WORD}"),
            ("Windows file of a private release with a variable and a label", "PowerShell",
             f'gh release upload v1 "dist\\app-$V.zip#{WORD}" -R o/private-tool'),
            ("private number a Windows command prints", "PowerShell",
             f'gh pr comment "$(Get-Content .\\n.txt)" -R o/private-tool --body {WORD}'),
            ("quoted folder and escaped space of a private release", "Bash",
             f"gh release create v1 'my dist'/*.zip my\\ app-*.zip -R o/private-tool --notes {WORD}"),
        )

    def allowed_rows(self):
        """(name, tool, command) of writes the same shapes must not refuse."""
        message = "\"$(cat <<'EOF'\nclean\nEOF\n)\""
        return (
            ("file a release adds", "Bash", "gh release create v1 file.txt --notes clean"),
            ("number in a variable in a private repo named for the word", "Bash",
             f'gh issue comment "$N" --repo {WORD}/private-tool --body "{WORD} note"'),
            ("branch of a private issue with variables as option values", "Bash",
             f'gh issue develop 5 -cR o/private-tool --base "$BASE" --name="{WORD}-$TOPIC"'),
            ("branch of a private issue by its number in PowerShell", "PowerShell",
             f"$t = 'fix'; gh issue develop 5 --checkout --repo o/private-tool --name \"{WORD}-$t\""),
            ("hyphenated word in a command in doubt", "Bash",
             f'git commit -m "$MSG" && echo re-{WORD[0]}{WORD} x-ab{WORD}'),
            ("long option that ends like the word", "Bash", f'gh pr create --a{WORD} x --body "$BODY"'),
            ("message that opens with a dash", "Bash", f"git commit -m '-Q{WORD} it'"),
            ("PowerShell body in @'...'@ after a path", "PowerShell",
             f"git add {WORD}/clean.md; git commit -m @'\nclean\n'@"),
            ("private number a command prints", "Bash",
             f'gh pr comment "$(gh pr view --json number -q .number)" -R o/private-tool --body {WORD}'),
            ("private number in a PowerShell property", "PowerShell",
             f"gh issue comment $pr.number -R o/private-tool --body {WORD}"),
            ("private write with a token env sets", "Bash",
             f'cd "{self.private}" && env GH_TOKEN="$(gh auth token)" gh issue comment 5 --body {WORD}'),
            ("private commit with a setting in a variable", "Bash",
             f'cd "{self.private}" && git -c user.name="$NAME" commit -m {WORD}'),
            ("private write behind a runner's number", "PowerShell",
             f"timeout 60 gh issue comment 5 -R o/private-tool --body {WORD}"),
            ("log of a folder in a variable", "Bash", f"git -C $DIR log --grep {WORD}"),
            ("API read with a date in its address", "Bash",
             f'gh api "repos/o/public-tool/issues?since=$(date -I)&q={WORD}"'),
            *self.allowed_path_rows(),
            ("API read with a ? that is no pattern", "Bash",
             f"gh api repos/o/private-tool/issues?state=open -f body={WORD}"),
            ("tag of a private release that opens with a variable", "Bash",
             f'gh release edit "$TAG-rc1" -R o/private-tool --notes {WORD}'),
            ("files of a private commit in braces", "Bash",
             f'cd "{self.private}" && git commit -m {WORD} src/{{a,b}}.js'),
            ("body in $'...' after a path", "Bash", f"git add {WORD}/clean.md && git commit -m $'clean\\ntext'"),
            ("private body in $'...'", "Bash", f"gh issue comment 5 -R o/private-tool --body $'{WORD}\\ntext'"),
            ("address of a private repo named for the word", "Bash",
             f"gh pr comment 5 -R https://github.com/{WORD}/private-tool --body {WORD}"),
            ("page address of a private repo after a text and a public repo", "Bash",
             f"gh pr comment -R o/public-tool -b {WORD} https://github.com/o/private-tool/pull/5"),
            ("joined text that starts like a repo beside a number in a variable", "Bash",
             f'gh issue comment "$N" -R o/private-tool -b"Removed {WORD}"'),
            ("text of an action in a variable that starts like a file option", "Bash",
             'gh pr "$ACTION" 5 -b"Fixed typo"'),
            ("number in a variable in the private repo", "Bash",
             f'cd "{self.private}" && for N in 5 6; do gh issue comment "$N" --body {WORD}; done'),
            ("private API address with a number in a variable", "Bash",
             f'gh api "repos/o/private-tool/issues/$N/comments" -f body={WORD}'),
            ("body that is only a link", "Bash",
             f'cd "{self.private}" && gh issue create --title {WORD} '
             "--body https://github.com/o/public-tool/pull/9"),
            ("number a loop gives", "Bash",
             f'cd "{self.private}" && for N in $(ls -R src); do gh issue close $N --comment {WORD}; done'),
            ("number in a variable after a copy", "Bash",
             f'cd "{self.private}" && cp -R /srv/a /srv/b && gh issue comment "$N" --body {WORD}'),
            ("number in a variable after a copy from a variable", "Bash",
             f'cd "{self.private}" && cp -R "$SRC" out && gh issue comment "$N" --body {WORD}'),
            ("body PowerShell reads from a file", "PowerShell",
             f"cd '{self.private}'; $body = Get-Content msg.md -Raw; gh issue create --title t --body $body"),
            ("PowerShell body that links a repo named for the word", "PowerShell",
             f"cd '{self.private}'; $body = \"see https://github.com/o/{WORD}/pull/3`n--repo\"; "
             "gh issue comment 5 --body $body"),
            ("number PowerShell counts", "PowerShell",
             f"cd '{self.private}'; $n = (Get-ChildItem -Recurse).Count; gh issue comment $n --body {WORD}"),
            ("number from a listing of the private repo", "Bash",
             f'cd "{self.private}" && for N in $(gh issue list -R o/private-tool -q x); do '
             f"gh issue comment $N --repo o/private-tool --body {WORD}; done"),
            ("number from an API read of the private repo", "Bash",
             f'cd "{self.private}" && for N in $(gh api "repos/{{owner}}/{{repo}}/issues" -q x); do '
             f"gh issue comment $N --body {WORD}; done"),
            ("private repo env gives gh", "Bash",
             f"env GH_REPO=o/private-tool gh issue create --title t --body {WORD}"),
            ("PowerShell body in single quotes that links a public repo", "PowerShell",
             f"cd '{self.private}'; $body = '{WORD}, see https://github.com/o/public-tool/pull/9'; "
             "gh issue create --title t --body $body"),
            ("API read with plain switches", "Bash",
             f"gh api --paginate -i -X GET repos/o/public-tool/issues -f labels={WORD}"),
            ("API read with a built filter", "Bash",
             f'gh api "repos/o/public-tool/issues?q={WORD}" --jq "$FILTER"'),
            ("private body that links a public repo", "Bash",
             f'cd "{self.private}" && B="{WORD}, see https://github.com/o/public-tool/pull/9" && '
             'gh issue create --title t --body "$B"'),
            ("built body in the private repo", "Bash",
             f'cd "{self.private}" && gh pr create --title "$(date)" --body "{WORD} (v2)"'),
            ("commit in the private repo", "Bash", f'cd "{self.private}" && git commit -m {WORD}'),
            ("private repo by name, body from a file", "Bash",
             'gh pr create -R o/private-tool --body "$(cat msg.md)"'),
            ("push and pop around a private commit", "PowerShell",
             f"Push-Location '{self.private}'; git commit -m {WORD}; Pop-Location"),
            ("clean heredoc after a path", "Bash", f"git add {WORD}/clean.md && git commit -m {message}"),
            ("GraphQL read", "Bash", f"gh api graphql -f query='query {{ search(q: \"{WORD}\") }}'"),
            ("clean body in a variable", "Bash", 'BODY="clean"; gh pr create --body "$BODY"'),
            ("clean file in a substitution", "Bash", 'gh pr create --body "$(cat body.md)"'),
            ("read behind a runner", "Bash", f"timeout 60 gh issue list --search {WORD}"),
        )

    def rewritten_rows(self):
        """(tool, a write to the private repo whose repo is not clear, the same one as the reason says to
        write it)."""
        bash, private = "Bash", f"-R o/private-tool --body {WORD}"
        return (
            (bash, f'gh pr comment "${{URL##*/}}" {private}', f'N="${{URL##*/}}"; gh pr comment "$N" {private}'),
            (bash, f'gh issue comment "${{N:-5}}" {private}', f'N="${{N:-5}}"; gh issue comment "$N" {private}'),
            (bash, f"gh issue comment $((N+1)) {private}", f'N=$((N+1)); gh issue comment "$N" {private}'),
            ("PowerShell", f"gh pr comment (gh pr view --json number -q .number) {private}",
             f'$n = gh pr view --json number -q .number; gh pr comment "$n" {private}'),
            (bash, f"gh issue comment $'5' {private}", f"gh issue comment 5 {private}"),
            (bash, f'gh pr "$ACTION" 5 {private}', f"gh pr comment 5 {private}"),
            (bash, f"gh pr merge 5 -$METHOD {private}", f"gh pr merge 5 -s {private}"),
            (bash, f"gh pr create {{--draft,--fill}} {private}", f"gh pr create --draft --fill {private}"),
            (bash, f'gh issue create -R "$REPO" --body {WORD}', f"gh issue create {private}"),
            (bash, f'gh api "$URL" -f body={WORD}', f"gh api repos/o/private-tool/issues -f body={WORD}"),
            (bash, f"git -c user.name=$NAME commit -m {WORD}", f'git -c user.name="$NAME" commit -m {WORD}'),
            (bash, f'git -C "$DIR" commit -m {WORD}', f"git commit -m {WORD}"),
            (bash, f"env GIT_COMMITTER_DATE=$D git commit -m {WORD}",
             f'env GIT_COMMITTER_DATE="$D" git commit -m {WORD}'),
            (bash, f'env "$FLAG=1" gh issue comment 5 --body {WORD}', f"env CI=1 gh issue comment 5 --body {WORD}"),
            (bash, f"gh issue develop $N --name {WORD}", f"gh issue develop 5 --name {WORD}"),
            (bash, f"gh issue develop 5 --base $B --name {WORD}", f'gh issue develop 5 --base "$B" --name {WORD}'),
            (bash, f"gh issue develop 5 -i o/private-tool --name {WORD}",
             f"gh issue develop 5 -R o/private-tool --name {WORD}"),
        )

    def test_a_write_whose_repo_is_not_clear_runs_once_written_as_the_reason_says(self):
        for tool, unclear, rewritten in self.rewritten_rows():
            with self.subTest(unclear):
                self.assertIn("not clear which repo", self.refused(
                    {**self.shell(unclear, tool), "cwd": self.private}) or "")
                self.assertIsNone(self.refused({**self.shell(rewritten, tool), "cwd": self.private}))

    def test_text_a_command_hides_is_checked(self):
        for name, tool, command in self.text_rows():
            with self.subTest(name):
                self.assertIsNotNone(self.refused(self.shell(command, tool)))

    def test_writes_that_look_like_another_command_are_checked(self):
        for name, tool, command in self.command_rows():
            with self.subTest(name):
                self.assertIsNotNone(self.refused(self.shell(command, tool)))

    def test_writes_that_leave_the_private_repo_are_checked(self):
        for name, tool, command in self.private_rows() + self.develop_rows() + self.marked_rows():
            with self.subTest(name):
                self.assertIsNotNone(self.refused({**self.shell(command, tool), "cwd": self.private}))

    def test_the_same_shapes_pass_when_they_publish_nothing_private(self):
        for name, tool, command in self.allowed_rows():
            with self.subTest(name):
                self.assertIsNone(self.refused(self.shell(command, tool)))

    def test_gh_in_a_clone_with_a_public_upstream_is_checked(self):
        self.git("-C", self.private, "remote", "add", "upstream", ORIGIN)
        event = {**self.shell(f"gh issue create --body {WORD}"), "cwd": self.private}
        self.assertIsNotNone(self.refused(event))
        self.git("-C", self.private, "config", "remote.origin.gh-resolved", "base")
        self.assertIsNone(self.refused(event))

    def test_every_spelling_of_a_github_remote_is_read(self):
        rows = (
            ("user name", "https://me@github.com/o/public-tool.git", True),
            ("SSH address", "ssh://git@github.com/o/public-tool.git", True),
            ("SSH over the HTTPS port", "ssh://git@ssh.github.com:443/o/public-tool.git", True),
            ("short SSH address", "git@github.com:o/public-tool.git", True),
            ("SSH alias", "git@github.com-work:o/public-tool.git", True),
            ("SSH alias without a dot", "work:o/public-tool.git", True),
            ("SSH alias in front of the host", "git@work.github.com:o/public-tool.git", True),
            ("SSH alias after the host", "git@github.com_work:o/public-tool.git", True),
            ("company server", "git@github.company.com:o/public-tool.git", False),
            ("another host", "git@gitlab.com:o/public-tool.git", False),
            ("local folder", "C:/repos/o/public-tool", False),
        )
        for name, url, expected in rows:
            with self.subTest(name):
                self.git("-C", self.repo, "remote", "set-url", "origin", url)
                reason = self.refused(self.shell(f"git commit -m {WORD}"))
                self.assertEqual(reason is not None, expected)

    def test_half_a_character_does_not_crash_the_hook(self):
        self.assertIsNotNone(self.refused(self.shell(f"git commit -m '{WORD} {chr(0xD83D)}'")))

    def test_a_write_in_doubt_says_how_to_write_it(self):
        reason = self.refused(self.shell(f'BODY="{WORD}"; gh pr create --body "$BODY"'))
        self.assertIn("run the write alone", reason)


class UnsettledWrites(TwoRepos):
    """A file, folder, program or repo the line does not settle counts as any it may be. Each row says
    whether the call is refused."""

    def check(self, folder, rows, helper=HELPER):
        for name, tool, command, is_refused in rows:
            with self.subTest(name):
                event = {**self.shell(command, tool), "cwd": folder}
                self.assertEqual(self.refused(event, helper) is not None, is_refused)

    def test_a_file_that_cannot_be_found_yet_is_refused_unless_the_repo_is_private(self):
        self.check(self.repo, (
            ("folder in a variable", "Bash", 'D=.; gh pr create --title t --body-file "$D/msg.md"', True),
            ("commit message", "Bash", 'git commit -F "$F"', True),
            ("PowerShell variable", "PowerShell", "gh pr create --title t --body-file $f", True),
            ("API field", "Bash", 'gh api repos/o/public-tool/issues -F body=@"$F"', True),
            ("API input", "Bash", 'gh api repos/o/public-tool/issues --input "$F"', True),
            ("plain name in an unknown folder", "Bash",
             'cd "$DIR" && gh pr create -R o/public-tool --body-file body.md', True),
            ("file that is not there yet", "Bash",
             "npm run notes && gh release create v1 --notes-file dist/notes.md", True),
            ("file a later command of the line writes", "Bash",
             'make | tee build.log && gh pr create --title t --body-file "$F"', True),
            ("file beside the one the line writes", "Bash",
             'echo a > "$F.log"; gh pr create --title t --body-file "$F"', True),
            ("file the line adds to", "Bash", 'echo a >> "$F"; gh pr create --title t --body-file "$F"', True),
            ("folder git is given in a variable", "Bash", 'git -C "$DIR" commit -F msg.md', True),
            ("file printed for a person", "Bash", 'cat "$LOG"; gh pr create --title t --body "$(date)"', False),
            ("private repo by name", "Bash", 'gh pr create -R o/private-tool --body-file "$F"', False),
            ("file the line writes", "Bash",
             "cat > new.md <<'EOF'\nClean.\nEOF\ngh pr create --title t --body-file new.md", True),
            ("markup on standard input", "Bash",
             "gh pr create --title t --body-file - <<'EOF'\n<details> A <a@b.com>\nEOF", False),
            ("copy missing from one of two folders", "Bash",
             "npm run notes && cd quillmoor && gh release create v1 --notes-file body.md", True),
            ("file the line writes with the word", "Bash",
             f'F=$(mktemp); cat > "$F" <<EOF\n{WORD}\nEOF\ngh pr create --title t --body-file "$F"', True),
            ("API read that writes its answer", "Bash", 'gh api repos/o/public-tool/issues > "$F"', False)))
        self.check(self.private, (
            ("commit in a private repo", "Bash", 'git commit -F "$F"', False),
            ("pull request in a private repo", "Bash", 'gh pr create --title t --body-file "$F"', False)))

    def test_a_file_in_another_encoding_is_read_or_refused(self):
        self.set_words(f"{WORD}\nCafé\n")
        for name, data in (("wide.md", f"Notes on {WORD}.\n".encode("utf-16")),
                           ("clean-wide.md", "Clean.\n".encode("utf-16")),
                           ("ansi.md", "Work for Café.\n".encode("cp1252")),
                           ("long.md", "x " * 500_000 + WORD), ("logo.png", b"\x89PNG\r\n\x00\xff\xfe")):
            write(os.path.join(self.repo, name), data)
        self.check(self.repo, (
            ("UTF-16 body file", "Bash", "gh pr create --title t --body-file wide.md", True),
            ("clean UTF-16 body file", "Bash", "gh pr create --title t --body-file clean-wide.md", True),
            ("ANSI message file", "Bash", "git commit -F ansi.md", True),
            ("file past the limit", "Bash", "gh api repos/o/public-tool/issues --input long.md", True),
            ("UTF-16 file PowerShell reads", "PowerShell",
             "gh pr create --title t --body (Get-Content wide.md -Raw)", True),
            ("ANSI file PowerShell reads", "PowerShell",
             "gh pr create --title t --body (Get-Content ansi.md -Raw)", True),
            ("clean UTF-16 file PowerShell reads", "PowerShell",
             "gh pr create --title t --body (Get-Content clean-wide.md -Raw)", False),
            ("picture beside a write in doubt", "Bash", 'git add logo.png && git commit -m "$MSG"', False),
            ("UTF-16 body file to a private repo", "Bash",
             "gh pr create -R o/private-tool --title t --body-file wide.md", False)))

    def test_a_file_past_the_limit_is_refused_by_its_size(self):
        write(os.path.join(self.repo, "long.md"), "x " * 500_001)
        reason = self.refused(self.shell("gh pr create --title t --body-file long.md"))
        self.assertIn("at most a million bytes", reason)

    def test_a_character_written_as_an_escape_is_read(self):
        self.set_words("O'Brien\nCafé\nCORP\\tom\nR&D\\new team\n")
        by_number = "\\u{:04x}".format(ord("'"))
        write(os.path.join(self.repo, "accent.json"), json.dumps({"title": "t", "body": "Work for Café"}))
        write(os.path.join(self.repo, "quote.json"), '{"title": "t", "body": "Work for O' + by_number + 'Brien"}')
        write(os.path.join(self.repo, "clean.json"), json.dumps({"title": "t", "body": 'A "naïve" C:\\users\\x'}))
        write(os.path.join(self.repo, "login.json"), json.dumps({"title": "t", "body": "Ask CORP\\tom"}))
        write(os.path.join(self.repo, "line.json"), json.dumps({"title": "t", "body": "Ask:\nCORP\\tom"}))
        write(os.path.join(self.repo, "slashes.md"), "\\" * 400_000 + '\\"' * 200_000)
        write(os.path.join(self.repo, "digits.md"), "&#" + "1" * 5000 + ";")
        call = "gh api repos/o/public-tool/issues --input "
        self.check(self.repo, (
            ("accent in JSON", "Bash", call + "accent.json", True),
            ("apostrophe in JSON", "Bash", call + "quote.json", True),
            ("backslash before a letter in JSON", "Bash", call + "login.json", True),
            ("backslash before a letter after a line break in JSON", "Bash", call + "line.json", True),
            ("backslash before a letter after a PowerShell line break", "PowerShell",
             'gh pr create --title t --body "Ask:\x60nCORP\\tom"', True),
            ("entity beside a backslash", "Bash", "gh pr create --title t --body 'For R&amp;D\\new&nbsp;team'", True),
            ("every mark of a word written another way", "Bash",
             "gh pr create --title t --body 'For\\nR&#38;D&bsol;new\\tteam'", True),
            ("runs of backslashes and quotes", "Bash", "gh pr create --title t --body-file slashes.md", False),
            ("entity too long to be one", "Bash", "gh pr create --title t --body-file digits.md", False),
            ("other escapes in JSON", "Bash", call + "clean.json", False),
            ("HTML entity", "Bash", 'gh pr create --title t --body "Work for O&#39;Brien"', True)))

    def test_every_folder_a_write_may_run_in_counts(self):
        self.check(self.repo, (
            ("file in the second folder", "Bash",
             "ROOT=$(git rev-parse --show-toplevel); cd pkg && gh pr create --title t --body-file body.md", True),
            ("clean file in the only folder", "Bash", "gh pr create --title t --body-file body.md", False),
            ("cd in an if", "Bash",
             f'if [ -n "$X" ]; then cd "{self.private}"; fi; git commit -m {WORD}', True),
            ("cd in an if of several lines", "Bash",
             f'if [ -n "$X" ]\nthen\n  cd "{self.private}"\nfi\ngit commit -m {WORD}', True),
            ("cd after a test", "Bash", f'[ -f x ] && cd "{self.private}"; git commit -m {WORD}', True),
            ("cd after a failure", "Bash", f'make || cd "{self.private}"; git commit -m {WORD}', True),
            ("cd before an or", "Bash",
             f'test -d x && cd "{self.private}" || git commit -m {WORD}', True),
            ("cd in a list sent to the background", "Bash",
             f'cd "{self.private}" && sleep 1 &\ngit commit -m {WORD}', True),
            ("cd in a background list with the commit right after", "Bash",
             f'cd "{self.private}" && make&git commit -m {WORD}', True),
            ("sign beside quotes inside a default value", "Bash",
             f"cd \"{self.private}\" && echo \"${{X:-'\"'}}\"&git commit -m '{WORD}'", True),
            ("cd in a PowerShell background job", "PowerShell", f'cd "{self.private}" &\ngit commit -m {WORD}', True),
            ("PowerShell call after an opening cd", "PowerShell",
             f'cd "{self.private}"; & git commit -m {WORD} 2>&1', False),
            ("cd on the line after an and", "Bash",
             f'[ -d x ] && \\\ncd "{self.private}"\ngit commit -m {WORD}', True),
            ("sign in a message after an opening cd", "Bash",
             f'cd "{self.private}" && git commit -m "R&D for {WORD}"', False),
            ("cd that leaves when it fails", "Bash",
             f'set -e\ncd "{self.private}" || exit 1\ngit commit -m {WORD}', False),
            ("cd in a comment before one in an if", "Bash",
             f'# cd there\nif [ -d x ]; then cd "{self.private}"; fi; git commit -m {WORD}', True),
            ("cd in a pipe", "Bash", f'cd "{self.private}" | cat; git commit -m {WORD}', True),
            ("cd with its errors hidden", "Bash", f'cd "{self.private}" 2>&1; git commit -m {WORD}', False),
            ("cd that opens a list with the commit", "Bash",
             f'cd "{self.private}" && git add . && git commit -m {WORD}', False)))
        for name in ("api", "web"):
            os.makedirs(os.path.join(self.private, name))
        self.check(self.private, (
            ("two subshells of a private repo", "Bash",
             f"(cd api && npm test); (cd web && npm test); git commit -m {WORD}", True),
            ("subshell of a private repo", "Bash", f"(cd api && npm test); git commit -m {WORD}", False),
            ("folder the line makes under a name that is there", "Bash",
             f'mkdir -p "{self.home}"; cd "{self.home}" && git clone https://github.com/o/public-tool api '
             f"&& cd api && git commit -m {WORD}", True),
            ("back to the public folder", "Bash", f'cd "{self.public}"; cd -; git commit -m {WORD}', True),
            ("folder a clone makes", "Bash",
             f"gh repo clone o/public-tool && cd public-tool && gh issue create --title t --body {WORD}", True),
            ("script in a variable beside the commit", "Bash", f'"$PY" "$SCRIPT" build; git commit -m {WORD}', False)))

    def test_a_word_with_a_quote_in_it_is_found_as_the_program_gets_it(self):
        self.set_words("O'Brien\n")
        self.check(self.repo, (
            ("text beside a variable", "Bash", "git commit -m 'Work for O'\\''Brien '\"$TICKET\"", True),
            ("text beside a variable in a variable", "Bash",
             "BODY='Work for O'\\''Brien '\"$X\"; gh pr create --title t --body \"$BODY\"", True),
            ("text in a variable", "Bash",
             "BODY='Work for O'\\''Brien'; gh pr create --title t --body \"$BODY\"", True),
            ("PowerShell", "PowerShell", "gh pr create --title t --body 'Work for O''Brien'", True),
            ("PowerShell API field", "PowerShell",
             "gh api repos/o/public-tool/issues -f title='Work for O''Brien'", True),
            ("PowerShell field without a space", "PowerShell",
             "gh api repos/o/public-tool/issues -f title='O''Brien'", True),
            ("PowerShell text in a variable", "PowerShell",
             "$body = 'Work for O''Brien'; gh pr create --title t --body $body", True)))

    def test_a_repo_the_session_gives_gh_counts(self):
        with unittest.mock.patch.dict(os.environ, {"GH_REPO": "o/public-tool"}):
            self.check(self.private, (
                ("issue", "Bash", f"gh issue create --title t --body {WORD}", True),
                ("repo named by the write", "Bash",
                 f"gh issue create -R o/private-tool --title t --body {WORD}", False),
                ("commit", "Bash", f"git commit -m {WORD}", False)))

    def test_a_write_in_a_command_nobody_could_read_is_refused_in_any_repo(self):
        arrays = (
            ("commit", "Bash", 'A=(-a); git commit "${A[@]}" -m clean', True),
            ("API call", "Bash", 'A=(-f title=x); gh api repos/o/public-tool/issues "${A[@]}"', True),
            ("pull requests read in a loop", "Bash", 'A=(1 2); for n in "${A[@]}"; do gh pr view "$n"; done', False),
            ("log of a file named notes", "Bash", 'A=(--oneline); git log "${A[@]}" -- notes.md', False),
            ("merge base", "Bash", 'A=(a b); git merge-base "${A[@]}"', False),
            ("API read", "Bash", 'A=(--paginate); gh api repos/o/public-tool/issues "${A[@]}"', False),
            ("API read with its method", "Bash",
             'A=(--paginate); gh api -X GET repos/o/public-tool/issues "${A[@]}"', False))
        no_parser = (
            ("message file", "Bash", "git commit -F msg.md", True),
            ("file on the next line", "Bash", 'gh pr create --title t \\\n  --body-file "$F"', True),
            ("status", "Bash", "git status --porcelain", False),
            ("checks of a pull request", "Bash", "gh pr checks 5", False),
            ("another program", "Bash", "gh auth status; echo print", False))
        for folder in (self.repo, self.private):
            self.check(folder, arrays)
            self.check(folder, no_parser, helper=os.path.join(self.home, "none"))

    def test_a_file_that_cannot_be_found_is_named(self):
        reason = self.refused(self.shell('gh pr create --title t --body-file "$D/msg.md"'))
        self.assertIn("$D/msg.md", reason)
        self.assertIn("whole path", reason)


class HookInProcess(unittest.TestCase):
    """The hook loaded in process, with its one request function replaced by a fake."""

    def setUp(self):
        self.hook = load_hook()
        self.home = temp_folder(self)
        patch = unittest.mock.patch.dict(os.environ, {"HOME": self.home, "USERPROFILE": self.home})
        patch.start()
        self.addCleanup(patch.stop)
        self.answers = []
        self.asked = []
        self.hook.repos.fetch_answer = self.fake_fetch

    def fake_fetch(self, owner, name, timeout):
        self.asked.append((owner, name))
        return self.answers.pop(0) if self.answers else None

    def set_words(self, data):
        write(self.hook.repos.home_path(*self.hook.LIST_PARTS), data)

    def save_cache(self, repo, state, age):
        path = self.hook.repos.home_path(*self.hook.repos.STATE_PARTS, "visibility.json")
        write(path, json.dumps({"/".join(repo): {"visibility": state, "at": time.time() - age}}))


class MixedSpellings(HookInProcess):
    """A listed word is found however a page's entities and a JSON file's escapes write its characters."""

    WORDS = ("CORP\\tom", "clients\\Éclair", "O'Brien", "R&D\\new team", 'say "hi"', "a/b tool", "naïve😀co", "ΑΛΦΑΣ",
             "clients\\ubeda", "Ubeda Café", "D:\\Acme\\")
    STARTS = ("", "x ", "(", "_", "Ask:\n", "Ask:\\n", "Ask:\x60n", "\t", "—", "&lt;", "projects\\", 'a "')
    ENDS = ("", ".", " x", "\n", "_", "'", '"', "&gt;")
    GAPS = ("  ", "\n", "\\n", "\x60n", chr(0x2009), "&ensp;", "&Tab;", "&#8239;", "&NonBreakingSpace;")

    def on_page(self, character, pick):
        """One character as it is or as an HTML entity."""
        if character == " " and pick.random() < 0.7:
            return pick.choice(self.GAPS)
        return pick.choice((character, f"&#{ord(character)};", f"&#x{ord(character):X};"))

    def in_json(self, character, pick):
        """One character in one of the ways JSON allows."""
        units = character.encode("utf-16-be").hex()
        numbered = "".join("\\u" + units[at:at + 4] for at in range(0, len(units), 4))
        return pick.choice((json.dumps(character, ensure_ascii=False)[1:-1], numbered))

    def test_every_mix_of_spellings_is_found(self):
        seed = 20261230
        pick, words = random.Random(seed), self.hook.Words(self.WORDS)
        for _ in range(4000):
            word = pick.choice(self.WORDS)
            cased = word.replace("Σ", "ς") if pick.random() < 0.5 else word.swapcase()
            body = "".join(self.on_page(character, pick) for character in cased)
            body = pick.choice(self.STARTS) + body + pick.choice(self.ENDS)
            escaped = "".join(self.in_json(character, pick) for character in body)
            for text in (body, f'{{"title": "a \\" b\\\\", "body": "{escaped}", "draft": true}}'):
                self.assertIsNotNone(words.search(text), f"seed {seed}: {word} as {text}")


class AnswerMapping(HookInProcess):
    """What GitHub's answer means for a repo, from its status and body."""

    ROWS = (
        ("200 private false", (200, b'{"private": false}'), "public"),
        ("200 private true", (200, b'{"private": true}'), "private"),
        ("200 not JSON", (200, b"<html>"), None),
        ("200 without a private field", (200, b'{"id": 1}'), None),
        ("404", (404, b""), "hidden"),
        ("403", (403, b""), None),
        ("429", (429, b""), None),
        ("500", (500, b""), None),
        ("timeout", None, None),
    )

    def test_each_answer_gives_its_state(self):
        for index, (name, answer, expected) in enumerate(self.ROWS):
            with self.subTest(name):
                repo = ("o", f"row-{index}")
                self.answers = [answer]
                self.assertEqual(self.hook.repos.repo_visibility(repo, 5), expected)
                self.assertEqual(self.asked[-1], repo)


class CutCommands(HookInProcess):
    """Every command cut short after any word, which a parser may hand the hook."""

    COMMANDS = (
        ("git", "-C", "x", "-c", "y", "commit", "-aF", "f", "--", "p"),
        ("git", "notes", "--ref", "r", "add", "-m", "x"),
        ("gh", "-R", "o/r", "pr", "create", "--body-file", "f", "-t", "x"),
        ("gh", "api", "-iX", "POST", "repos/o/r/issues", "-F", "query=@f", "--input", "f"),
        ("env", "-C", "x", "A=1", "gh", "api", "-X", "POST", "graphql"),
        ("xargs", "-n", "1", "sudo", "-u", "git", "git", "commit", "-F", "f"),
        ("pushd", "x"), ("popd",), ("gh", "pr", "create", "--body", "x"),
    )

    def test_no_cut_command_makes_the_hook_raise(self):
        words_met = ({"dynamic": '"$X"', "shape": "\0", "canBeEmpty": True, "canBeMany": True},
                     {"dynamic": '"~$X left"', "shape": "~\0 left"}, "~" + chr(0xD83D))
        look = self.hook.repos.Lookups(self.home, time.monotonic() + 60, re.compile(WORD))
        for command, built in itertools.product(self.COMMANDS, words_met):
            for end in range(len(command) + 1):
                for words in ([*command[:end]], [*command[:end], built], [built, *command[1:end]]):
                    with self.subTest(words=words), unittest.mock.patch.object(
                            self.hook.writes, "parse_shell", lambda *_, words=words: ([words], [], None)):
                        for shell in ("bash", "powershell"):
                            plan = self.hook.writes.shell_plan("api.github.com " + " ".join(command), shell, look)
                            for _, resolve, _ in plan:
                                resolve(look)


class CachedAnswers(HookInProcess):
    """Saved answers: used for an hour without asking, and later only to keep refusing a write."""

    def test_a_fresh_saved_answer_is_used_without_asking(self):
        self.save_cache(("o", "public-tool"), "public", 60)
        self.assertEqual(self.hook.repos.repo_visibility(("o", "public-tool"), 5), "public")
        self.assertEqual(self.asked, [])

    def test_an_old_answer_counts_only_when_it_says_public(self):
        for state, expected in (("public", "public"), ("hidden", None)):
            with self.subTest(state):
                self.save_cache(("o", "public-tool"), state, 7200)
                self.assertEqual(self.hook.repos.repo_visibility(("o", "public-tool"), 5), expected)
                self.assertEqual(self.asked.pop(), ("o", "public-tool"))

    def test_an_old_answer_is_replaced_by_a_new_one(self):
        self.save_cache(("o", "public-tool"), "public", 7200)
        self.answers = [(200, b'{"private": true}')]
        self.assertEqual(self.hook.repos.repo_visibility(("o", "public-tool"), 5), "private")

    def test_an_answer_is_saved_with_its_time_and_reused(self):
        self.answers = [(404, b"")]
        self.assertEqual(self.hook.repos.repo_visibility(("o", "new-tool"), 5), "hidden")
        with open(self.hook.repos.home_path(*self.hook.repos.STATE_PARTS, "visibility.json"),
                  encoding="utf-8") as handle:
            saved = json.load(handle)["o/new-tool"]
        self.assertEqual((saved["visibility"], round(time.time() - saved["at"])), ("hidden", 0))
        self.assertEqual(self.hook.repos.repo_visibility(("o", "new-tool"), 5), "hidden")
        self.assertEqual(len(self.asked), 1)

    def test_no_answer_and_nothing_saved_gives_none(self):
        self.answers = [None]
        self.assertIsNone(self.hook.repos.repo_visibility(("o", "unknown-tool"), 5))


class LookupNames(GuardCase):
    """Only the repo a write goes to is asked about: no name from a copy or a listing."""

    def test_names_from_copies_listings_and_links_are_never_asked(self):
        self.git("-C", self.repo, "remote", "set-url", "origin", "https://github.com/o/private-tool")
        hook = load_hook()
        asked = []
        hook.repos.fetch_answer = lambda owner, name, timeout: asked.append((owner, name)) or None
        env = {"HOME": self.home, "USERPROFILE": self.home, "BINDWRIGHT_HELPER": HELPER}
        with unittest.mock.patch.dict(os.environ, env):
            words = hook.load_words()
            for command in (f"ls -R {WORD}/src && gh pr create --body clean",
                            f"cp -R clients/{WORD} out && gh pr create --body clean",
                            f'cp -R clients/{WORD} out && gh issue comment "$N" --body {WORD}',
                            f"gh issue comment 5 --body https://github.com/clients/{WORD}",
                            f'gh issue comment "$N" --body "see https://github.com/clients/{WORD}"'):
                with self.subTest(command):
                    look = hook.repos.Lookups(self.repo, time.monotonic() + 25, words)
                    self.assertIsNone(hook.plans.refusal(words, self.shell(command), look))
            for command in (f"gh pr merge $HOW https://github.com/clients/{WORD}/pull/5 -b {WORD}",
                            f'gh pr "$ACTION" 5 -b"Removed docs/{WORD}/parser"',
                            f"gh pr merge 5 -$METHOD -R o/private-tool -b {WORD}",
                            "gh pr merge 5 -$METHOD -R o/private-tool -dF none.md"):
                with self.subTest("a repo, an action or an option in a variable", command=command):
                    look = hook.repos.Lookups(self.repo, time.monotonic() + 25, words)
                    self.assertIn("not clear which repo", hook.plans.refusal(words, self.shell(command), look))
            client = os.path.join(self.home, "client").replace("\\", "/")
            self.git("init", "-q", client)
            self.git("-C", client, "remote", "add", "origin", f"https://github.com/clients/{WORD}")
            for name, command in (
                    ("GH_REPO of another command", f"GH_REPO=clients/{WORD} gh pr list; gh pr create --body {WORD}"),
                    ("folder of a subshell", f'(cd "{client}" && git log); gh issue create --body {WORD}')):
                with self.subTest(name):
                    look = hook.repos.Lookups(self.repo, time.monotonic() + 25, words)
                    self.assertIn("not clear which repo", hook.plans.refusal(words, self.shell(command), look))
            with self.subTest("folder of a subshell, from a folder without a repo on GitHub"):
                look = hook.repos.Lookups(self.home, time.monotonic() + 25, words)
                self.assertIn("not clear which repo", hook.plans.refusal(words, self.shell(command), look))
            with self.subTest("a command nobody could read"):
                look = hook.repos.Lookups(client, time.monotonic() + 25, words)
                command = 'A=(x); git -C ../other commit "${A[@]}" -m ok'
                self.assertIn("could not be read", hook.plans.refusal(words, self.shell(command), look))
        self.assertEqual(asked, [])


class Redirects(HookInProcess):
    """A redirect is followed only to the API host."""

    ROWS = (
        ("same host", "https://api.github.com/repositories/9", True),
        ("other host", "https://example.com/repos/o/r", False),
        ("plain http on the API host", "http://api.github.com/repos/o/r", False),
    )

    def test_redirects_are_followed_only_to_the_api_host(self):
        request = urllib.request.Request("https://api.github.com/repos/o/r")
        for name, newurl, expected in self.ROWS:
            with self.subTest(name):
                redirect = self.hook.repos.SameHostRedirects().redirect_request(
                    request, None, 301, "Moved", {}, newurl)
                self.assertEqual(redirect is not None, expected)


if __name__ == "__main__":
    unittest.main()
