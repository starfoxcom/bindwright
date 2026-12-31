"""Tests for the private-words guard, run as the hook process Claude Code starts it.

The process tests seed the visibility cache for the repos they name and send HTTPS through a dead
proxy, so no test reaches GitHub. The shell parser is the repo's own helper, named by
BINDWRIGHT_HELPER. The mapping tests load the hook in process and replace its one request function
with a fake. Run from the repo root: python tools/test_guard_private_words.py
"""

import importlib.util
import json
import os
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
        api = "https://api.github.com/repos/o/public-tool/issues"
        return (
            ("inline body", "Bash", f'gh pr create --title t --body "uses {WORD}" -R o/public-tool'),
            ("body file", "Bash", "gh pr create -R o/public-tool --body-file msg.md"),
            ("notes file", "Bash", "gh release create v1 -R o/public-tool --notes-file msg.md"),
            ("command substitution", "Bash", 'gh pr create -R o/public-tool --body "$(cat msg.md)"'),
            ("absolute quoted body file", "Bash",
             f'gh issue comment 5 -R o/public-tool --body-file "{msg}"'),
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
            ("curl body joined to -d", "Bash", f"curl -d{WORD} {api}"),
            ("git notes file", "Bash", "git notes add -F msg.md"),
            ("gh issue create on origin", "Bash", f"gh issue create --title t --body {WORD}"),
            ("gh api field", "Bash", f"gh api repos/o/public-tool/issues -f body={WORD}"),
            ("gh api quoted field", "Bash", f'gh api repos/o/public-tool/issues -F "body=see {WORD}"'),
            ("gh api file field", "Bash", "gh api repos/o/public-tool/issues -F body=@msg.md"),
            ("gh api slash value", "Bash", f'gh api -f "body=/{WORD} fix" repos/o/public-tool/issues'),
            ("gh api method and input", "Bash",
             "gh api --method POST repos/o/public-tool/issues --input msg.md"),
            ("gh api over two lines", "Bash",
             f"gh api \\\n  repos/o/public-tool/issues \\\n  -f body={WORD}"),
            ("curl data file", "Bash", f"curl -d @msg.md {api}"),
            ("curl body with a semicolon", "Bash", f"curl -d '{{\"body\":\"a; {WORD}\"}}' {api}"),
            ("curl address on the next line", "Bash", f"curl -X POST -d {WORD} \\\n  {api}"),
            ("PowerShell InFile", "PowerShell",
             f"Invoke-RestMethod -Method Post -Uri {api} -InFile msg.md"),
            ("PowerShell RestMethod body", "PowerShell",
             f"Invoke-RestMethod -Method Post -Uri {api} -Body '{WORD}'"),
            ("PowerShell Body", "PowerShell",
             f"Invoke-WebRequest -Method Post -Uri {api} -Body '{WORD}'"),
            ("PowerShell options in lower case", "PowerShell", f"irm {api} -method post -body '{WORD}'"),
            ("PowerShell body file", "PowerShell", "gh issue create --repo o/public-tool --body-file msg.md"),
            ("PowerShell gh body", "PowerShell", f"gh pr create -R o/public-tool --body '{WORD}'"),
            ("cd into the repo", "Bash", f'cd "{self.repo}" && git commit -m {WORD}'),
            ("API address with a port", "Bash", f"curl -d {WORD} {api.replace('.com', '.com:443')}"),
            ("API host with a last dot", "Bash", f"curl -d {WORD} {api.replace('.com', '.com.')}"),
            ("git -C the repo", "Bash", f'git -C "{self.repo}" commit -m {WORD}'),
            ("message starting with a path", "Bash", f'git commit -m "/{WORD} fix"'),
            ("--body value starting with a dot path", "Bash",
             f'gh pr create -R o/public-tool --body "./{WORD} x"'),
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
            ("cd from a run-time folder", "Bash", f'cd "$DIR" && git commit -m {WORD}'),
        )

    def passed_rows(self):
        """(name, tool, command) of commands that publish nothing to a public repo."""
        api = "https://api.github.com/repos/o/public-tool/issues"
        return (
            ("curl to another host beside an API read", "Bash",
             f"curl -X POST -d {WORD} https://example.com && curl {api}"),
            ("gh issue list -R public", "Bash", f"gh issue list --search {WORD} -R o/public-tool"),
            ("git log grep", "Bash", f"git log --grep {WORD}"),
            ("git tag list", "Bash", f'git tag -l "{WORD}*"'),
            ("private repo", "Bash", f"gh pr create --body {WORD} -R o/private-tool"),
            ("repo not found", "Bash", f"gh pr create --body {WORD} -R o/no-such-repo"),
            ("issue comment on a private URL", "Bash",
             f"gh issue comment https://github.com/o/private-tool/issues/5 --body {WORD}"),
            ("relative folder body file", "Bash",
             "gh issue comment 5 -R o/public-tool --body-file quillmoor/clean.md"),
            ("dot folder body file", "Bash",
             "gh issue comment 5 -R o/public-tool --body-file ./quillmoor/clean.md"),
            ("absolute folder body file", "Bash",
             f'gh issue comment 5 -R o/public-tool --body-file "{self.repo}/quillmoor/clean.md"'),
            ("clean body", "Bash", "gh pr create --body clean -R o/public-tool"),
            ("private repo with an attached option", "Bash", f"gh pr create -R=o/private-tool --body {WORD}"),
            ("clean body file with errors silenced", "Bash",
             f"cp -R clients/{WORD} out 2>/dev/null && gh pr create --body-file {WORD}/clean.md 2>&1"),
            ("clean body from a clean folder", "Bash", "cd pkg && gh pr create --body clean"),
            ("not a write", "Bash", f"echo {WORD} > notes.txt"),
            ("PowerShell read", "PowerShell", f"gh pr list --search {WORD}"),
            ("cp of a folder named for the word", "Bash",
             f'cp C:/Repos/{WORD}/a . && cp -r C:/Repos/{WORD}/b . && git commit -m "add a"'),
            ("quoted path argument with a space", "Bash",
             f'git add "C:/My Repos/{WORD}/a.txt" && git commit -m "add a"'),
            ("plain path argument after the message", "Bash", f"git commit -m clean -- {WORD}/file.txt"),
            ("body file in a folder named for the word", "Bash",
             f"gh pr create --body-file {WORD}/clean.md"),
            ("cp into a folder named for the word", "Bash",
             f"cp -R clients/{WORD} out && gh pr create --body clean"),
            ("gh api read with a word", "Bash", f"gh api -X GET search/issues -f q={WORD}"),
            ("curl search", "Bash", f'curl "https://api.github.com/search/issues?q={WORD}"'),
            ("PowerShell web read", "PowerShell", f"Invoke-RestMethod -Uri {api}?q={WORD}"),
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
            ("batch goes back to a page nobody listed", "browser_batch", {"actions": [
                {"name": "navigate", "input": {"url": "back", "tabId": 22}},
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
        api = "https://api.github.com/repos/o/public-tool/issues"
        return (
            ("word after an escaped line break in JSON", "Bash",
             f"curl -d '{{\"body\":\"Summary:\\n{WORD} fails\"}}' {api}"),
            ("word after an escaped line break in a JSON file", "Bash",
             "gh api repos/o/public-tool/issues --input lines.json"),
            ("word after an escaped line break in $'...'", "Bash",
             f"gh pr create --body $'Summary\\n{WORD} fails'"),
            ("word after a PowerShell line break", "PowerShell",
             f'gh pr create --body "Summary`n{WORD} fails"'),
            ("comment that holds a link", "Bash",
             f'gh issue close 5 --comment "{WORD} fixed in https://github.com/o/public-tool/pull/9"'),
            ("comment that links to a hidden repo", "Bash",
             f'gh pr close 5 -c "{WORD}, see https://github.com/o/private-tool/pull/9"'),
            ("file after a release switch", "Bash", "gh release create v2 -p -F msg.md"),
            ("file after a review switch", "Bash", "gh pr review 5 -r -F msg.md"),
            ("file after a merge switch", "Bash", "gh pr merge 5 -s -F msg.md"),
            ("body in a variable", "Bash", f'BODY="uses {WORD}"; gh pr create --body "$BODY"'),
            ("body in a PowerShell variable", "PowerShell",
             f"$body = @{{body='{WORD}'}} | ConvertTo-Json; Invoke-RestMethod -Method Post -Uri {api}"
             " -Body $body"),
            ("file name in a variable", "Bash", 'F=msg.md; git commit -F "$F"'),
            ("address in a variable", "Bash",
             f'API=https://api.github.com/repos/o/public-tool; curl -d {WORD} "$API/issues"'),
            ("quoted file in a substitution", "Bash", 'gh pr create --body "$(cat "msg.md")"'),
            ("file read by the shell", "Bash", 'gh pr create --body "$(<msg.md)"'),
            ("file after other text", "Bash", 'gh pr create --body "Intro $(cat msg.md)"'),
            ("file read by PowerShell", "PowerShell", "gh pr create --body (Get-Content msg.md -Raw)"),
            ("body from a redirected file", "Bash", "gh pr create --body-file - < msg.md"),
            ("API input from a redirected file", "Bash",
             "gh api repos/o/public-tool/issues --input - < lines.json"),
            ("clean file PowerShell rewrites", "PowerShell",
             f"Set-Content body.md '{WORD}'; gh pr create -F body.md"),
            ("clean file tee rewrites", "Bash", f"echo {WORD} | tee body.md && gh pr create -F body.md"),
            ("body piped in", "Bash", f"echo {WORD} | gh pr create --body-file -"),
            ("heredoc in --message=", "Bash",
             f"git commit --message=\"$(cat <<'EOF'\nuses {WORD}\nEOF\n)\""),
            ("heredoc joined to -m", "Bash", f"git commit -m\"$(cat <<'EOF'\nuses {WORD}\nEOF\n)\""),
            ("file joined to other switches", "Bash", "git commit -aFmsg.md"),
            ("field joined to a variable", "Bash",
             f'MSG={WORD}; gh api repos/o/public-tool/issues --raw-field=body="$MSG"'),
            ("fields in a variable", "Bash",
             f'ARGS="-f body={WORD}"; gh api repos/o/public-tool/issues $ARGS'),
            ("curl options in a variable", "Bash", f'OPTS="-d {WORD}"; curl $OPTS {api}'),
            ("curl options in a variable after a switch", "Bash",
             f'OPTS="-d {WORD}"; curl -s $OPTS {api}'),
            ("fields in a variable after a switch", "Bash",
             f'ARGS="-f body={WORD}"; gh api repos/o/public-tool/issues --silent $ARGS'),
            ("wget option quoted whole", "Bash", f'BODY={WORD}; wget "--post-data=$BODY" {api}'),
            ("joined curl.exe switches", "PowerShell", f"curl.exe -Ssd '{WORD}' {api}"),
            ("curl.exe options in a variable", "PowerShell",
             f"$o = '-d', '{WORD}'; curl.exe $o {api}"),
            ("API host in capitals", "Bash", f"curl -d {WORD} {api.replace('api.github', 'API.GitHub')}"),
            ("curl alias in PowerShell", "PowerShell", f"curl {api} -Method Post -Body '{WORD}'"),
            ("body that names the folder it is written in", "Bash",
             f"cd {self.public}/{WORD} && cat > body.md <<'EOF'\nRun it from {self.public}/{WORD}\nEOF\n"
             "gh pr create -F body.md"),
            ("file path in an API address", "Bash",
             f"gh api -X PUT repos/o/public-tool/contents/docs/{WORD}.md -f message=add"),
            ("file path in a curl address", "Bash", f"curl -X PUT -d x {api}/../contents/{WORD}.md"),
            ("curl body from a heredoc", "Bash", f"curl {api} -d @- <<EOF\n{WORD}\nEOF"),
            ("wget body file", "Bash", f"wget --method=POST --body-file=msg.md {api}"),
            ("curl named file", "Bash", f"curl --data-urlencode body@msg.md {api}"),
            ("curl form file with a type", "Bash", f"curl -F 'body=<msg.md;type=text/plain' {api}"),
            ("curl body that names a hidden repo", "Bash",
             f"curl -d '{WORD}, see https://api.github.com/repos/o/private-tool/x' {api}"),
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
            ("curl address in a variable beside a proxy", "Bash",
             "API=https://api.github.com/repos/o/public-tool; "
             f'curl -x http://proxy:3128 -d {WORD} "$API/issues"'),
            ("curl address in a variable after a switch", "Bash",
             f'curl -d {WORD} -e https://example.com -f "$API/issues" # api.github.com'),
            ("cmdlet address in a variable beside a proxy", "PowerShell",
             f'$u = "https://api.github.com/$p"; irm $u -Proxy http://proxy:3128 -Method Post -Body {WORD}'),
            ("curl address in a variable after a joined method", "Bash",
             f'API=https://api.github.com; curl -XPOST "$API/repos/o/public-tool/issues" -d {WORD}'),
            ("wget address in a variable after a switch", "Bash",
             f'U=https://api.github.com/$P; wget -b "$U" --post-data={WORD}'),
            ("curl address with a login", "Bash",
             f"curl -d {WORD} https://me:x@api.github.com/repos/o/public-tool/issues"),
            ("API method behind a joined switch", "Bash",
             f'gh api -iX POST "$URL" -f body={WORD}'),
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
            ("GraphQL change by curl", "Bash",
             f"curl -d '{{\"query\":\"mutation {{ add(body: {WORD}) }}\"}}' https://api.github.com/graphql"),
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
            ("curl address with a variable inside", "Bash",
             f'curl -d {WORD} "https://api.github.com/$P/issues"'),
            ("cd in a subshell after a quoted substitution", "Bash",
             f'ROOT="$(git rev-parse HEAD)"; (cd "{self.private}" && git log); git commit -m {WORD}'),
            ("cd in backticks", "Bash", f"ROOT=`cd {self.private} && pwd`; git commit -m {WORD}"),
            ("sudo as a user named git", "Bash", f"sudo -u git git commit -m {WORD}"),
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
        api = "https://api.github.com/repos/o/public-tool/issues"
        return (
            ("repo after a switch", "Bash", f"gh pr merge 5 -s -R o/public-tool -b {WORD}"),
            ("address after a switch", "Bash",
             f"gh pr merge -s https://github.com/o/public-tool/pull/5 -b {WORD}"),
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
            ("web request to an address of an API read", "Bash",
             "U=$(gh api repos/o/public-tool/issues/5 -q .comments_url); "
             f'curl -X POST -d {WORD} "$U"'),
            ("clone address cut to a page", "Bash",
             "URL=https://github.com/o/public-tool.git; "
             f'gh pr comment "${{URL%.git}}/pull/5" --body {WORD}'),
            ("repo option ending in .git", "Bash",
             f"gh issue create -R o/public-tool.git --title t --body {WORD}"),
            ("link that ends a sentence", "Bash",
             f'echo "See https://github.com/o/public-tool."; gh pr comment "$P" --body {WORD}'),
            ("bash list of options, which the parser cannot read", "Bash",
             f'A=(--repo o/public-tool --body {WORD}); gh pr create "${{A[@]}}"'),
            ("web address of another request", "Bash",
             f"U=$(curl -s {api}/5 | jq -r .comments_url); curl -d {WORD} "
             f"{api.replace('public', 'private')} \"$U\""),
            ("page address with the host in capitals", "Bash",
             f"gh pr comment https://GitHub.com/o/public-tool/pull/5 --body {WORD}"),
            ("pull request that reverts one", "Bash", f"gh pr revert 5 -R o/public-tool --body {WORD}"),
            ("second web address in a variable", "Bash",
             f"U={api}; curl -d {WORD} {api.replace('public', 'private')} \"$U\""),
            ("web address in a variable after a read", "Bash",
             f'curl -s https://api.github.com/rate_limit --next -d {WORD} "$U"'),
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
            ("PowerShell request to an address of an API read", "PowerShell",
             "$i = gh api repos/o/public-tool/issues/5 | ConvertFrom-Json; "
             f"irm $i.comments_url -Method Post -Body '{WORD}'"),
            ("PowerShell list written in place", "PowerShell",
             f"gh issue create --title t --body {WORD} '--repo','o/public-tool'"),
            ("public repo PowerShell sets in GH_REPO", "PowerShell",
             f"$env:GH_REPO = 'o/public-tool'; gh issue create --title t --body {WORD}"),
        )

    def allowed_rows(self):
        """(name, tool, command) of writes the same shapes must not refuse."""
        message = "\"$(cat <<'EOF'\nclean\nEOF\n)\""
        api = "https://api.github.com/repos/o/public-tool/issues"
        return (
            ("PowerShell read with headers", "PowerShell",
             f"Invoke-RestMethod {api} -Headers $h -OutFile C:/{WORD}/issues.json"),
            ("curl search", "Bash", f"curl -G -d labels={WORD} {api}"),
            ("curl read with a joined method", "Bash", f"curl -sX GET {api} -o {WORD}.json"),
            ("file a release adds", "Bash", "gh release create v1 file.txt --notes clean"),
            ("number in a variable in the private repo", "Bash",
             f'cd "{self.private}" && for N in 5 6; do gh issue comment "$N" --body {WORD}; done'),
            ("private API address with a number in a variable", "Bash",
             f'gh api "repos/o/private-tool/issues/$N/comments" -f body={WORD}'),
            ("private wget with a built output", "Bash",
             f'wget -qO "$OUT" --post-data={WORD} {api.replace("public", "private")}'),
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
            ("request to another site beside an API read", "Bash",
             f"gh api repos/o/public-tool -q .id; curl -d {WORD} https://example.com/hook"),
            ("PowerShell body in single quotes that links a public repo", "PowerShell",
             f"cd '{self.private}'; $body = '{WORD}, see https://github.com/o/public-tool/pull/9'; "
             "gh issue create --title t --body $body"),
            ("private API address after a read of it", "Bash",
             f'curl -s {api.replace("public", "private")}; '
             f'curl -d "$B {WORD}" -o "$OUT" {api.replace("public", "private")}'),
            ("private API address with built options", "Bash",
             f'curl -sS -H "Authorization: Bearer $T" -o "$OUT/a.json" -d {WORD} {api.replace("public", "private")}'),
            ("API read with plain switches", "Bash",
             f"gh api --paginate -i -X GET repos/o/public-tool/issues -f labels={WORD}"),
            ("API read with a built filter", "Bash",
             f'gh api "repos/o/public-tool/issues?q={WORD}" --jq "$FILTER"'),
            ("GraphQL read by curl", "Bash",
             f"curl -d '{{\"query\":\"{{ search(q: {WORD}) }}\"}}' https://api.github.com/graphql"),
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

    def test_text_a_command_hides_is_checked(self):
        for name, tool, command in self.text_rows():
            with self.subTest(name):
                self.assertIsNotNone(self.refused(self.shell(command, tool)))

    def test_writes_that_look_like_another_command_are_checked(self):
        for name, tool, command in self.command_rows():
            with self.subTest(name):
                self.assertIsNotNone(self.refused(self.shell(command, tool)))

    def test_writes_that_leave_the_private_repo_are_checked(self):
        for name, tool, command in self.private_rows():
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
        api = "https://api.github.com/repos/o/public-tool/issues"
        self.check(self.repo, (
            ("folder in a variable", "Bash", 'D=.; gh pr create --title t --body-file "$D/msg.md"', True),
            ("commit message", "Bash", 'git commit -F "$F"', True),
            ("PowerShell variable", "PowerShell", "gh pr create --title t --body-file $f", True),
            ("API field", "Bash", 'gh api repos/o/public-tool/issues -F body=@"$F"', True),
            ("API input", "Bash", 'gh api repos/o/public-tool/issues --input "$F"', True),
            ("curl data", "Bash", f'curl -d @"$F" {api}', True),
            ("PowerShell upload", "PowerShell", f"irm -Method Post -InFile $f {api}", True),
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
            ("token read from a file", "Bash",
             f'T=$(cat "$HOME/.token"); curl -H "Authorization: $T" -d t=1 {api}', False),
            ("file the line writes with the word", "Bash",
             f'F=$(mktemp); cat > "$F" <<EOF\n{WORD}\nEOF\ngh pr create --title t --body-file "$F"', True),
            ("curl file joined to several switches", "Bash", f'curl -sSd@"$F" {api}', True),
            ("curl upload joined to its option", "Bash", f'curl -T"$F" {api}', True),
            ("curl upload joined to a digit switch", "Bash", f'curl -4T"$F" {api}', True),
            ("curl text joined to a digit switch", "Bash", f'curl -4sSd "title={WORD}" {api}', True),
            ("curl text joined to a sign switch", "Bash", f'curl -#d "title={WORD}" {api}', True),
            ("curl upload that is not there yet", "Bash", f"npm run notes; curl -sTnotes.json {api}", True),
            ("wget file joined to its option", "Bash", f'wget --post-file="$F" {api}', True),
            ("API read that writes its answer", "Bash", 'gh api repos/o/public-tool/issues > "$F"', False),
            ("curl user name and wget time limit", "Bash",
             f"curl -u me@example.com -d t=1 {api}; wget -T 30 --post-data=t=1 {api}", False),
            ("PowerShell body without a file", "PowerShell", f"irm -Method Post -Body @{{t = 1}} {api}", False)))
        self.check(self.private, (
            ("commit in a private repo", "Bash", 'git commit -F "$F"', False),
            ("pull request in a private repo", "Bash", 'gh pr create --title t --body-file "$F"', False)))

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
             f"&& cd api && git commit -m {WORD}", True)))

    def test_a_word_with_a_quote_in_it_is_found_as_the_program_gets_it(self):
        self.set_words("O'Brien\n")
        self.check(self.repo, (
            ("program in a variable", "Bash", "\"$GH\" pr create --title t --body 'Work for O'\\''Brien'", True),
            ("text in a variable", "Bash",
             "BODY='Work for O'\\''Brien'; gh pr create --title t --body \"$BODY\"", True),
            ("PowerShell", "PowerShell", "& $gh pr create --title t --body 'Work for O''Brien'", True),
            ("PowerShell text in a variable", "PowerShell",
             "$body = 'Work for O''Brien'; gh pr create --title t --body $body", True)))

    def test_a_program_in_a_variable_is_named_as_the_cause(self):
        event = {**self.shell(f'"$GH" pr create --title t --body {WORD}'), "cwd": self.private}
        reason = self.refused(event)
        self.assertIn("write the program's name out", reason)
        self.assertNotIn("--repo", reason)

    def test_a_write_by_a_program_in_a_variable_goes_to_an_unknown_repo(self):
        write(os.path.join(self.repo, "my docs", "body.md"), f"Notes on {WORD}.\n")
        self.check(self.repo, (
            ("gh by its path", "Bash", f'GH="/c/Program Files/GitHub CLI/gh.exe"; "$GH" pr create --body {WORD}', True),
            ("gh in PowerShell", "PowerShell", f"$gh = 'gh.exe'; & $gh pr create --title t --body {WORD}", True),
            ("gh a command finds", "Bash", f"$(command -v gh) issue create --title t --body {WORD}", True),
            ("git behind a runner", "Bash", f'GIT=git; timeout 60 "$GIT" commit -m {WORD}', True),
            ("whole command", "Bash", f'CMD="gh pr create --title t --body {WORD}"; $CMD', True),
            ("command in front of its options", "Bash", f'GC="git commit"; $GC -m {WORD}', True),
            ("gh by its path in front of an option", "Bash",
             f'GH="/c/Program Files/GitHub CLI/gh.exe"; "$GH" --repo o/public-tool issue create --body {WORD}', True),
            ("gh in a folder built at run time", "Bash",
             f'GH="$HOME/.local/bin/gh"; "$GH" -R o/public-tool issue create --body {WORD}', True),
            ("gh a command finds, in a variable", "Bash",
             f'GH=$(command -v gh); "$GH" -R o/public-tool issue create --body {WORD}', True),
            ("folder a command prints inside the value", "Bash",
             f'GIT="git -C $(git rev-parse --show-toplevel)"; $GIT commit -m {WORD}', True),
            ("gh found or named", "Bash",
             f'GH=$(command -v gh || echo gh); $GH issue create -R o/public-tool --body {WORD}', True),
            ("whole command with a variable in it", "Bash",
             f'CMD="gh issue create -R $REPO --title t --body {WORD}"; $CMD', True),
            ("command cut after its group", "Bash", f'CMD="gh pr"; $CMD create --title t --body {WORD}', True),
            ("missing file inside the value", "Bash",
             'CMD="gh release create v1 --notes-file dist/notes.md"; npm run notes; $CMD', True),
            ("PowerShell lookup with an option", "PowerShell",
             f"$git = (Get-Command git -ErrorAction Stop).Source; & $git commit -m {WORD}", True),
            ("path of two variables", "Bash",
             f'BIN=/usr/local/bin; TOOL=gh; "$BIN/$TOOL" pr create --title t --body {WORD}', True),
            ("message file joined to its option", "Bash", "$SUDO git commit -Fmsg.md", True),
            ("body file joined to its option inside the value", "Bash", 'CMD="gh pr create -Fmsg.md"; $CMD', True),
            ("body file with a space in its path", "Bash",
             '"$GH" pr create --title t --body-file="my docs/body.md"', True),
            ("web text joined to its option", "Bash",
             f"\"$WGET\" --post-data='{{\"title\": \"{WORD} x\"}}' "
             "https://api.github.com/repos/o/public-tool/issues", True),
            ("API field joined to its option", "Bash",
             f'"$GH" api repos/o/public-tool/issues -f"body=see {WORD}"', True),
            ("address read with gh api", "Bash",
             f'URL=$(gh api repos/o/public-tool/issues/5 --jq .comments_url); "$CURL" -d "body={WORD}" "$URL"', True),
            ("command in the default of a variable", "Bash",
             f"${{CMD:-gh pr create}} --title t --body {WORD}", True),
            ("web request that sends a tag and a file", "Bash",
             '"$CURL" -d tag=v1 -d @"$F" https://api.github.com/repos/o/public-tool/releases', True),
            ("web program named in the value", "Bash",
             'CURL="nice curl"; $CURL -d @"$F" https://api.github.com/repos/o/public-tool/issues', True),
            ("list of my pull requests beside a web read", "Bash",
             '"$GH" pr list --author @me --json number; curl -s https://api.github.com/rate_limit', False),
            ("search beside an API read", "Bash", '"$GH" search prs --author @me --json number; gh api user', False),
            ("person assigned beside a web read", "Bash",
             '"$GH" pr create --title t --body clean --assignee @me && curl -s https://api.github.com/repos/o/r/pulls',
             False),
            ("gh.cmd", "Bash", f'GH=gh.cmd; "$GH" pr create --title t --body {WORD}', True),
            ("folder with git and a space in its name", "Bash",
             f'GH="/opt/git tools/bin/gh"; "$GH" pr create --title t --body {WORD}', True),
            ("runner in front of git", "Bash", f'GIT="sudo -u git git"; $GIT commit -m {WORD}', True),
            ("variable in front of the program", "Bash", f"$SUDO git commit -m {WORD}", True),
            ("web request", "Bash",
             f'CURL=curl; $CURL -d t={WORD} https://api.github.com/repos/o/public-tool/issues', True),
            ("message file beside a folder in the value", "Bash", 'GIT="git -C $DIR"; $GIT commit -F body.md', True),
            ("clean file", "Bash", '"$GH" pr create --title t --body-file body.md --assignee @me', False),
            ("clean commit through a variable", "Bash", 'GIT="git -C $DIR"; $GIT commit -m clean', False),
            ("read", "Bash", f'"$GH" pr list --search {WORD}', False),
            ("another program", "Bash", f'"$PY" build.py {WORD}; git merge-base a b', False)))
        self.check(self.private, (
            ("private repo", "Bash", f'"$GH" pr create --title t --body {WORD}', True),
            ("public folder inside the value", "Bash", f'GIT="git -C {self.public}"; $GIT commit -m {WORD}', True),
            ("public repo inside the value", "Bash",
             f'GH="gh -R o/public-tool"; $GH issue create --title t --body {WORD}', True),
            ("value held by another variable", "Bash", f'GIT=$TOOL; $GIT commit -m {WORD}', True),
            ("script in the folder git prints", "Bash",
             f'PY="$(git rev-parse --show-toplevel)/.venv/bin/python"; "$PY" -m pytest; git commit -m {WORD}', False),
            ("script given as text", "Bash", f'"$PY" -c "tag = 1; print(tag)"; git commit -m {WORD}', False),
            ("script in a folder named git", "Bash",
             f'PY="$HOME/git/bin/python"; "$PY" -m pytest; git commit -m {WORD}', False),
            ("back to the public folder", "Bash", f'cd "{self.public}"; cd -; git commit -m {WORD}', True),
            ("folder the line makes", "Bash",
             f"gh repo clone o/public-tool && cd public-tool && gh issue create --title t --body {WORD}", True),
            ("script beside a private commit", "Bash", f'"$PY" "$SCRIPT" build; git commit -m {WORD}', False)))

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
            ("web request", "Bash",
             'API=https://api.github.com; A=(-d x); curl "${A[@]}" "$API/repos/o/public-tool/issues"', True),
            ("pull requests read in a loop", "Bash", 'A=(1 2); for n in "${A[@]}"; do gh pr view "$n"; done', False),
            ("log of a file named notes", "Bash", 'A=(--oneline); git log "${A[@]}" -- notes.md', False),
            ("merge base", "Bash", 'A=(a b); git merge-base "${A[@]}"', False),
            ("API read", "Bash", 'A=(--paginate); gh api repos/o/public-tool/issues "${A[@]}"', False),
            ("web read with its method", "Bash",
             'A=(-H x); curl -X GET "${A[@]}" https://api.github.com/repos/o/public-tool', False),
            ("web read with its method last", "Bash",
             'A=(-H x); R=$(curl "${A[@]}" https://api.github.com/repos/o/r -X GET); echo "$R"', False),
            ("API read with its method", "Bash",
             'A=(--paginate); gh api -X GET repos/o/public-tool/issues "${A[@]}"', False),
            ("PowerShell web read", "PowerShell",
             "irm -Method Get https://api.github.com/repos/o/public-tool --% x", False),
            ("web read", "Bash",
             'A=(-H x); curl -fsSL "${A[@]}" https://api.github.com/repos/o/public-tool/releases', False))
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
        ("env", "-C", "x", "A=1", "curl", "-X", "POST", "--url", "https://api.github.com/graphql"),
        ("xargs", "-n", "1", "sudo", "-u", "git", "git", "commit", "-F", "f"),
        ("pushd", "x"), ("popd",), ("iwr", "-Uri", "https://api.github.com/repos/o/r", "-Body", "x"),
    )

    def test_no_cut_command_makes_the_hook_raise(self):
        built = {"dynamic": '"$X"', "shape": "\0", "canBeEmpty": True, "canBeMany": True}
        look = self.hook.repos.Lookups(self.home, time.monotonic() + 60, re.compile(WORD))
        for command in self.COMMANDS:
            for end in range(len(command) + 1):
                for words in ([*command[:end]], [*command[:end], built], [built, *command[1:end]]):
                    with self.subTest(words=words), unittest.mock.patch.object(
                            self.hook.writes, "parse_shell", lambda *_, words=words: ([words], [], None)):
                        for shell in ("bash", "powershell"):
                            plan = self.hook.writes.shell_plan("api.github.com " + " ".join(command), shell, look)
                            for _, resolve, _ in plan:
                                resolve(look)


class CachedAnswers(HookInProcess):
    """Saved answers: used for an hour without asking, and used when GitHub gives none."""

    def test_a_fresh_saved_answer_is_used_without_asking(self):
        self.save_cache(("o", "public-tool"), "public", 60)
        self.assertEqual(self.hook.repos.repo_visibility(("o", "public-tool"), 5), "public")
        self.assertEqual(self.asked, [])

    def test_an_old_answer_is_used_when_github_gives_none(self):
        self.save_cache(("o", "public-tool"), "hidden", 7200)
        self.answers = [None]
        self.assertEqual(self.hook.repos.repo_visibility(("o", "public-tool"), 5), "hidden")
        self.assertEqual(len(self.asked), 1)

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
            with self.subTest("a page address the write may go to"):
                look = hook.repos.Lookups(self.repo, time.monotonic() + 25, words)
                command = f"gh pr merge -s https://github.com/clients/{WORD}/pull/5 -b {WORD}"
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
            with self.subTest("repo in one value of a variable"):
                look = hook.repos.Lookups(self.repo, time.monotonic() + 25, words)
                command = f'if [ -n "$X" ]; then GH="gh -R clients/{WORD}"; else GH=gh; fi; $GH pr create --body {WORD}'
                self.assertIn("program is in a variable", hook.plans.refusal(words, self.shell(command), look))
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
