#!/usr/bin/env python3
"""Lists the remote branches left by closed pull requests, with a delete command for each safe one.

The tool only reads GitHub. It deletes nothing itself and never runs `git push`: a project's
permission rules see only the commands a session runs itself, so the session runs each printed
command in a call of its own. A printed command deletes its branch only while the branch still sits
at the commit it names (`--force-with-lease`), so a push that lands after this check is kept.

    python3 .github/scripts/leftover_branches.py

Exit 0 when GitHub was read, 1 with one line saying why it was not.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from typing import NamedTuple, Optional

BRANCHES = """query($owner: String!, $name: String!, $cursor: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    refs(refPrefix: "refs/heads/", first: 50, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { name target { oid } branchProtectionRule { id }
        rules(first: 50) { nodes { type } }
        associatedPullRequests(first: 20, orderBy: {field: CREATED_AT, direction: DESC}) {
          totalCount nodes { number state headRefOid author { login } } } } } } }"""
BASE_PULLS = """query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(baseRefName: $branch, first: 1,
                 orderBy: {field: CREATED_AT, direction: DESC}) {
      totalCount nodes { number } } } }"""
# A name a shell would need quoting for is never printed: the printed command must stay literal.
SAFE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/+-]*")
UNSAFE_NAME = "a branch whose name needs quoting"
GUARDED_RULES = ("DELETION", "PULL_REQUEST")


class Repo(NamedTuple):
    owner: str
    name: str
    default: Optional[str]
    viewer: str


class Verdict(NamedTuple):
    """A branch left over from a closed pull request. `reason` is None when it is safe to delete."""

    branch: str
    tip: str
    pull: dict
    reason: Optional[str]


def run(args: list[str]) -> str:
    """Runs git or gh and returns its stdout. A failure stops the run with one line."""
    label = " ".join(args[:3])
    try:
        done = subprocess.run(args, capture_output=True, text=True, encoding="utf-8")
    except OSError:
        raise SystemExit(f"{label} failed: could not start {args[0]}") from None
    if done.returncode != 0:
        output = " ".join((done.stdout + done.stderr).split())
        raise SystemExit(f"{label} failed: {output[:400]}")
    return done.stdout


def gql(query: str, **variables: str) -> dict:
    """Runs one GraphQL query through gh. Variables go with -f, so no value turns into a number."""
    args = ["gh", "api", "graphql", "-f", f"query={query}"]
    for key, value in variables.items():
        args += ["-f", f"{key}={value}"]
    payload = json.loads(run(args))
    if "errors" in payload:
        raise SystemExit(f"gh api graphql failed: {json.dumps(payload['errors'])[:400]}")
    return payload["data"]


def current_repo() -> tuple[str, str]:
    """The owner and name of the repo that `origin` points at."""
    remote = run(["git", "remote", "get-url", "origin"]).strip()
    name_with_owner = run(["gh", "repo", "view", remote, "--json", "nameWithOwner",
                           "--jq", ".nameWithOwner"]).strip()
    owner, name = name_with_owner.split("/", 1)
    return owner, name


def fetch_branches(owner: str, name: str) -> tuple[str, Optional[str], list[dict]]:
    """The viewer's login, the default branch's name and every branch with its pull requests."""
    branches, cursor = [], None
    while True:
        data = gql(BRANCHES, owner=owner, name=name, **({"cursor": cursor} if cursor else {}))
        refs = data["repository"]["refs"]
        branches += refs["nodes"]
        if not refs["pageInfo"]["hasNextPage"]:
            default = (data["repository"]["defaultBranchRef"] or {}).get("name")
            return data["viewer"]["login"], default, branches
        cursor = refs["pageInfo"]["endCursor"]


def newest_base_pull(repo: Repo, branch: str) -> Optional[int]:
    """The number of the newest pull request that named `branch` as its base, or None."""
    variables = {"owner": repo.owner, "name": repo.name, "branch": branch}
    pulls = gql(BASE_PULLS, **variables)["repository"]["pullRequests"]
    return pulls["nodes"][0]["number"] if pulls["totalCount"] else None


def is_protected(branch: dict) -> bool:
    rules = (branch.get("rules") or {}).get("nodes") or []
    return bool(branch.get("branchProtectionRule")) or any(
        rule["type"] in GUARDED_RULES for rule in rules)


def judge(branch: dict, repo: Repo) -> Optional[Verdict]:
    """A Verdict when the branch is left over from a closed pull request, None when it is not."""
    name, tip = branch["name"], branch["target"]["oid"]
    pulls = branch["associatedPullRequests"]
    nodes = pulls["nodes"]
    if not nodes or any(pull["state"] == "OPEN" for pull in nodes):
        return None
    if name == repo.default or is_protected(branch):
        return None
    if pulls["totalCount"] > len(nodes):
        reason = "more than 20 pull requests came from it, so it looks long-lived"
        return Verdict(name, tip, nodes[0], reason)
    matching = [pull for pull in nodes if pull["headRefOid"] == tip]
    if not matching:
        return Verdict(name, tip, nodes[0], "it moved after the pull request closed")
    pull = matching[0]
    if (pull["author"] or {}).get("login") != repo.viewer:
        return Verdict(name, tip, pull, "the signed-in account did not open the pull request")
    if not SAFE_NAME.fullmatch(name):
        return Verdict(name, tip, pull, "its name needs quoting in a shell")
    base = newest_base_pull(repo, name)
    if base is not None:
        reason = f"pull request #{base} targeted it, so it may be long-lived"
        return Verdict(name, tip, pull, reason)
    return Verdict(name, tip, pull, None)


def find_verdicts(repo: Repo, branches: list[dict]) -> list[Verdict]:
    verdicts = [judge(branch, repo) for branch in branches]
    return [verdict for verdict in verdicts if verdict is not None]


def shown(branch: str) -> str:
    """The branch name as a printed line may show it."""
    return branch if SAFE_NAME.fullmatch(branch) else UNSAFE_NAME


def pull_label(pull: dict) -> str:
    return f"PR #{pull['number']} ({pull['state'].lower()})"


def leftover_lines(leftovers: list[Verdict]) -> list[str]:
    if len(leftovers) == 1:
        lines = ["1 branch is left over from a closed pull request and safe to delete. "
                 "Run each command in a call of its own:"]
    else:
        lines = [f"{len(leftovers)} branches are left over from closed pull requests and "
                 "safe to delete. Run each command in a call of its own:"]
    for verdict in leftovers:
        lines.append(f"  {pull_label(verdict.pull)}: {shown(verdict.branch)}")
        lines.append(f"    git push --force-with-lease={verdict.branch}:{verdict.tip} "
                     f"origin --delete {verdict.branch}")
    return lines


def stay_lines(stays: list[Verdict]) -> list[str]:
    if len(stays) == 1:
        lines = ["1 leftover branch stays:"]
    else:
        lines = [f"{len(stays)} leftover branches stay:"]
    for verdict in stays:
        lines.append(f"  {pull_label(verdict.pull)}: {shown(verdict.branch)}: {verdict.reason}")
    return lines


def describe(verdicts: list[Verdict]) -> str:
    leftovers = [verdict for verdict in verdicts if verdict.reason is None]
    stays = [verdict for verdict in verdicts if verdict.reason is not None]
    lines = (leftover_lines(leftovers) if leftovers else []) + (stay_lines(stays) if stays else [])
    if not lines:
        return "No branches are left over from closed pull requests."
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    if argv:
        raise SystemExit("usage: leftover_branches.py takes no arguments")
    owner, name = current_repo()
    viewer, default, branches = fetch_branches(owner, name)
    repo = Repo(owner, name, default, viewer)
    print(describe(find_verdicts(repo, branches)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
