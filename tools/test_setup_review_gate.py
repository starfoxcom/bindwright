"""Tests for .github/scripts/setup-review-gate.sh and set-review-tokens.sh, run against a fake gh."""

import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from temp_folder import temp_folder  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# A stand-in for the gh CLI, run as a script.
FAKE_GH = os.path.join(ROOT, "tools", "fake_gh.py")

SETUP = os.path.join(ROOT, ".github", "scripts", "setup-review-gate.sh")
SWEEP = os.path.join(ROOT, ".github", "scripts", "set-review-tokens.sh")
WRITES = (["label", "create"], ["secret", "set"], ["variable", "set"])


def fresh_repo(**changes):
    state = {
        "name": "acme/game", "repo": {"permissions": {"admin": True}, "default_branch": "main",
                 "owner": {"type": "User"}, "allow_merge_commit": True,
                 "allow_squash_merge": True, "allow_rebase_merge": True, "delete_branch_on_merge": False},
        "branches": ["main", "develop"], "labels": [], "secrets": [], "rulesets": [],
    }
    state.update(changes)
    return state


def old_ruleset(rid=7, include="refs/heads/main"):
    """A ruleset from the two-check setup, with an admin bypass."""
    return {
        "id": rid, "name": "protect", "target": "branch", "enforcement": "active",
        "source_type": "Repository", "conditions": {"ref_name": {"include": [include], "exclude": []}},
        "bypass_actors": [{"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always"}],
        "rules": [{"type": "non_fast_forward"}, {"type": "required_status_checks", "parameters": {
            "strict_required_status_checks_policy": False, "required_status_checks": [
                {"context": "Evaluate review outcome", "integration_id": 15368},
                {"context": "Claude On-Demand", "integration_id": 15368},
                {"context": "Lint"}]}}],
    }


def pull_request_rule(methods):
    """A pull_request rule as GitHub returns it: it never stores one without every required parameter."""
    return {"type": "pull_request", "parameters": {
        "required_approving_review_count": 0, "dismiss_stale_reviews_on_push": False,
        "require_code_owner_review": False, "require_last_push_approval": False,
        "required_review_thread_resolution": False, "allowed_merge_methods": methods}}


def tool(name):
    from shutil import which
    return which(name)


@unittest.skipUnless(tool("bash") and tool("jq"), "needs bash and jq")
class SetupScript(unittest.TestCase):
    def setUp(self):
        self.dir = temp_folder(self)
        self.state = os.path.join(self.dir, "state.json")
        self.log = os.path.join(self.dir, "log.jsonl")
        stub = FAKE_GH
        gh = os.path.join(self.dir, "gh")
        with open(gh, "w", newline="\n") as f:
            f.write('#!/usr/bin/env bash\nexec "%s" "%s" "$@"\n'
                    % (sys.executable.replace("\\", "/"), stub.replace("\\", "/")))
        os.chmod(gh, 0o755)

    def save_answers(self, advanced):
        path = os.path.join(self.dir, ".bindwright", "project.json")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if advanced is None:
            return os.path.exists(path) and os.remove(path)
        with open(path, "w") as f:
            json.dump({"advanced": advanced}, f, indent=2)

    def run_setup(self, state, *args, script=SETUP, stdin=None, in_claude_code=False, guard_settings=None,
                  guard_mode=None):
        with open(self.state, "w") as f:
            json.dump(state, f)
        open(self.log, "w").close()
        # A Claude config folder of the test's own, so this computer's usage guard settings stay out of the runs.
        config = os.path.join(self.dir, "config")
        settings = os.path.join(config, "mods-data", "usage-guard", "settings.json")
        if guard_settings is None and os.path.exists(settings):
            os.remove(settings)
        if guard_settings is not None:
            os.makedirs(os.path.dirname(settings), exist_ok=True)
            with open(settings, "w", newline="") as f:
                f.write(guard_settings)
            if guard_mode is not None:
                os.chmod(settings, guard_mode)
        env = dict(os.environ, FAKE_GH_STATE=self.state, FAKE_GH_LOG=self.log,
                   CLAUDE_CONFIG_DIR=config.replace("\\", "/"),
                   FAKE_GH_TOOLS=os.path.join(ROOT, "tools"), PATH=self.dir + os.pathsep + os.environ["PATH"])
        # These tests may run inside a Claude Code session, which the token script refuses.
        env.pop("CLAUDECODE", None)
        if in_claude_code:
            env["CLAUDECODE"] = "1"
        repo = ["--repo", "acme/game"] if script == SETUP else []
        # The full path: on Windows a bare "bash" can start WSL's instead.
        # From the temp folder, so this repo's own saved answers stay out of the runs.
        run = subprocess.run([tool("bash"), script, *repo, *args], env=env, input=stdin or "",
                             capture_output=True, text=True, cwd=self.dir)
        with open(self.state) as f:
            after = json.load(f)
        with open(self.log) as f:
            calls = [json.loads(line) for line in f]
        return run, after, calls

    def writes(self, calls):
        return [c for c in calls if "-X" in c or c[:2] in WRITES]

    def checks(self, ruleset):
        rule = next(r for r in ruleset["rules"] if r["type"] == "required_status_checks")
        return [c["context"] for c in rule["parameters"]["required_status_checks"]]

    def test_check_mode_reports_every_gap_and_changes_nothing(self):
        run, after, calls = self.run_setup(fresh_repo(), "--check")
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        for gap in ("label needs-deep-review", "merge settings", "secret CLAUDE_CODE_OAUTH_TOKEN",
                    "ruleset on main: no active ruleset", "ruleset on develop: no active ruleset"):
            self.assertIn("MISSING  " + gap, run.stdout)
        self.assertIn("5 missing.", run.stdout)
        self.assertEqual(self.writes(calls), [])
        self.assertEqual(after, fresh_repo())

    def test_setup_brings_a_fresh_repo_to_a_clean_check(self):
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"])
        run, after, _ = self.run_setup(state, "--require", "Mod tests")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(after["labels"], ["needs-deep-review"])
        repo = after["repo"]
        self.assertEqual([repo["allow_merge_commit"], repo["allow_squash_merge"],
                          repo["allow_rebase_merge"], repo["delete_branch_on_merge"]],
                         [True, False, False, True])
        self.assertEqual(sorted(r["name"] for r in after["rulesets"]),
                         ["develop-protection", "main-protection"])
        for ruleset in after["rulesets"]:
            self.assertEqual(ruleset["bypass_actors"], [])
            self.assertEqual(self.checks(ruleset), ["Review gate", "Mod tests"])
            rule = ruleset["rules"][-1]["parameters"]["required_status_checks"][0]
            self.assertEqual(rule["integration_id"], 15368)
        run, _, calls = self.run_setup(after, "--check", "--require", "Mod tests")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("All set.", run.stdout)
        self.assertEqual(self.writes(calls), [])

    def test_setup_repairs_an_old_ruleset_and_keeps_its_own_checks(self):
        extra = dict(old_ruleset(rid=8, include="~DEFAULT_BRANCH"), name="extra",
                     rules=[{"type": "required_linear_history"}])
        state = fresh_repo(rulesets=[extra, old_ruleset()], branches=["main"])
        run, after, _ = self.run_setup(state, "--check")
        self.assertIn('MISSING  ruleset on main: drop required check "Claude On-Demand"',
                      run.stdout)
        self.assertIn("MISSING  ruleset on main: no bypass actors (has 2)", run.stdout)
        run, after, _ = self.run_setup(state)
        self.assertIn("set up   ruleset on main", run.stdout)
        extra_after, main = after["rulesets"]
        self.assertEqual(self.checks(main), ["Evaluate review outcome", "Lint", "Review gate"])
        self.assertIn("deletion", [r["type"] for r in main["rules"]])
        self.assertEqual(extra_after["rules"], [{"type": "required_linear_history"}])
        self.assertEqual(extra_after["bypass_actors"] + main["bypass_actors"], [])

    def test_each_branch_allows_the_merge_methods_its_prs_need(self):
        # Release, hotfix and cascade PRs take merge commits; work PRs take the style.
        rows = [
            ("squash saved, gitflow", ("gitflow", "squash"), [], ["main", "develop"],
             [True, True, False], {"main": ["merge"], "develop": ["merge", "squash"]}),
            ("flag over saved, gitflow", ("gitflow", "squash"), ["--merge-style", "rebase"],
             ["main", "develop"], [True, False, True], {"main": ["merge"], "develop": ["merge", "rebase"]}),
            ("rebase saved, trunk with a leftover develop", ("trunk", "rebase"), ["--branch", "main"],
             ["main", "develop"], [False, False, True], {"main": ["rebase"]}),
            ("gitflow saved, develop missing on GitHub", ("gitflow", "merge"), [], ["main"],
             [True, False, False], {"main": ["merge"], "develop": ["merge"]}),
            ("no answers, a develop branch", None, [], ["main", "develop"],
             [True, False, False], {"main": ["merge"], "develop": ["merge"]}),
            ("no answers, no develop branch", None, ["--merge-style", "squash"], ["main"],
             [False, True, False], {"main": ["squash"]})]
        for name, saved, args, branches, flags, methods in rows:
            with self.subTest(name):
                self.save_answers(saved and {"branching": saved[0], "mergeStyle": saved[1]})
                state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=branches)
                run, after, _ = self.run_setup(state, *args)
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                repo = after["repo"]
                self.assertEqual([repo["allow_merge_commit"], repo["allow_squash_merge"],
                                  repo["allow_rebase_merge"]], flags)
                allowed = {r["name"].split("-")[0]: next(
                    rule["parameters"]["allowed_merge_methods"] for rule in r["rules"]
                    if rule["type"] == "pull_request") for r in after["rulesets"]}
                self.assertEqual(allowed, methods)
                run, _, _ = self.run_setup(after, "--check", *args)
                self.assertIn("All set.", run.stdout)

    def test_a_branch_read_or_create_github_refuses_stops_before_any_ruleset(self):
        self.save_answers({"branching": "gitflow", "mergeStyle": "merge"})
        for path, said in (("repos/acme/game/branches/develop", "cannot read whether"),
                           ("repos/acme/game/git/refs", "cannot create develop")):
            with self.subTest(path):
                state = dict(fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=["main"]), forbidden=[path])
                run, after, _ = self.run_setup(state)
                self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
                self.assertIn(said, run.stdout + run.stderr)
                self.assertEqual((after["branches"], after["rulesets"]), (["main"], []))

    def test_python_and_node_read_the_saved_answers_alike(self):
        # Main takes the saved style alone under trunk; with no answer, develop makes it gitflow.
        answer = {"branching": "trunk", "mergeStyle": "squash"}
        rows = [
            ("a name outside advanced", json.dumps({"mergeStyle": "rebase", "advanced": answer}, indent=2), ["squash"]),
            ("a byte order mark on one line", "\ufeff" + json.dumps({"advanced": answer}), ["squash"]),
            ("a top level that is not an object", json.dumps([{"advanced": answer}]), ["merge"]),
            ("an advanced that is not an object", json.dumps({"advanced": "squash"}), ["merge"]),
            ("a byte that is not UTF-8", '{"name": "Caf\udce9", "advanced": {}}', None),
            ("NaN, which JSON does not allow", '{"advanced": {}, "x": NaN}', None),
        ]
        os.makedirs(saved := os.path.join(self.dir, ".bindwright"))
        for node in (False, True):
            for name in ("python3", "python", "py") if node else ():  # each refuses to start, as a stub does
                with open(os.path.join(self.dir, name), "w", newline="\n") as f:
                    f.write("#!/bin/sh\nexit 1\n")
                os.chmod(f.name, 0o755)
            for name, text, main in rows:
                with self.subTest(name, node=node):
                    with open(saved + "/project.json", "w", encoding="utf-8", errors="surrogateescape") as f:
                        f.write(text)
                    state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=["main", "develop"])
                    run, after, _ = self.run_setup(state, "--branch", "main")
                    methods = [r["parameters"]["allowed_merge_methods"] for ruleset in after["rulesets"]
                               for r in ruleset["rules"] if r["type"] == "pull_request"]
                    self.assertEqual((run.returncode, "could not be read as JSON" in run.stderr, methods),
                                     (2, True, []) if main is None else (0, False, [main]), run.stderr)

    def test_a_missing_long_lived_branch_is_reported_unless_a_plain_run_cuts_develop_from_main(self):
        self.save_answers({"branching": "gitflow", "mergeStyle": "merge"})
        for default, branches, args, line in (
                ("develop", ["main", "develop"], ["--check"], "MISSING  ruleset on main: no active ruleset"),
                ("develop", ["develop"], [], "MISSING  branch main: not on GitHub, and gitflow never cuts"),
                ("main", ["main"], ["--check"], "The person runs that one, as ! bash .github/scripts/setup-review-gate.sh"),
                ("main", ["main"], ["--branch", "main"], "run this without --check or --branch to create it"),
                ("master", ["master"], [], "and gitflow cuts it only from main, not master"),
                ("main", [], [], "MISSING  branch develop: acme/game holds no commit yet")):
            state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=branches)
            state["repo"]["default_branch"] = default
            run, after, _ = self.run_setup(state, *args)
            self.assertEqual((line in run.stdout, after["branches"]), (True, branches), run.stdout)

    def test_a_ruleset_allowing_other_merge_methods_is_reported_and_repaired(self):
        ruleset = old_ruleset()
        ruleset["bypass_actors"] = []
        ruleset["rules"][1]["parameters"]["required_status_checks"] = [
            {"context": "Review gate", "integration_id": 15368}]
        ruleset["rules"] += [{"type": "deletion"}, pull_request_rule(["squash"])]
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], rulesets=[ruleset],
                           branches=["main"])
        run, _, _ = self.run_setup(state, "--check")
        self.assertIn("MISSING  ruleset on main: merge methods: merge only"
                      " (a pull_request rule allows squash)", run.stdout)
        run, after, _ = self.run_setup(state)
        self.assertIn("set up   ruleset on main", run.stdout)
        rule = next(r for r in after["rulesets"][0]["rules"] if r["type"] == "pull_request")
        self.assertEqual(rule, pull_request_rule(["merge"]))

    def test_a_ruleset_covering_both_branches_settles_on_their_combined_methods(self):
        ruleset = old_ruleset()
        ruleset["conditions"]["ref_name"]["include"] = ["refs/heads/main", "refs/heads/develop"]
        ruleset["rules"] += [pull_request_rule(["squash"])]
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], rulesets=[ruleset])
        # A run for main alone must not narrow develop's PRs through the shared rule.
        for branches in ([], ["--branch", "main"]):
            with self.subTest(branches=branches):
                run, after, _ = self.run_setup(state, "--merge-style", "squash", *branches)
                self.assertIn("All set.", run.stdout)
                rule = next(r for r in after["rulesets"][0]["rules"] if r["type"] == "pull_request")
                self.assertEqual(rule["parameters"]["allowed_merge_methods"], ["merge", "squash"])
                run, _, calls = self.run_setup(after, "--check", "--merge-style", "squash",
                                               *branches)
                self.assertIn("All set.", run.stdout)
                self.assertEqual(self.writes(calls), [])

    def test_checks_two_keeps_the_old_deep_check(self):
        ruleset = old_ruleset()
        ruleset["rules"][1]["parameters"]["required_status_checks"].append(
            {"context": "Review gate", "integration_id": 15368})
        ruleset["rules"] += [{"type": "deletion"}, pull_request_rule(["merge"])]
        ruleset["bypass_actors"] = []
        state = fresh_repo(rulesets=[ruleset], branches=["main"], gate_yml="checks: two\n")
        run, _, _ = self.run_setup(state, "--check")
        self.assertIn("ok       ruleset on main", run.stdout)
        run, _, _ = self.run_setup(dict(state, gate_yml="checks: one  # one check\n"), "--check")
        self.assertIn('drop required check "Claude On-Demand"', run.stdout)

    def test_rulesets_wait_until_the_default_branch_holds_the_gate(self):
        ruleset = old_ruleset(include="refs/heads/develop")
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], rulesets=[ruleset], gate_script="absent")
        run, after, _ = self.run_setup(state)
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        for branch in ("main", "develop"):
            self.assertIn("MISSING  ruleset on %s: waits until main holds the gate's files" % branch,
                          run.stdout)
        self.assertEqual(after["rulesets"], [ruleset])
        self.assertEqual(after["labels"], ["needs-deep-review"])

    def test_a_ruleset_requiring_the_gate_before_it_lands_is_named(self):
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN"], branches=["main"])
        _, protected, _ = self.run_setup(state)
        run, after, calls = self.run_setup(dict(protected, gate_script="absent"))
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn('MISSING  ruleset on main requires "Review gate" before main holds', run.stdout)
        self.assertEqual(after["rulesets"], protected["rulesets"])
        self.assertFalse([c for c in calls if "rulesets" in " ".join(c) and "-X" in c])

    def test_a_failed_read_of_the_gate_script_stops_without_changes(self):
        run, after, calls = self.run_setup(fresh_repo(gate_script="forbidden"))
        self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
        self.assertIn("cannot read whether main holds .github/scripts/review_gate.py", run.stderr)
        self.assertEqual(self.writes(calls), [])
        self.assertEqual(after, fresh_repo(gate_script="forbidden"))

    def test_a_missing_token_without_a_terminal_is_reported_not_prompted(self):
        run, after, calls = self.run_setup(fresh_repo())
        self.assertEqual(run.returncode, 1)
        self.assertIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN", run.stdout)
        self.assertEqual(after["secrets"], [])
        self.assertFalse([c for c in calls if c[:2] == ["secret", "set"]])

    def test_accounts_past_the_first_are_checked_up_to_the_count_asked(self):
        state = fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN_2",
                                    "CLAUDE_CODE_OAUTH_TOKEN_5"])
        run, _, _ = self.run_setup(state, "--check", "--accounts", "3")
        self.assertIn("ok       secret CLAUDE_CODE_OAUTH_TOKEN_2 (account 2)", run.stdout)
        self.assertIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN_3 (account 3", run.stdout)
        self.assertNotIn("CLAUDE_CODE_OAUTH_TOKEN_4", run.stdout)
        self.assertIn("ok       secret CLAUDE_CODE_OAUTH_TOKEN_5 (account 5)", run.stdout)
        run, _, _ = self.run_setup(state, "--check")
        self.assertNotIn("CLAUDE_CODE_OAUTH_TOKEN_3", run.stdout)
        run, _, _ = self.run_setup(state, "--check", "--accounts", "6")
        self.assertEqual(run.returncode, 2)

    def test_the_sweep_sets_every_account_in_every_repository_with_the_review(self):
        state = fresh_repo(owned=["acme/game", "acme/site", "acme/notes"],
                           with_workflow=["acme/game", "acme/site"])
        run, after, calls = self.run_setup(state, "--accounts", "2", script=SWEEP,
                                           stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\nsk-ant-oat01-bbbbbbbbbbbbbbbbbbbb\n")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(sorted(after["written"]), [
            ["acme/game", "CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa"],
            ["acme/game", "CLAUDE_CODE_OAUTH_TOKEN_2", "sk-ant-oat01-bbbbbbbbbbbbbbbbbbbb"],
            ["acme/site", "CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa"],
            ["acme/site", "CLAUDE_CODE_OAUTH_TOKEN_2", "sk-ant-oat01-bbbbbbbbbbbbbbbbbbbb"]])
        self.assertFalse([c for c in calls if any("sk-ant" in a for a in c)])
        self.assertNotIn("sk-ant", run.stdout + run.stderr)

    def test_the_sweep_refuses_to_run_inside_claude_code(self):
        run, after, calls = self.run_setup(fresh_repo(), "--accounts", "1", "--repo", "acme/game", script=SWEEP,
                                           stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n", in_claude_code=True)
        self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
        self.assertIn("runs only in your own terminal", run.stderr)
        self.assertNotIn("written", after)
        self.assertEqual(calls, [])

    def test_the_sweep_reaches_only_the_organizations_the_user_administers(self):
        member = lambda org, state, role: {"state": state, "role": role, "organization": {"login": org}}
        state = fresh_repo(owned=["acme/game"], with_workflow=["acme/game", "studio/app", "club/x", "guild/y"],
                           memberships=[member("studio", "active", "admin"), member("club", "active", "member"),
                                        member("guild", "pending", "admin")],
                           org_repos={"studio": ["studio/app"], "club": ["club/x"], "guild": ["guild/y"]})
        run, after, _ = self.run_setup(state, "--accounts", "1", "--orgs", script=SWEEP,
                                       stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(sorted(repo for repo, _, _ in after["written"]), ["acme/game", "studio/app"])

    def test_a_plain_sweep_leaves_organizations_alone(self):
        state = fresh_repo(owned=["acme/game"], with_workflow=["acme/game"], memberships="forbidden")
        run, after, calls = self.run_setup(state, "--accounts", "1", script=SWEEP,
                                           stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual([repo for repo, _, _ in after["written"]], ["acme/game"])
        self.assertFalse([c for c in calls if "user/memberships/orgs" in c])

    def test_a_failed_organization_lookup_stops_the_sweep_before_any_write(self):
        state = fresh_repo(owned=["acme/game"], with_workflow=["acme/game"], memberships="forbidden")
        run, after, _ = self.run_setup(state, "--accounts", "1", "--orgs", script=SWEEP,
                                       stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n")
        self.assertEqual(run.returncode, 2, run.stdout + run.stderr)
        self.assertIn("cannot list your organizations", run.stderr)
        self.assertNotIn("written", after)

    def test_the_sweep_writes_nothing_for_a_bad_or_repeated_token(self):
        for name, tokens in (("not a token", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\npassword\n"),
                             ("same token twice", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\nsk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n"),
                             ("too few tokens", "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n"),
                             ("an API key as a token", "sk-ant-api03-aaaaaaaaaaaaaaaaaaaa\nsk-ant-oat01-bbbbbbbbbbbbbbbbbbbb\n")):
            run, after, _ = self.run_setup(fresh_repo(), "--accounts", "2", "--repo", "acme/game",
                                           script=SWEEP, stdin=tokens)
            self.assertEqual(run.returncode, 2, name)
            self.assertNotIn("written", after, name)

    def test_the_sweep_sets_the_api_key_alone_with_no_account(self):
        state = fresh_repo(owned=["acme/game"], with_workflow=["acme/game"])
        run, after, calls = self.run_setup(state, "--accounts", "0", "--api-key", script=SWEEP,
                                           stdin="sk-ant-api03-aaaaaaaaaaaaaaaaaaaa\n")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(after["written"], [["acme/game", "ANTHROPIC_API_KEY", "sk-ant-api03-aaaaaaaaaaaaaaaaaaaa"]])
        self.assertFalse([c for c in calls if any("sk-ant" in a for a in c)])
        self.assertNotIn("sk-ant", run.stdout + run.stderr)

    def test_the_sweep_writes_nothing_without_an_account_or_a_real_key(self):
        for name, args, key in (("no account and no key", ["--accounts", "0"], ""),
                                ("a token as the key", ["--accounts", "0", "--api-key"],
                                 "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n")):
            run, after, _ = self.run_setup(fresh_repo(), *args, "--repo", "acme/game", script=SWEEP, stdin=key)
            self.assertEqual(run.returncode, 2, name)
            self.assertNotIn("written", after, name)

    def test_the_ceiling_alone_is_set_without_asking_for_a_token(self):
        state = fresh_repo(owned=["acme/game", "acme/site", "acme/notes"],
                           with_workflow=["acme/game", "acme/site"])
        run, after, _ = self.run_setup(state, "--ceiling", "98", script=SWEEP, guard_settings='{"wrapUpAt": 90}')
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(sorted(after["variables"]), [["acme/game", "REVIEW_ACCOUNT_CEILING", "98"],
                                                      ["acme/site", "REVIEW_ACCOUNT_CEILING", "98"]])
        self.assertNotIn("written", after)
        self.assertNotIn("token", run.stderr)

    def test_without_a_ceiling_the_sweep_copies_the_usage_guards_percent(self):
        token = "sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n"
        for name, settings, expected in (("a whole percent", '{\n  "wrapUpAt": 98\n}\n', "98"),
                ("the last key, with no comma after it", '{"compactAbovePercent": 35, "wrapUpAt": 100}', "100"),
                ("no settings file", None, None),
                ("no pause percent saved", '{"compactAbovePercent": 35}', None),
                ("CRLF line endings", '{\r\n  "wrapUpAt": 98\r\n}\r\n', "98"),
                ("a fraction", '{"wrapUpAt": 98.5}', None),
                ("an exponent JSON.stringify writes", '{"wrapUpAt": 1e+21}', None),
                ("a hand-written exponent", '{"wrapUpAt": 9e1}', None),
                ("a negative", '{"wrapUpAt": -98}', None), ("a string", '{"wrapUpAt": "98"}', None),
                ("zero", '{"wrapUpAt": 0}', None), ("past 100", '{"wrapUpAt": 150}', None)):
            run, after, _ = self.run_setup(fresh_repo(), "--accounts", "1", "--repo", "acme/game", script=SWEEP,
                                           stdin=token, guard_settings=settings)
            self.assertEqual(run.returncode, 0, name + run.stderr)
            self.assertEqual(len(after["written"]), 1, name)
            want = [["acme/game", "REVIEW_ACCOUNT_CEILING", expected]] if expected else None
            self.assertEqual(after.get("variables"), want, name)

    def test_an_unreadable_guard_settings_file_leaves_the_variable_and_the_run_goes_on(self):
        run, after, _ = self.run_setup(fresh_repo(), "--accounts", "1", "--repo", "acme/game", script=SWEEP,
                                       stdin="sk-ant-oat01-aaaaaaaaaaaaaaaaaaaa\n",
                                       guard_settings='{"wrapUpAt": 98}', guard_mode=0)
        if os.access(os.path.join(self.dir, "config", "mods-data", "usage-guard", "settings.json"), os.R_OK):
            self.skipTest("this user or file system reads a file with no permissions")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(len(after["written"]), 1)
        self.assertNotIn("variables", after)

    def test_a_ceiling_outside_1_to_100_is_refused_before_any_call(self):
        for ceiling in ("0", "101", "9x", "-5", "050"):
            run, after, calls = self.run_setup(fresh_repo(), "--ceiling", ceiling, "--repo", "acme/game",
                                               script=SWEEP)
            self.assertEqual(run.returncode, 2, ceiling)
            self.assertEqual(calls, [], ceiling)

    def test_an_api_key_or_a_later_token_stands_in_for_the_first_token(self):
        run, _, _ = self.run_setup(fresh_repo(secrets=["ANTHROPIC_API_KEY"]), "--check")
        self.assertIn("ok       secret ANTHROPIC_API_KEY, with no account token", run.stdout)
        self.assertNotIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN", run.stdout)
        # With a later account's token, the key pays for the first attempts only.
        run, _, _ = self.run_setup(fresh_repo(secrets=["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN_2"]), "--check")
        self.assertIn("ok       secret ANTHROPIC_API_KEY, with no first account token", run.stdout)
        self.assertIn("ok       secret CLAUDE_CODE_OAUTH_TOKEN_2 (account 2)", run.stdout)
        self.assertNotIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN (", run.stdout)
        # With no key, every attempt runs on the first later account.
        run, _, _ = self.run_setup(fresh_repo(secrets=["CLAUDE_CODE_OAUTH_TOKEN_2"]), "--check")
        self.assertIn("ok       no CLAUDE_CODE_OAUTH_TOKEN, with a later account's token", run.stdout)
        self.assertIn("ok       secret CLAUDE_CODE_OAUTH_TOKEN_2 (account 2)", run.stdout)
        self.assertNotIn("MISSING  secret CLAUDE_CODE_OAUTH_TOKEN (", run.stdout)

    def test_names_that_could_break_out_of_a_string_are_refused(self):
        for args in (["--branch", 'ma"in'], ["--require", "a\\b"], ["--approvals", "11"],
                     ["--merge-style", "fast"]):
            run, _, calls = self.run_setup(fresh_repo(), *args)
            self.assertEqual(run.returncode, 2, args)
            self.assertEqual(calls, [], args)

    def test_the_app_counts_as_seen_once_it_has_commented(self):
        bot = {"user": {"login": "claude[bot]"}, "created_at": "2026-10-21T10:00:00Z", "body": "review"}
        run, _, _ = self.run_setup(fresh_repo(comments=[bot]), "--check")
        self.assertIn("ok       Claude GitHub App", run.stdout)
        run, _, _ = self.run_setup(fresh_repo(), "--check")
        self.assertIn("note     Claude GitHub App not confirmed", run.stdout)


if __name__ == "__main__":
    unittest.main()
