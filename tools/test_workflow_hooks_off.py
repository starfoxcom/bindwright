"""The review workflows run every git call with hooks off, config-defined hooks included."""

import glob
import os
import shutil
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from temp_folder import temp_folder  # noqa: E402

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
        self.root = temp_folder(self)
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
        """The name of each hook that ran since the last call. A line holds the name, then the
        arguments git passes that hook."""
        if not os.path.exists(self.marker):
            return []
        with open(self.marker) as f:
            fired = [line.split()[0] for line in f]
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
        self.assertTrue(WORKFLOWS)
        for path in WORKFLOWS:
            with self.subTest(workflow=os.path.basename(path)):
                settings = workflow_env(path)
                count = int(settings.get("GIT_CONFIG_COUNT", "0"))
                self.assertEqual(count, sum(1 for k in settings if k.startswith("GIT_CONFIG_KEY_")))
                self.exercise(dict(self.runner, **settings))
                fired = self.fired()
                if git_version() < (2, 55):
                    # No switch per event there: the block stops the hooks folder alone, and the
                    # step in the checkout covers the rest.
                    self.assertNotIn("folder", fired)
                else:
                    self.assertEqual(fired, [])


LIVE = [path for path in WORKFLOWS if path.endswith(".yml")]
STEP = "- name: Keep git hooks off in the checkout's own config"


def hooks_off_steps(path):
    """The `run:` script of each step that writes the hook switches into the checkout's own config."""
    with open(path, encoding="utf-8") as f:
        lines = f.read().splitlines()
    scripts = []
    for i, line in enumerate(lines):
        if line.strip() != STEP:
            continue
        run = next(j for j in range(i + 1, len(lines)) if lines[j].strip() == "run: |")
        indent = len(lines[run + 1]) - len(lines[run + 1].lstrip())
        body = []
        for text in lines[run + 1:]:
            if text.strip() and len(text) - len(text.lstrip()) < indent:
                break
            body.append(text[indent:])
        scripts.append("\n".join(body) + "\n")
    return scripts


class CheckoutConfigHooksOff(WorkflowHooksOff):
    """Git calls that drop the workflow-wide block (the review action's commit wrappers, steps
    under env -i) still run no hook once the step has written the switches into the checkout's
    config. The templates bind to the live files byte for byte (engine/test/gate.test.js), so each
    distinct copy of the step in the live files is run once."""

    prefix = ()
    # True: the runner's hooks sit in ~/.config/git/config, and the step's environment points git at
    # other files.
    redirected = False
    # The workflow-wide block is the parent class's test; not run again here.
    test_no_hook_of_the_runner_fires_under_a_review_workflow = None

    def setUp(self):
        super().setUp()
        self.home = os.path.join(self.root, "home")
        user = os.path.join(self.home, *((".config", "git", "config") if self.redirected else (".gitconfig",)))
        os.makedirs(os.path.dirname(user))
        shutil.copy(self.runner["GIT_CONFIG_GLOBAL"], user)
        self.step_env = {"RUNNER_TEMP": self.root.replace("\\", "/"), "LC_ALL": "C.UTF-8"}
        if self.redirected:
            empty = os.path.join(self.root, "empty-config")
            os.makedirs(empty)
            self.step_env["XDG_CONFIG_HOME"] = empty.replace("\\", "/")
            self.step_env["GIT_CONFIG_GLOBAL"] = os.path.join(empty, "none").replace("\\", "/")
            open(self.step_env["GIT_CONFIG_GLOBAL"], "w").close()
            self.step_env["GIT_CONFIG"] = self.step_env["GIT_CONFIG_GLOBAL"]
        self.odd_names = {"unnamed": b""}
        if os.name == "posix":
            # Windows passes arguments as Unicode, so no switch can name this hook there.
            self.odd_names["not-utf8"] = b"caf\xe9"
        with open(user, "ab") as f:
            # A parallel key under an event's name turns that event's switch into a per-hook one.
            for event in (b"pre-commit", b"post-checkout"):
                f.write(b'[hook "' + event + b'"]\n\tparallel = true\n')
            f.write(b"[user]\n\tname = t\n\temail = t@t\n")
            for probe, name in self.odd_names.items():
                f.write(b'[hook "' + name + b'"]\n\tevent = post-checkout\n'
                        + f'\tcommand = echo {probe} >> "{self.marker}"\n'.encode())
        scrubbed = {k: v for k, v in os.environ.items()
                    if (not k.startswith("GIT_") or k.startswith(("GIT_AUTHOR_", "GIT_COMMITTER_")))
                    and k != "XDG_CONFIG_HOME"}
        self.wrapper = dict(scrubbed, HOME=self.home)
        self.cleared = {"PATH": os.environ["PATH"], "HOME": self.home, "LANG": "C.UTF-8"}
        if "SYSTEMROOT" in os.environ:
            self.cleared["SYSTEMROOT"] = os.environ["SYSTEMROOT"]

    def git(self, *args, env=None):
        done = subprocess.run(["git", *self.prefix, *args], cwd=self.repo, env=env or self.runner,
                              capture_output=True, text=True)
        if done.returncode:
            raise AssertionError(f"git {' '.join(args)}: {done.stderr}")

    def run_script(self, script):
        step = os.path.join(self.root, "step.sh")
        with open(step, "w", newline="\n") as f:
            f.write(script)
        # GitHub runs a step's script with -e: a command that fails stops it.
        return subprocess.run([shutil.which("bash"), "-e", step.replace("\\", "/")], cwd=self.repo,
                              capture_output=True, text=True, env=dict(self.wrapper, **self.step_env))

    def run_step(self, script):
        ran = self.run_script(script)
        self.assertEqual(ran.returncode, 0, ran.stdout + ran.stderr)

    def set_system_config(self, text):
        """Gives the step a git whose system config holds `text`, under a runner that turned that
        file off. Returns the file's path."""
        folder = os.path.join(self.root, "bin")
        os.makedirs(folder)
        system = os.path.join(folder, "system.gitconfig")
        with open(system, "w") as f:
            f.write(text)
        with open(os.path.join(folder, "git"), "w", newline="\n") as f:
            f.write(f'''#!/bin/sh
export GIT_CONFIG_SYSTEM="${{GIT_CONFIG_SYSTEM-{system.replace(os.sep, "/")}}}"
exec "{shutil.which("git").replace(os.sep, "/")}" "$@"
''')
        os.chmod(os.path.join(folder, "git"), 0o755)
        self.step_env["GIT_CONFIG_NOSYSTEM"] = "1"
        self.step_env["PATH"] = folder + os.pathsep + os.environ["PATH"]
        return system

    def test_the_checkout_config_keeps_hooks_off_without_the_workflow_block(self):
        # The review action's wrappers pass these two and nothing that switches hooks off.
        self.prefix = ("-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit")
        self.exercise(self.wrapper)
        fired = set(self.fired())
        if not set(PROBED_EVENTS) & fired:
            self.skipTest("this git does not run hooks defined in git config (Git 2.54 and later)")
        self.assertEqual(sorted((set(PROBED_EVENTS) | {"folder", *self.odd_names}) - fired), [],
                         "every probe must fire without the checkout's switches")
        scripts = sorted({script for path in LIVE for script in hooks_off_steps(path)})
        self.assertTrue(scripts, "the live workflows hold the step")
        state = os.path.join(self.repo, ".git", "config")
        with open(state, "rb") as f:
            pristine = f.read()
        for number, script in enumerate(scripts):
            for name, env, prefix in (("wrapper", self.wrapper, self.prefix), ("env -i", self.cleared, ())):
                with self.subTest(step=number, run=name):
                    with open(state, "wb") as f:
                        f.write(pristine)
                    self.run_step(script)
                    self.prefix = prefix
                    self.exercise(env)
                    self.assertEqual(self.fired(), [])


class RedirectedConfigHooksOff(CheckoutConfigHooksOff):
    redirected = True


class UnreadableSystemConfigHooksOff(RedirectedConfigHooksOff):
    """The runner turned off a system config it cannot open: the step still names every other hook."""

    def setUp(self):
        super().setUp()
        system = self.set_system_config("[core]\n")
        if os.name == "posix":
            os.chmod(system, 0)
        else:
            # Windows ignores the mode, so Everyone (S-1-1-0) is denied reading; git only warns there.
            subprocess.run(["icacls", system, "/deny", "*S-1-1-0:(RD)"], check=True, capture_output=True)
        try:
            open(system).close()
        except PermissionError:
            return
        self.skipTest("this user can open a file that lets nobody read it")


class BrokenSystemIncludeStopsTheStep(CheckoutConfigHooksOff):
    """A system config that breaks only through a file in the home folder still runs its hooks under
    another home, as the steps under env -i have, so the step must not pass."""

    test_the_checkout_config_keeps_hooks_off_without_the_workflow_block = None
    # More of the system config, after the include that breaks. {root} is the test's folder.
    also = ""

    def test_the_step_stops(self):
        self.set_system_config(f'[hook "system"]\n\tevent = post-checkout\n'
                               f'\tcommand = echo system >> "{self.marker}"\n'
                               "[include]\n\tpath = ~/broken.gitconfig\n"
                               + self.also.format(root=self.root.replace(os.sep, "/")))
        for folder in (self.home, self.root):
            with open(os.path.join(folder, "broken.gitconfig"), "w") as f:
                f.write("[broken")
        for path in LIVE:
            for number, script in enumerate(hooks_off_steps(path)):
                with self.subTest(workflow=os.path.basename(path), step=number):
                    ran = self.run_script(script)
                    self.assertNotEqual(ran.returncode, 0, "the step passed without the system hook's name")
                    self.assertIn("broken.gitconfig", ran.stderr)


class SecondBrokenIncludeStopsTheStep(BrokenSystemIncludeStopsTheStep):
    """The same system config with a second broken include, for a repo at the home folder itself. No
    checkout matches it, but git run with a stand-in home and repo does, so git failing there does
    not say that a later git call fails too."""

    also = '[includeIf "gitdir:~"]\n\tpath = {root}/broken.gitconfig\n'


# The first and last line of the commands that make a second folder with the PR's files in it, by
# the folder's variable in them.
SECOND_FOLDERS = {
    "wt": ("worktree add --quiet --detach", 'reset --quiet --hard'),
    "tree": ("git clone --quiet --shared", 'checkout --quiet --detach "$merge"'),
}


def second_folder_scripts(path):
    """(variable, script) for each second folder the workflow makes from its checkout. A script opens
    with the first line of its step, which clears what would point git at another config."""
    with open(path, encoding="utf-8") as f:
        lines = f.read().splitlines()
    scripts = []
    for variable, (first, last) in SECOND_FOLDERS.items():
        start = next((i for i, line in enumerate(lines) if first in line), None)
        if start is not None:
            end = next(i for i in range(start, len(lines)) if last in lines[i])
            run = next(i for i in range(start, 0, -1) if lines[i].strip() == "run: |")
            body = ["set -euo pipefail", lines[run + 1], *lines[start:end + 1]]
            scripts.append((variable, "\n".join(body) + "\n"))
    return scripts


class SecondFolderHooksOff(CheckoutConfigHooksOff):
    """The worktree or the clone a workflow makes from its checkout gets the PR's files, and no hook
    the runner's config includes for that folder alone (includeIf gitdir) runs in it."""

    test_the_checkout_config_keeps_hooks_off_without_the_workflow_block = None

    def setUp(self):
        super().setUp()
        included = os.path.join(self.root, "included.gitconfig")
        with open(included, "w") as f:
            for event in ("post-checkout", "post-index-change"):
                f.write(f'[hook "included-{event}"]\n\tevent = {event}\n'
                        f'\tcommand = echo included-{event} >> "{self.marker}"\n'
                        f'[hook "{event}"]\n\tparallel = true\n')
        with open(os.path.join(self.home, ".gitconfig"), "a") as f:
            for folder in ("**/worktrees/**", "**/second-*/.git"):
                f.write(f'[includeIf "gitdir:{folder}"]\n\tpath = {included.replace(os.sep, "/")}\n')
        info = os.path.join(self.repo, ".git", "info")
        os.makedirs(info, exist_ok=True)
        open(os.path.join(info, "attributes"), "w").close()

    def add_submodule(self, env):
        """An initialised submodule in the checkout, as an earlier job in a reused workspace leaves
        one, under a runner config that recurses into submodules."""
        module = os.path.join(self.root, "module")
        self.git("init", "-q", module, env=env)
        self.git("-C", module, "commit", "-q", "--allow-empty", "-m", "module", env=env)
        self.git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add",
                 module.replace("\\", "/"), "module", env=env)
        self.git("commit", "-q", "-m", "module", env=env)
        with open(os.path.join(self.home, ".gitconfig"), "a") as f:
            f.write("[submodule]\n\trecurse = true\n")

    def test_no_included_hook_fires_in_a_second_folder(self):
        if git_version() < (2, 54):
            self.skipTest("this git does not run hooks defined in git config (Git 2.54 and later)")
        block = dict(self.wrapper, **workflow_env(LIVE[0]))
        self.commit_file("tracked.txt", block)
        self.add_submodule(block)
        plain = os.path.join(self.root, "second-plain")
        self.git("worktree", "add", "-q", "--detach", plain, "HEAD", env=block)
        self.git("-C", plain, "checkout", "-q", "HEAD", "--", "tracked.txt", env=block)
        self.assertLessEqual({"included-post-checkout", "included-post-index-change"}, set(self.fired()),
                             "both included probes must fire without the workflows' own reads")
        base = self.step_env
        made = 0
        for path in LIVE:
            self.step_env = dict(base, **workflow_env(path))
            self.run_step(hooks_off_steps(path)[0])
            self.fired()
            for variable, script in second_folder_scripts(path):
                made += 1
                with self.subTest(workflow=os.path.basename(path), folder=variable):
                    folder = os.path.join(self.root, f"second-{made}")
                    self.step_env.update({variable: folder.replace("\\", "/"), "HEAD_SHA": "HEAD",
                                          "merge": "HEAD", "GITHUB_WORKSPACE": self.repo.replace("\\", "/")})
                    if variable == "tree":
                        os.makedirs(folder)
                    self.run_step(script)
                    # On Git 2.54 a clone sets its first refs before the script can write a switch
                    # into its config. It holds no file of the PR yet.
                    clone_runs_hooks = (variable == "tree" and git_version() < (2, 55)
                                        and not self.redirected)
                    self.assertEqual(set(self.fired()),
                                     {"reference-transaction"} if clone_runs_hooks else set())
                    self.assertTrue(os.path.exists(os.path.join(folder, "tracked.txt")))
                    self.git("-C", folder, "checkout", "-q", "HEAD", "--", "tracked.txt",
                             env=dict(self.wrapper, **workflow_env(path)))
                    self.assertEqual(self.fired(), [])
        self.assertEqual(made, 3, "both review worktrees and the template check's clone are run")


class RedirectedSecondFolderHooksOff(SecondFolderHooksOff):
    """The include sits in a config file the workflow's environment masks."""

    redirected = True


class UnnamedHookOff(CheckoutConfigHooksOff):
    """Git 2.54 runs a hook set under a plain [hook] section, as one with an empty name, and no
    search by name finds it. Git 2.55 and later ignore that section, so there only the switch shows."""

    test_the_checkout_config_keeps_hooks_off_without_the_workflow_block = None

    def switch(self, folder):
        read = subprocess.run(["git", "-C", folder, "config", "--local", "--get", "hook..enabled"],
                              capture_output=True, text=True, env=self.wrapper)
        return read.stdout.strip()

    def test_a_hook_without_a_name_is_switched_off(self):
        with open(os.path.join(self.home, ".gitconfig"), "w") as f:
            f.write(f'[hook]\n\tevent = post-checkout\n\tcommand = echo plain >> "{self.marker}"\n'
                    "[user]\n\tname = t\n\temail = t@t\n")
        self.exercise(self.wrapper)
        self.assertEqual("plain" in self.fired(), git_version() == (2, 54))
        info = os.path.join(self.repo, ".git", "info")
        os.makedirs(info, exist_ok=True)
        open(os.path.join(info, "attributes"), "w").close()
        state = os.path.join(self.repo, ".git", "config")
        with open(state, "rb") as f:
            pristine = f.read()
        for path in LIVE:
            for number, script in enumerate(hooks_off_steps(path)):
                with self.subTest(workflow=os.path.basename(path), step=number):
                    with open(state, "wb") as f:
                        f.write(pristine)
                    self.run_step(script)
                    self.assertEqual(self.switch(self.repo), "false")
                    self.exercise(self.wrapper)
                    self.assertEqual(self.fired(), [])
            clone = dict(second_folder_scripts(path)).get("tree")
            if clone:
                folder = os.path.join(self.root, "second-clone")
                os.makedirs(folder)
                self.step_env.update({"tree": folder.replace("\\", "/"), "merge": "HEAD",
                                      "GITHUB_WORKSPACE": self.repo.replace("\\", "/")})
                self.run_step(clone)
                self.assertEqual(self.switch(folder), "false")


if __name__ == "__main__":
    unittest.main()
