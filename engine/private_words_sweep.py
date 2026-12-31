"""Lists the texts of a GitHub repo that hold a word from the private word list, with links.

Read only: nothing on GitHub changes and no file is written. Run it with the repo name:
    python engine/private_words_sweep.py <owner>/<repo>
The word list and the gh lookup are the guard hook's, and no listed word is sent to GitHub. The
output is one JSON object: the texts found, the earlier versions of edited texts found, and what
could not be read.
"""

import importlib.util
import json
import os
import subprocess
import sys
import tempfile

GUARD_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "_core",
                          "global-template", "hooks", "private-words.py")
WORD_LIST = "~/.bindwright/private-words.txt"
PAGE_SIZE = 100
NODE_BATCH = 100
EDIT_BATCH = 10
TRIES = 2
ISSUE_JQ = ('.[] | [.node_id, .html_url, (if .pull_request then "pull request" else "issue" end), '
            '[["title", .title], ["body", .body]]] | @json')
RELEASE_JQ = ('.[] | [.node_id, .html_url, "release", '
              '[["tag", .tag_name], ["title", .name], ["body", .body]]] | @json')
REVIEWS_QUERY = ("query($o:String!,$r:String!,$c:String){repository(owner:$o,name:$r){"
                 "pullRequests(first:50,after:$c){pageInfo{hasNextPage endCursor} nodes{url "
                 "reviews(first:100){pageInfo{hasNextPage} nodes{id url body}}}}}}")
EDIT_DATES_QUERY = "query($ids:[ID!]!){nodes(ids:$ids){id ... on Comment{lastEditedAt}}}"
EDITS_QUERY = ("query($ids:[ID!]!){nodes(ids:$ids){id ... on Comment{"
               "userContentEdits(first:100){pageInfo{hasNextPage} "
               "nodes{editedAt deletedAt diff}}}}}")


def body_jq(kind):
    """A jq filter printing a comment as [node id, url, kind, fields]; a field is [where, text]."""
    return f'.[] | [.node_id, .html_url, "{kind}", [["body", .body]]] | @json'


# (path under the repo, jq filter, what a reader sees when the listing is unread)
LISTINGS = (
    ("issues?state=all", ISSUE_JQ, "issues and pull requests"),
    ("issues/comments", body_jq("comment"), "comments on issues and pull requests"),
    ("pulls/comments", body_jq("review comment"), "review comments on pull requests"),
    ("comments", body_jq("commit comment"), "comments on commits"),
    ("releases", RELEASE_JQ, "releases"),
)


def load_guard():
    """The guard hook loaded in process for its word list, with its repo lookups; its main does not
    run."""
    spec = importlib.util.spec_from_file_location("private_words_hook", GUARD_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.load_judge()
    return module, sys.modules["private_words.repos"]


guard, repos = load_guard()


class Run:
    """One gh call. Read its lines, then finish() gives the exit code and gh's last error line."""

    def __init__(self, process, errors):
        self.process = process
        self.errors = errors

    def lines(self):
        for raw in self.process.stdout:
            yield raw.decode("utf-8", "replace").rstrip("\r\n")

    def finish(self):
        self.process.stdout.close()
        code = self.process.wait()
        self.errors.seek(0)
        messages = self.errors.read().decode("utf-8", "replace").strip().splitlines()
        self.errors.close()
        return code, (messages[-1].strip() if messages else "")


def start_gh(program, args):
    """Starts gh with its output piped. This is the only place the command starts gh."""
    errors = tempfile.TemporaryFile()
    process = subprocess.Popen([program, *args], stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=errors)
    return Run(process, errors)


def is_gone(error):
    """A NOT_FOUND error on one node of a batch: that node no longer exists."""
    path = error.get("path") or []
    return error.get("type") == "NOT_FOUND" and len(path) == 2 and path[0] == "nodes"


def answer_data(text):
    """The data of a GraphQL answer, or None if it has none or an error other than a gone node."""
    try:
        answer = json.loads(text)
    except ValueError:
        return None
    if not isinstance(answer, dict) or not isinstance(answer.get("data"), dict):
        return None
    if all(is_gone(error) for error in answer.get("errors", [])):
        return answer["data"]
    return None


def id_args(node_ids):
    """The gh arguments that send node ids as one array."""
    return [arg for node_id in node_ids for arg in ("-f", f"ids[]={node_id}")]


class Sweep:
    """Reads a repo's texts and edit histories, keeping the words found and what was unread."""

    def __init__(self, program, repo, words):
        self.program = program
        self.repo = repo
        owner, _, name = repo.partition("/")
        self.repo_fields = ["-f", f"o={owner}", "-f", f"r={name}"]
        self.words = words
        # Two entries that differ in case alone are one word.
        self.each = {entry.casefold(): (entry, guard.Words([entry])) for entry in words.entries}
        self.found = []
        self.unread = []
        self.texts = 0
        self.revisions = 0
        self.pending = []

    def run(self):
        for path, jq, what in LISTINGS:
            self.read_listing(path, jq, what)
        self.read_reviews()
        self.flush_edits()
        return {"repo": self.repo, "checked": {"texts": self.texts, "revisions": self.revisions},
                "found": self.found, "unread": self.unread}

    def read_listing(self, path, jq, what):
        separator = "&" if "?" in path else "?"
        run = start_gh(self.program, ["api", "--paginate",
                                      f"repos/{self.repo}/{path}{separator}per_page={PAGE_SIZE}",
                                      "--jq", jq])
        is_cut = False
        for line in run.lines():
            if not line.startswith("["):  # gh prints the body of a failed answer among the rows
                continue
            try:
                item = json.loads(line)
            except ValueError:
                is_cut = True
                continue
            self.read_item(item)
        code, why = run.finish()
        if code or is_cut:
            self.add_unread(what, why or "gh's answer was cut off")

    def read_item(self, item):
        """Checks a listed text's fields now, and queues its edit history when it has one."""
        node_id, url, kind, fields = item
        for where, text in fields:
            if text is not None:
                self.texts += 1
                self.report(kind, where, text, url)
        if kind != "release":
            self.queue_edits(node_id, kind, url)

    def read_reviews(self):
        cursor = None
        while True:
            cursor_args = ["-f", f"c={cursor}"] if cursor else []
            data, why = self.graphql(REVIEWS_QUERY, self.repo_fields + cursor_args)
            if data is None:
                self.add_unread("reviews on pull requests", why)
                return
            page = data["repository"]["pullRequests"]
            for pull in page["nodes"]:
                self.read_pull_reviews(pull)
            if not page["pageInfo"]["hasNextPage"]:
                return
            cursor = page["pageInfo"]["endCursor"]

    def read_pull_reviews(self, pull):
        reviews = pull["reviews"]
        if reviews["pageInfo"]["hasNextPage"]:
            self.add_unread("reviews on a pull request", "more than 100 reviews", pull["url"])
        for review in reviews["nodes"]:
            self.read_item([review["id"], review["url"], "review", [["body", review["body"]]]])

    def graphql(self, query, args):
        """The data of a GraphQL call, or None with gh's last error line when every try failed."""
        why = ""
        for _ in range(TRIES):
            run = start_gh(self.program, ["api", "graphql", "-f", f"query={query}", *args])
            text = "\n".join(run.lines())
            _, why = run.finish()
            data = answer_data(text)
            if data is not None:
                return data, ""
        return None, why

    def queue_edits(self, node_id, kind, url):
        self.pending.append((node_id, kind, url))
        if len(self.pending) == NODE_BATCH:
            self.flush_edits()

    def flush_edits(self):
        if self.pending:
            self.check_edits(self.pending)
        self.pending = []

    def check_edits(self, batch):
        """Finds which texts of a batch were edited, then reads the earlier versions of those."""
        data, why = self.graphql(EDIT_DATES_QUERY, id_args([item[0] for item in batch]))
        if data is None:
            self.add_batch_unread(batch, why)
            return
        edited = []
        for item, node in zip(batch, data["nodes"]):
            if node is None:
                self.add_history_unread(item, "GitHub no longer shows this text to your login")
            elif node.get("lastEditedAt"):
                edited.append(item)
        for start in range(0, len(edited), EDIT_BATCH):
            self.check_revisions(edited[start:start + EDIT_BATCH])

    def check_revisions(self, chunk):
        data, why = self.graphql(EDITS_QUERY, id_args([item[0] for item in chunk]))
        if data is None:
            self.add_batch_unread(chunk, why)
            return
        for item, node in zip(chunk, data["nodes"]):
            if node and node.get("userContentEdits"):
                self.check_earlier(item, node["userContentEdits"])
            else:
                self.add_history_unread(item, "GitHub gave no history for this edited text")

    def check_earlier(self, item, edits):
        """Checks one text's earlier versions; the newest is the live text, checked already."""
        _, kind, url = item
        if edits["pageInfo"]["hasNextPage"]:
            self.add_history_unread(item, "more than 100 revisions")
        kept = [edit for edit in edits["nodes"][1:] if not edit["deletedAt"]]
        if any(edit["diff"] is None for edit in kept):
            self.add_history_unread(item, "GitHub gave no text for one or more of them")
        for edit in kept:
            if edit["diff"] is None:
                continue
            self.revisions += 1
            self.report(kind, "old revision", edit["diff"], url, edit["editedAt"])

    def add_history_unread(self, item, why):
        _, kind, url = item
        self.add_unread(f"earlier versions of a {kind}", why, url)

    def add_batch_unread(self, batch, why):
        """A batch whose edit history cannot be read; it names its url only if it holds one text."""
        url = batch[0][2] if len(batch) == 1 else None
        self.add_unread("edit history of texts", why, url)

    def report(self, kind, where, text, url, edited_at=None):
        """Adds one found entry per distinct listed word in the text."""
        for word in self.words_in(text):
            entry = {"kind": kind, "where": where, "word": word, "url": url}
            if edited_at is not None:
                entry["editedAt"] = edited_at
            self.found.append(entry)

    def words_in(self, text):
        """Each listed word a text holds, once, as the list spells it."""
        if self.words.search(text) is None:
            return []
        return [entry for entry, alone in self.each.values() if alone.search(text)]

    def add_unread(self, what, why, url=None):
        entry = {"what": what, "why": why or "gh gave no reason"}
        if url is not None:
            entry["url"] = url
        self.unread.append(entry)


def main(argv, session):
    """The report and its exit code. A refused input gives an error and code 1."""
    if len(argv) != 1 or not repos.OWNER_NAME.fullmatch(argv[0]):
        return {"error": "Give one argument: the repo as owner/repo, such as octo/app."}, 1
    try:
        words = guard.load_words()
    except (OSError, ValueError):
        return {"error": f"The private word list {WORD_LIST} cannot be read. Save it as UTF-8 text."}, 1
    if words is None:
        return {"error": "The private word list is missing or empty. "
                         f"Put one word per line in {WORD_LIST}."}, 1
    program = repos.program("gh", session)
    if program is None:
        return {"error": "gh was not found outside the repo. "
                         "Install GitHub CLI and put it on PATH."}, 1
    repo = argv[0]
    run = start_gh(program, ["api", f"repos/{repo}", "--jq", ".full_name"])
    list(run.lines())  # reading the output first lets gh finish before finish() closes it
    code, why = run.finish()
    if code:
        return {"error": f"The repo {repo} could not be read. gh must be installed and signed in. "
                         f"gh said: {why}"}, 1
    return Sweep(program, repo, words).run(), 0


if __name__ == "__main__":
    report, status = main(sys.argv[1:], os.getcwd())
    print(json.dumps(report))
    sys.exit(status)
