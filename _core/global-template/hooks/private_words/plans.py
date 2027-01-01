"""What each tool call would publish and where, and why it is refused."""

import os
import re
import time

from private_words.repos import (
    fixed, home_path, Lookups, NAME, read_json, save, STATE_PARTS, unknown_repo)
from private_words.writes import shell_plan

TABS_KEEP_SECONDS = 3 * 86400
HOOK_SECONDS = 25
BROWSER = "mcp__claude-in-chrome__"
PAGE = re.compile(r"https?://(?:www\.)?github\.com/(" + NAME + r")/(" + NAME + r")(?:[/?#]|\Z)",
                  re.IGNORECASE)
HISTORY_MOVES = ("back", "forward")
# The list of open tabs the extension puts at the end of its answers, and a line of it.
TAB_LIST = re.compile(r"^Tab Context:\s*$", re.MULTILINE)
TAB_LINE = re.compile(r'^\W*tabId (\d+): "[^\n]*" \("(https?://[^"\n]+)"\)', re.MULTILINE)
# The tools whose answer holds nothing of a page but titles and addresses.
TAB_TOOLS = ("tabs_context_mcp", "tabs_create_mcp", "navigate")
WRITE_VERB = re.compile(r"(?:^|_)(?:create|update|edit|add|push|merge|submit|reply|comment|write|"
                        r"delete|close)(?:_|$)")
SESSION_ID = re.compile(r"[A-Za-z0-9-]{1,64}")
GITHUB_OWNERS = frozenset(
    "orgs users settings notifications search marketplace sponsors topics collections login "
    "features about explore apps enterprise codespaces new organizations".split())
UNCLEAR = (", and it is not clear which repo it goes to. Run it from its repo's folder, or name the repo as"
           " plain text, with gh's --repo or in the address. Then write the command out: the action, the name of"
           " each option and the start of each word before git or gh in plain text, no braces outside quotes,"
           " $'...' only as the value of an option, and anything else the shell works out, such as a number, set"
           " as a variable first and given in quotes, \"$NAME\". In PowerShell, a backslash anywhere in the command"
           " stands right before a letter, a digit or one of _ . * -, since Windows PowerShell 5.1 can join the next"
           " words to one that ends in it: a path takes / elsewhere, and a text or filter that needs more goes in a"
           " file or a command of its own. A gh issue develop also needs its issue in plain text, each variable"
           " right after its option, and only the options its --help lists.")
UNKNOWN_PAGE = (", and it is not clear which page the tab is on after a step back or forward. Open the page by"
                " its address, then type again.")
UNSEEN = "BLOCKED (private words): a listed word would go unseen in {}"
PLAINLY = (" Write it as plain commands, with each file made first, as UTF-8 text of at most a million bytes,"
           " and named by its whole path.")
PUBLIC = " and {} is a public repo."
BY_ROLE = " Describe it by role instead, such as `a downstream project`."
NO_ANSWER = ", and GitHub could not be asked whether {} is public. Try again once it answers."
LISTED = " The words are listed in ~/.bindwright/private-words.txt."


def strings(value):
    """Every string inside a value, nested lists and dicts included."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        value = list(value.values())
    if isinstance(value, list):
        return [text for item in value for text in strings(item)]
    return []


def page_repo(address):
    """The (owner, name) of the github.com repo a page address is in, or None."""
    match = PAGE.match(address) if isinstance(address, str) else None
    if match is None or match.group(1).lower() in GITHUB_OWNERS:
        return None
    return (match.group(1), match.group(2))


def entry_text(name, args):
    """The text a browser entry puts into a page, or None when it puts none."""
    if name == "computer" and args.get("action") == "type":
        return args.get("text")
    if name == "form_input":
        return args.get("value")
    return args.get("text") if name == "javascript_tool" else None


def tabs_path(session_id):
    """The file of the page addresses a session's tabs listed; None for an id of another shape."""
    known = isinstance(session_id, str) and SESSION_ID.fullmatch(session_id)
    return home_path(*STATE_PARTS, f"tabs-{session_id}.json") if known else None


def tab_list(tool, answer):
    """The part of a browser tool's answer that lists the tabs. Text of a page comes before the
    extension's own list, so only the last one counts, and a page's lines name no tab."""
    text = "\n".join(strings(answer))
    starts = [match.end() for match in TAB_LIST.finditer(text)]
    if starts:
        return text[starts[-1]:]
    return text if tool in TAB_TOOLS else ""


def remember_tabs(event):
    """Saves the page address of each tab a tab listing shows, for this session's later calls."""
    name, path = event.get("tool_name"), tabs_path(event.get("session_id"))
    if path is None or not (isinstance(name, str) and name.startswith(BROWSER)):
        return
    listed = tab_list(name[len(BROWSER):], event.get("tool_response"))
    found = {match.group(1): match.group(2) for match in TAB_LINE.finditer(listed)}
    if not found:
        return
    save(path, {**read_json(path), **found})
    prune_folder(os.path.dirname(path))


def prune_folder(folder):
    """Deletes the state files not written for three days."""
    limit = time.time() - TABS_KEEP_SECONDS
    try:
        for name in os.listdir(folder):
            path = os.path.join(folder, name)
            if os.path.getmtime(path) < limit:
                os.remove(path)
    except OSError:
        pass


def repo_reason(repo, look, unclear):
    """Why a write to repo is refused when it holds, or may hold, a listed word; None when it may run.
    unclear is the reason for one whose repo cannot be told."""
    if repo is None:
        return unclear
    if not all(re.fullmatch(NAME, part) for part in repo):
        return None
    reason = {"public": PUBLIC, None: NO_ANSWER}.get(look.state(repo))
    return reason.format("/".join(repo)) if reason else None


def browser_plan(short, tool_input, session_id):
    """The (text, resolve, note) checks for typed browser text, each with its tab's page repo."""
    path = tabs_path(session_id)
    pages = read_json(path) if path else {}
    entries = tool_input.get("actions") if short == "browser_batch" else [
        {"name": short, "input": tool_input}]
    pairs = []
    for entry in entries if isinstance(entries, list) else []:
        args = entry.get("input") if isinstance(entry, dict) else None
        if not isinstance(args, dict):
            continue
        tab, name = str(args.get("tabId")), entry.get("name")
        if name == "navigate":
            url = args.get("url") if isinstance(args.get("url"), str) else ""
            pages[tab] = url if "://" in url or url in HISTORY_MOVES else "https://" + url
            continue
        text = entry_text(name, args)
        if isinstance(text, str):
            page = pages.get(tab)
            resolve = unknown_repo if page in HISTORY_MOVES else fixed(page_repo(page))
            pairs.append((text, resolve, ""))
    return pairs


def mcp_plan(name, tool_input):
    """The (text, resolve, note) checks for an MCP tool that writes to owner's repo."""
    owner, repo = tool_input.get("owner"), tool_input.get("repo")
    is_write = WRITE_VERB.search(name.rsplit("__", 1)[-1])
    if not (is_write and isinstance(owner, str) and isinstance(repo, str)):
        return []
    target = fixed((owner, repo))
    return [(text, target, "") for key, value in tool_input.items()
            if key not in ("owner", "repo") for text in strings(value)]


def plan_for(event, look):
    """The (text, resolve, note) checks for the text a tool call the guard has to read publishes. No
    text means it cannot be read before the call runs; note then says what cannot. No resolve means
    the call is refused whatever its repo."""
    name, tool_input = event["tool_name"], event["tool_input"]
    if name in ("Bash", "PowerShell"):
        return shell_plan(tool_input["command"], "powershell" if name == "PowerShell" else "bash", look)
    if name.startswith(BROWSER):
        return browser_plan(name[len(BROWSER):], tool_input, event.get("session_id"))
    return mcp_plan(name, tool_input)


def refusal(words, event, look):
    """The reason a tool call is refused, or None when it may run."""
    unclear = UNKNOWN_PAGE if event["tool_name"].startswith(BROWSER) else UNCLEAR
    for text, resolve, note in plan_for(event, look):
        if resolve is None:
            return UNSEEN.format(note) + "." + PLAINLY
        found = None if text is None else words.search(text)
        for repo in (resolve(look) if found or text is None else []):
            reason = repo_reason(repo, look, unclear)
            if reason and text is None:
                return UNSEEN.format(note) + reason + PLAINLY
            if reason:
                by_role = BY_ROLE if "is a public repo" in reason else ""
                return f"BLOCKED (private words): `{found.group(0)}` is in this text{reason}{by_role}{LISTED}{note}"
    return None


def judge(event, words):
    """Why a tool call is refused, or None; a finished one only has its tab listing remembered."""
    if event.get("hook_event_name") == "PostToolUse":
        return remember_tabs(event)
    cwd = event.get("cwd")
    session = cwd if isinstance(cwd, str) and cwd else os.getcwd()
    return refusal(words, event, Lookups(session, time.monotonic() + HOOK_SECONDS, words))
