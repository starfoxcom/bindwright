"""Tests for the private-words guard, run as the hook process Claude Code starts it.

The process tests seed the visibility cache for the repos they name and send HTTPS through a dead
proxy, so no test reaches GitHub. The shell parser is the repo's own helper, named by
BINDWRIGHT_HELPER. The mapping tests load the hook in process and replace its one request function
with a fake. Run from the repo root: python tools/test_guard_private_words.py
"""

import importlib.util
import json
import os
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
         "quillmoor/private-tool": "hidden"}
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
    """The hook module loaded in process; its main does not run."""
    spec = importlib.util.spec_from_file_location("private_words", HOOK)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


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
            ("a command the parser cannot read", "Bash", f"git commit -m {WORD} $("),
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
        self.hook.fetch_answer = self.fake_fetch

    def fake_fetch(self, owner, name, timeout):
        self.asked.append((owner, name))
        return self.answers.pop(0) if self.answers else None

    def set_words(self, data):
        write(self.hook.home_path(*self.hook.LIST_PARTS), data)

    def save_cache(self, repo, state, age):
        path = self.hook.home_path(*self.hook.STATE_PARTS, "visibility.json")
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
                self.assertEqual(self.hook.repo_visibility(repo, 5), expected)
                self.assertEqual(self.asked[-1], repo)


class CachedAnswers(HookInProcess):
    """Saved answers: used for an hour without asking, and used when GitHub gives none."""

    def test_a_fresh_saved_answer_is_used_without_asking(self):
        self.save_cache(("o", "public-tool"), "public", 60)
        self.assertEqual(self.hook.repo_visibility(("o", "public-tool"), 5), "public")
        self.assertEqual(self.asked, [])

    def test_an_old_answer_is_used_when_github_gives_none(self):
        self.save_cache(("o", "public-tool"), "hidden", 7200)
        self.answers = [None]
        self.assertEqual(self.hook.repo_visibility(("o", "public-tool"), 5), "hidden")
        self.assertEqual(len(self.asked), 1)

    def test_an_old_answer_is_replaced_by_a_new_one(self):
        self.save_cache(("o", "public-tool"), "public", 7200)
        self.answers = [(200, b'{"private": true}')]
        self.assertEqual(self.hook.repo_visibility(("o", "public-tool"), 5), "private")

    def test_an_answer_is_saved_with_its_time_and_reused(self):
        self.answers = [(404, b"")]
        self.assertEqual(self.hook.repo_visibility(("o", "new-tool"), 5), "hidden")
        with open(self.hook.home_path(*self.hook.STATE_PARTS, "visibility.json"),
                  encoding="utf-8") as handle:
            saved = json.load(handle)["o/new-tool"]
        self.assertEqual((saved["visibility"], round(time.time() - saved["at"])), ("hidden", 0))
        self.assertEqual(self.hook.repo_visibility(("o", "new-tool"), 5), "hidden")
        self.assertEqual(len(self.asked), 1)

    def test_no_answer_and_nothing_saved_gives_none(self):
        self.answers = [None]
        self.assertIsNone(self.hook.repo_visibility(("o", "unknown-tool"), 5))


class LookupNames(GuardCase):
    """Only the repo a write goes to is asked about: no name from a copy or a listing."""

    def test_names_from_copies_and_listings_are_never_asked(self):
        hook = load_hook()
        asked = []
        hook.fetch_answer = lambda owner, name, timeout: asked.append((owner, name)) or None
        env = {"HOME": self.home, "USERPROFILE": self.home, "BINDWRIGHT_HELPER": HELPER}
        with unittest.mock.patch.dict(os.environ, env):
            words = hook.load_words()
            for command in (f"ls -R {WORD}/src && gh pr create --body clean",
                            f"cp -R clients/{WORD} out && gh pr create --body clean"):
                with self.subTest(command):
                    look = hook.Lookups(self.repo, time.monotonic() + 25)
                    self.assertIsNone(hook.refusal(words, self.shell(command), look))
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
                redirect = self.hook.SameHostRedirects().redirect_request(
                    request, None, 301, "Moved", {}, newurl)
                self.assertEqual(redirect is not None, expected)


if __name__ == "__main__":
    unittest.main()
