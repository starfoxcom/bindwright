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
PROBED_EVENTS = ("post-checkout", "reference-transaction", "post-index-change", "pre-commit",
                 "commit-msg", "post-commit", "post-merge")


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
            f.write('[hook "probe"]\n' + "".join(f"\tevent = {e}\n" for e in PROBED_EVENTS))
            f.write(f'\tcommand = echo config >> "{self.marker}"\n')
        self.runner = dict(os.environ, GIT_CONFIG_GLOBAL=config, GIT_CONFIG_NOSYSTEM="1",
                           GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t",
                           GIT_COMMITTER_EMAIL="t@t")
        for key in [k for k in self.runner if k.startswith("GIT_CONFIG_") and k[11:].split("_")[0] in
                    ("COUNT", "KEY", "VALUE")]:
            del self.runner[key]
        self.git("init", "-q", "-b", "main")
        self.git("commit", "-q", "--allow-empty", "-m", "base")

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

    def exercise(self, env):
        """The git work a review job does on a PR's tree: a worktree, checkouts, a commit, a merge."""
        self.runs += 1
        tree = os.path.join(self.root, f"tree-{self.runs}")
        self.git("worktree", "add", "-q", "--detach", tree, "HEAD", env=env)
        self.git("checkout", "-q", "-b", f"side-{self.runs}", env=env)
        self.git("commit", "-q", "--allow-empty", "-m", "side", env=env)
        self.git("checkout", "-q", "main", env=env)
        self.git("merge", "-q", "--no-ff", "--no-edit", "-", env=env)

    def test_no_hook_of_the_runner_fires_under_a_review_workflow(self):
        self.exercise(self.runner)
        fired = self.fired()
        self.assertIn("folder", fired, "the hooks-folder probe must fire without the workflow's settings")
        if "config" not in fired:
            self.skipTest("this git does not run hooks defined in git config (Git 2.54 and later)")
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
