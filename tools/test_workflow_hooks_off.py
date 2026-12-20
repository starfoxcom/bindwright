"""The review workflows run every git call with hooks off, config-defined hooks included."""

import glob
import os
import shutil
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEMPLATES = os.path.join(ROOT, "_core", "project-template", ".github", "workflows")
WORKFLOWS = sorted(
    glob.glob(os.path.join(ROOT, ".github", "workflows", "claude*.yml"))
    + glob.glob(os.path.join(TEMPLATES, "claude*.yml.template"))
)
# The client-side events a review job's git work can fire: one probe hook defined in config each.
PROBED_EVENTS = ("pre-commit", "pre-merge-commit", "prepare-commit-msg", "commit-msg",
                 "post-commit", "pre-rebase", "post-checkout", "post-merge", "pre-push",
                 "reference-transaction", "pre-auto-gc", "post-rewrite", "post-index-change")


def workflow_env(path):
    """The workflow-wide `env:` block as a dict: the top-level mapping only, quotes removed."""
    env, inside = {}, False
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.rstrip() == "env:":
                inside = True
            elif inside and line.startswith("  ") and ":" in line and not line.lstrip().startswith("#"):
                key, value = line.strip().split(":", 1)
                env[key] = value.strip().strip('"')
            elif inside and line.strip() and not line.startswith(" "):
                break
    return env


def git_version():
    """The (major, minor) of the git on PATH, from `git version 2.56.0.windows.4` and the like."""
    found = subprocess.run(["git", "--version"], capture_output=True, text=True, check=True)
    return tuple(int(part) for part in found.stdout.split()[2].split(".")[:2])


class WorkflowHooksOff(unittest.TestCase):
    def setUp(self):
        self.runs = 0
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.repo = os.path.join(self.root, "repo")
        self.marker = os.path.join(self.root, "fired.txt").replace("\\", "/")
        hooks = os.path.join(self.root, "hooks")
        os.makedirs(self.repo)
        os.makedirs(hooks)
        with open(os.path.join(hooks, "post-checkout"), "w", newline="\n") as f:
            f.write(f'#!/bin/sh\necho folder >> "{self.marker}"\n')
        os.chmod(os.path.join(hooks, "post-checkout"), 0o755)
        config = os.path.join(self.root, "runner.gitconfig")
        with open(config, "w") as f:
            f.write(f"[core]\n\thooksPath = {hooks.replace(os.sep, '/')}\n")
            for event in PROBED_EVENTS:
                f.write(f'[hook "probe-{event}"]\n\tevent = {event}\n'
                        f'\tcommand = echo {event} >> "{self.marker}"\n')
        self.runner = dict(os.environ, GIT_CONFIG_GLOBAL=config, GIT_CONFIG_NOSYSTEM="1",
                           GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t",
                           GIT_COMMITTER_EMAIL="t@t")
        for key in [k for k in self.runner if k.startswith("GIT_CONFIG_") and k[11:].split("_")[0] in
                    ("COUNT", "KEY", "VALUE")]:
            del self.runner[key]
        self.git("init", "-q", "-b", "main")
        # gc --auto runs, and fires pre-auto-gc, once the repo holds more than one pack.
        self.git("config", "gc.autoPackLimit", "1")
        self.git("config", "gc.autoDetach", "false")
        self.git("commit", "-q", "--allow-empty", "-m", "base")
        self.remote = os.path.join(self.root, "remote.git")
        self.git("init", "-q", "--bare", self.remote)
        # The push target stands in for the forge. Git clears GIT_CONFIG_* for the receiving end
        # of a push to a local path, so the probes are switched off in its own config instead.
        for event in PROBED_EVENTS:
            self.git("-C", self.remote, "config", f"hook.probe-{event}.enabled", "false")

    def git(self, *args, env=None):
        subprocess.run(["git", *args], cwd=self.repo, env=env or self.runner, check=True,
                       capture_output=True)

    def fired(self):
        if not os.path.exists(self.marker):
            return []
        with open(self.marker) as f:
            fired = f.read().split()
        os.remove(self.marker)
        return fired

    def commit_file(self, name, env, *flags):
        with open(os.path.join(self.repo, name), "w") as f:
            f.write(name)
        self.git("add", name, env=env)
        self.git("commit", "-q", *flags, "-m", name, env=env)

    def exercise(self, env):
        """Git work that fires every probed event: a worktree, checkouts, commits, an amend, a
        rebase, a merge, a push and an automatic gc."""
        self.runs += 1
        side = f"side-{self.runs}"
        tree = os.path.join(self.root, f"tree-{self.runs}")
        self.git("worktree", "add", "-q", "--detach", tree, "HEAD", env=env)
        self.git("checkout", "-q", "-b", side, env=env)
        self.commit_file(f"{side}.txt", env)
        self.commit_file(f"{side}.txt", env, "--amend")
        self.git("checkout", "-q", "main", env=env)
        self.commit_file(f"main-{self.runs}.txt", env)
        self.git("repack", "-q", env=env)
        self.git("checkout", "-q", side, env=env)
        self.git("rebase", "-q", "main", env=env)
        self.git("checkout", "-q", "main", env=env)
        self.git("merge", "-q", "--no-ff", "--no-edit", side, env=env)
        self.git("repack", "-q", env=env)
        self.git("push", "-q", self.remote, f"HEAD:refs/heads/{side}", env=env)
        self.git("gc", "--auto", "--quiet", env=env)

    def test_no_hook_of_the_runner_fires_under_a_review_workflow(self):
        self.exercise(self.runner)
        fired = self.fired()
        self.assertIn("folder", fired, "the hooks-folder probe must fire without the workflow's settings")
        if not set(PROBED_EVENTS) & set(fired):
            self.skipTest("this git does not run hooks defined in git config (Git 2.54 and later)")
        self.assertEqual(sorted(set(PROBED_EVENTS) - set(fired)), [],
                         "every probed event must fire without the workflow's settings")
        if git_version() < (2, 55):
            self.skipTest("this git runs hooks defined in git config but cannot switch them off "
                          "(hook.<event>.enabled is Git 2.55 and later)")
        self.assertTrue(WORKFLOWS)
        for path in WORKFLOWS:
            with self.subTest(workflow=os.path.basename(path)):
                settings = workflow_env(path)
                count = int(settings.get("GIT_CONFIG_COUNT", "0"))
                self.assertEqual(count, sum(1 for k in settings if k.startswith("GIT_CONFIG_KEY_")))
                self.exercise(dict(self.runner, **settings))
                self.assertEqual(self.fired(), [])


if __name__ == "__main__":
    unittest.main()
