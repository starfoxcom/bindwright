"""Tests for the private-words sweep, engine/private_words_sweep.py, with gh faked.

Every gh call goes to FakeGithub. It answers from a made-up repo and refuses any call it has no
rule for, any call that holds the listed word and any nodes query past 100 ids, so no test reaches
GitHub. Run from the repo root: python -m unittest tools/test_guard_private_words_sweep.py
"""

import importlib.util
import json
import os
import sys
import unittest
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from temp_folder import temp_folder  # noqa: E402

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SWEEP = os.path.join(REPO_ROOT, "engine", "private_words_sweep.py")
WORD = "quillmoor"
REPO = "o/app"
EDITED = "2026-01-02T00:00:00Z"
GH_FILE = "gh.exe" if os.name == "nt" else "gh"
LISTING_KEYS = ("issues", "issues/comments", "pulls/comments", "comments", "releases")
QUERY_KEYS = ("lastEditedAt", "userContentEdits", "pullRequests")


def load_sweep():
    """The sweep module loaded in process; its main does not run."""
    spec = importlib.util.spec_from_file_location("private_words_sweep", SWEEP)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SWEEP_MODULE = load_sweep()


def write(path, text, encoding="utf-8"):
    """Writes text to path, making its folder."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding=encoding) as handle:
        handle.write(text)


def url(node_id):
    """The made-up link of a text."""
    return f"https://github.com/{REPO}/item/{node_id}"


def row(node_id, kind, fields):
    """A listing row as its jq filter prints it: [node id, url, kind, [where, text] fields]."""
    return [node_id, url(node_id), kind, fields]


def review(node_id, body):
    return {"id": node_id, "url": url(node_id), "body": body}


def pull(node_id, reviews, has_next=False):
    """A pull request with its reviews, as the reviews query returns it."""
    return {"url": url(node_id),
            "reviews": {"pageInfo": {"hasNextPage": has_next}, "nodes": reviews}}


def edit(diff, deleted_at=None):
    """One revision of a text, as the edit history query returns it."""
    return {"editedAt": EDITED, "deletedAt": deleted_at, "diff": diff}


def history(*revisions, has_next=False):
    """A text's edit history, newest first: the first revision is the live text."""
    return {"lastEditedAt": EDITED, "hasNextPage": has_next, "revisions": list(revisions)}


def found(kind, where, node_id, edited_at=None):
    """The entry the sweep reports for the listed word in one text."""
    entry = {"kind": kind, "where": where, "word": WORD, "url": url(node_id)}
    if edited_at is not None:
        entry["editedAt"] = edited_at
    return entry


class FakeRun:
    """What a gh call gives back: its output lines, its exit code and its last error line."""

    def __init__(self, lines, code=0, why=""):
        self.output = lines
        self.code = code
        self.why = why

    def lines(self):
        return iter(self.output)

    def finish(self):
        return self.code, self.why


class FakeGithub:
    """Stands in for gh, answering from one made-up repo.

    listings: rows by listing key, as the jq filter prints them. failing: listing keys that exit 1
    after their rows. cut: listing keys whose last row breaks off. pull_pages: pages of pull requests
    with their reviews. histories: node id -> its edit history, its revisions None when GitHub gives
    none. gone: node ids that no longer exist. broken: node ids whose history query always fails.
    fail_times: query key -> how many calls fail before one works.
    """

    def __init__(self):
        self.listings = {}
        self.failing = {}
        self.cut = set()
        self.pull_pages = [[]]
        self.histories = {}
        self.gone = set()
        self.broken = set()
        self.fail_times = {}
        self.repo_error = ""

    def __call__(self, program, args):
        for arg in args:
            if WORD in arg.casefold():
                raise AssertionError(f"a listed word was sent: {arg}")
        if args[:2] == ["api", f"repos/{REPO}"]:
            return FakeRun([REPO], 1, self.repo_error) if self.repo_error else FakeRun([REPO])
        if args[1:2] == ["graphql"]:
            return self.graphql(args)
        if "--paginate" in args:
            return self.listing(args[args.index("--paginate") + 1])
        raise AssertionError(f"no rule for gh {args}")

    def listing(self, url_path):
        key = url_path.split("?")[0][len(f"repos/{REPO}/"):]
        if key not in LISTING_KEYS:
            raise AssertionError(f"no rule for the listing {key}")
        lines = [json.dumps(item) for item in self.listings.get(key, [])]
        if key in self.cut:
            lines.append('["I9", "https://git')
        if key in self.failing:
            return FakeRun([*lines, '{"message": "Server Error", "status": "500"}'], 1,
                           self.failing[key])
        return FakeRun(lines)

    def graphql(self, args):
        query = next(arg for arg in args if arg.startswith("query="))
        key = next(name for name in QUERY_KEYS if name in query)
        if self.fail_times.get(key):
            self.fail_times[key] -= 1
            return FakeRun([], 1, "HTTP 502: Bad Gateway")
        if key == "pullRequests":
            return self.reviews(args)
        ids = [arg[len("ids[]="):] for arg in args if arg.startswith("ids[]=")]
        if len(ids) > 100:
            raise AssertionError("more than 100 ids in one nodes query")
        if key == "lastEditedAt":
            return self.nodes(ids, lambda node_id: {
                "lastEditedAt": self.histories.get(node_id, {}).get("lastEditedAt")})
        if any(node_id in self.broken for node_id in ids):
            answer = {"data": None, "errors": [{"type": "INTERNAL", "message": "boom"}]}
            return FakeRun([json.dumps(answer)], 1, "HTTP 500: boom")
        return self.nodes(ids, self.revisions_of)

    def revisions_of(self, node_id):
        history_of = self.histories[node_id]
        if history_of["revisions"] is None:
            return {"userContentEdits": None}
        return {"userContentEdits": {"pageInfo": {"hasNextPage": history_of["hasNextPage"]},
                                     "nodes": history_of["revisions"]}}

    def nodes(self, ids, body_of):
        """Answers a nodes query; a gone id comes back null with a NOT_FOUND error."""
        nodes, errors = [], []
        for index, node_id in enumerate(ids):
            if node_id in self.gone:
                nodes.append(None)
                errors.append({"type": "NOT_FOUND", "path": ["nodes", index],
                               "message": "Could not resolve to a node"})
            else:
                nodes.append({"id": node_id, **body_of(node_id)})
        answer = {"data": {"nodes": nodes}}
        if errors:
            answer["errors"] = errors
            return FakeRun([json.dumps(answer)], 1, "gh: Could not resolve to a node")
        return FakeRun([json.dumps(answer)])

    def reviews(self, args):
        cursor = next((arg[len("c="):] for arg in args if arg.startswith("c=")), "0")
        index = int(cursor)
        page = {"pageInfo": {"hasNextPage": index + 1 < len(self.pull_pages),
                             "endCursor": str(index + 1)},
                "nodes": self.pull_pages[index]}
        return FakeRun([json.dumps({"data": {"repository": {"pullRequests": page}}})])


class SweepCase(unittest.TestCase):
    """A session folder, a home with the word list, a gh on PATH, and FakeGithub in place of gh."""

    def setUp(self):
        root = temp_folder(self)
        self.home = os.path.join(root, "home")
        self.session = os.path.join(root, "session")
        bin_folder = os.path.join(root, "bin")
        os.makedirs(self.session)
        write(os.path.join(bin_folder, GH_FILE), "")
        os.chmod(os.path.join(bin_folder, GH_FILE), 0o755)
        write(self.list_path(), f"{WORD}\n")
        environment = unittest.mock.patch.dict(os.environ, {
            "HOME": self.home, "USERPROFILE": self.home, "PATH": bin_folder})
        environment.start()
        self.addCleanup(environment.stop)
        self.github = FakeGithub()
        starter = unittest.mock.patch.object(SWEEP_MODULE, "start_gh", self.github)
        starter.start()
        self.addCleanup(starter.stop)

    def list_path(self):
        return os.path.join(self.home, ".bindwright", "private-words.txt")

    def sweep(self, argv=(REPO,)):
        """Runs the sweep on argv; returns its report and exit code."""
        return SWEEP_MODULE.main(list(argv), self.session)


class SweepFindsTests(SweepCase):

    def test_each_kind_and_place_is_reported(self):
        cases = [
            ("issue title", "issues", "issue", "title",
             [["title", f"{WORD} plan"], ["body", None]]),
            ("issue body", "issues", "issue", "body",
             [["title", "plan"], ["body", f"Notes {WORD}."]]),
            ("pull request body", "issues", "pull request", "body",
             [["title", "plan"], ["body", WORD]]),
            ("issue comment", "issues/comments", "comment", "body", [["body", WORD]]),
            ("review comment", "pulls/comments", "review comment", "body", [["body", WORD]]),
            ("commit comment", "comments", "commit comment", "body", [["body", WORD]]),
            ("release tag", "releases", "release", "tag",
             [["tag", WORD], ["title", "v1"], ["body", None]]),
            ("release name", "releases", "release", "title",
             [["tag", "v1"], ["title", WORD], ["body", None]]),
            ("release notes", "releases", "release", "body",
             [["tag", "v1"], ["title", "v1"], ["body", WORD]]),
        ]
        for name, key, kind, where, fields in cases:
            with self.subTest(name):
                self.github.listings = {key: [row("N1", kind, fields)]}
                report, code = self.sweep()
                self.assertEqual((code, report["found"], report["unread"]),
                                 (0, [found(kind, where, "N1")], []))

    def test_review_bodies_are_checked(self):
        self.github.pull_pages = [[pull("P1", [review("R1", WORD)])]]
        report, _ = self.sweep()
        self.assertEqual(report["found"], [found("review", "body", "R1")])

    def test_reviews_are_read_across_pages(self):
        self.github.pull_pages = [[pull("P1", [review("R1", "Plain.")])],
                                  [pull("P2", [review("R2", WORD)])]]
        report, _ = self.sweep()
        self.assertEqual(report["found"], [found("review", "body", "R2")])
        self.assertEqual(report["checked"]["texts"], 2)

    def test_a_listed_word_is_reported_once_per_text_whatever_its_case(self):
        text = f"{WORD.title()} and {WORD.upper()}"
        self.github.listings = {"issues/comments": [row("C1", "comment", [["body", text]])]}
        report, _ = self.sweep()
        self.assertEqual(report["found"], [found("comment", "body", "C1")])

    def test_each_entry_a_text_holds_is_reported_once_as_the_list_spells_it(self):
        write(self.list_path(), "Quill\nQuill Labs\nOther\nWeiß\nWeiss\nQuill Labs\n")
        text = "Quill Labs, quill\n labs, QUILL&nbsp;LABS and Weiß"
        self.github.listings = {"issues/comments": [row("C1", "comment", [["body", text]])]}
        report, _ = self.sweep()
        self.assertEqual([entry["word"] for entry in report["found"]], ["Quill", "Quill Labs", "Weiß"])

    def test_a_word_behind_an_html_entity_is_found_as_the_page_shows_it(self):
        text = WORD.replace("m", "&#109;")
        self.github.listings = {"issues/comments": [row("C1", "comment", [["body", text]])]}
        report, _ = self.sweep()
        self.assertEqual(report["found"], [found("comment", "body", "C1")])

    def test_a_null_body_is_skipped(self):
        self.github.listings = {"issues": [row("I1", "issue", [["title", "plan"], ["body", None]])]}
        report, _ = self.sweep()
        self.assertEqual((report["found"], report["checked"]["texts"]), ([], 1))


class EditHistoryTests(SweepCase):

    def test_old_revision_is_found_though_the_live_text_is_clean(self):
        self.github.listings = {"issues/comments": [row("C1", "comment", [["body", "Plain."]])]}
        self.github.histories = {"C1": history(edit("Plain."), edit(f"Old {WORD}."))}
        report, _ = self.sweep()
        self.assertEqual((report["found"], report["checked"]),
                         ([found("comment", "old revision", "C1", EDITED)],
                          {"texts": 1, "revisions": 1}))

    def test_newest_revision_is_not_reported_twice(self):
        live = [["body", f"Live {WORD}."]]
        self.github.listings = {"issues/comments": [row("C1", "comment", live)]}
        self.github.histories = {"C1": history(edit(f"Live {WORD}."), edit("Plain."))}
        report, _ = self.sweep()
        self.assertEqual(report["found"], [found("comment", "body", "C1")])

    def test_a_deleted_revision_is_skipped(self):
        self.github.listings = {"issues/comments": [row("C1", "comment", [["body", "Plain."]])]}
        self.github.histories = {"C1": history(
            edit("Plain."), edit(WORD, deleted_at=EDITED), edit(None, deleted_at=EDITED))}
        report, _ = self.sweep()
        self.assertEqual((report["found"], report["unread"], report["checked"]["revisions"]),
                         ([], [], 0))

    def test_a_history_github_does_not_give_is_unread_and_the_rest_is_read(self):
        old = edit(f"Old {WORD}.")
        rows = (
            ("a version without its text", history(edit("Plain."), edit(None), old),
             "GitHub gave no text"),
            ("an edited text without a history", {"lastEditedAt": EDITED, "revisions": None},
             "GitHub gave no history"),
            ("a text that is gone", None, "GitHub no longer shows"))
        for name, given, why in rows:
            with self.subTest(name):
                self.github.listings = {"issues/comments": [
                    row(node, "comment", [["body", "Plain."]]) for node in ("C9", "C1")]}
                self.github.histories = {"C9": given or {}, "C1": history(edit("Plain."), old)}
                self.github.gone = set() if given else {"C9"}
                report, _ = self.sweep()
                self.assertIn(found("comment", "old revision", "C1", EDITED), report["found"])
                self.assertEqual([(entry["what"], entry["url"]) for entry in report["unread"]],
                                 [("earlier versions of a comment", url("C9"))])
                self.assertIn(why, report["unread"][0]["why"])

    def test_more_than_100_revisions_are_unread_past_the_first_page(self):
        self.github.listings = {"issues/comments": [row("C1", "comment", [["body", "Plain."]])]}
        self.github.histories = {"C1": history(edit("Plain."), edit(f"Old {WORD}."), has_next=True)}
        report, _ = self.sweep()
        self.assertEqual((report["found"], report["unread"]), (
            [found("comment", "old revision", "C1", EDITED)],
            [{"what": "earlier versions of a comment", "why": "more than 100 revisions",
              "url": url("C1")}]))

    def test_a_failed_history_batch_is_unread_and_other_batches_are_read(self):
        rows = [row(f"C{n}", "comment", [["body", "Plain."]]) for n in range(11)]
        self.github.listings = {"issues/comments": rows}
        self.github.histories = {
            f"C{n}": history(edit("Plain."), edit("Older.")) for n in range(11)}
        self.github.histories["C10"] = history(edit("Plain."), edit(f"Old {WORD}."))
        self.github.broken = {"C0"}
        report, _ = self.sweep()
        self.assertEqual((report["found"], report["unread"]), (
            [found("comment", "old revision", "C10", EDITED)],
            [{"what": "edit history of texts", "why": "HTTP 500: boom"}]))

class ListingFailureTests(SweepCase):

    def test_a_failed_listing_keeps_what_it_read_and_is_unread(self):
        self.github.listings = {"issues": [row("I1", "issue", [["title", "plan"], ["body", WORD]])],
                                "pulls/comments": [row("P1", "review comment", [["body", WORD]])]}
        self.github.failing = {"pulls/comments": "HTTP 500: boom"}
        report, code = self.sweep()
        self.assertEqual((code, report["found"], report["unread"]), (0, [
            found("issue", "body", "I1"), found("review comment", "body", "P1")],
            [{"what": "review comments on pull requests", "why": "HTTP 500: boom"}]))

    def test_a_listing_that_breaks_off_keeps_what_it_read_and_is_unread(self):
        self.github.listings = {"issues": [row("I1", "issue", [["title", "plan"], ["body", WORD]])]}
        self.github.cut = {"issues"}
        report, code = self.sweep()
        self.assertEqual((code, report["found"], report["unread"]), (
            0, [found("issue", "body", "I1")],
            [{"what": "issues and pull requests", "why": "gh's answer was cut off"}]))

    def test_a_call_that_fails_once_is_tried_again(self):
        self.github.fail_times = {"pullRequests": 1}
        self.github.pull_pages = [[pull("P1", [review("R1", WORD)])]]
        report, _ = self.sweep()
        self.assertEqual((report["found"], report["unread"]), ([found("review", "body", "R1")], []))

    def test_a_pull_request_with_over_100_reviews_is_unread(self):
        self.github.pull_pages = [[pull("P1", [review("R1", WORD)], has_next=True)]]
        report, _ = self.sweep()
        self.assertEqual((report["found"], report["unread"]), (
            [found("review", "body", "R1")],
            [{"what": "reviews on a pull request", "why": "more than 100 reviews",
              "url": url("P1")}]))


class RefusalTests(SweepCase):

    def test_bad_arguments_are_refused(self):
        cases = [("no argument", []), ("two arguments", [REPO, "o/x"]),
                 ("no slash", ["app"]), ("three parts", ["o/app/x"])]
        for name, argv in cases:
            with self.subTest(name):
                report, code = self.sweep(argv)
                self.assertEqual(code, 1)
                self.assertIn("owner/repo", report["error"])

    def test_a_missing_or_empty_word_list_is_refused(self):
        os.remove(self.list_path())
        for name, text in [("missing", None), ("empty", "# a note only\n\n")]:
            with self.subTest(name):
                if text is not None:
                    write(self.list_path(), text)
                report, code = self.sweep()
                self.assertEqual(code, 1)
                self.assertIn("private-words.txt", report["error"])

    def test_a_word_list_that_is_not_utf_8_is_refused(self):
        write(self.list_path(), f"{WORD}\n", "utf-16")
        report, code = self.sweep()
        self.assertEqual(code, 1)
        self.assertIn("cannot be read", report["error"])

    def test_gh_must_be_found_outside_the_repo(self):
        with unittest.mock.patch.dict(os.environ, {"PATH": ""}):
            report, code = self.sweep()
        self.assertEqual(code, 1)
        self.assertIn("gh was not found", report["error"])

    def test_an_unreadable_repo_is_refused_with_gh_last_line(self):
        self.github.repo_error = "HTTP 404: Not Found"
        report, code = self.sweep()
        self.assertEqual(code, 1)
        self.assertIn("could not be read", report["error"])
        self.assertIn("HTTP 404: Not Found", report["error"])


if __name__ == "__main__":
    unittest.main()
