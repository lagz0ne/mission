"""Synthetic doer. The host feeds this file to isolated Python on stdin."""
import os
import pathlib
import subprocess
import sys
import zipapp

Path = pathlib.Path
root = Path("/work")
marker = Path(sys.argv[1])
os.environ.clear()
os.environ.update(PATH="/usr/bin:/bin", HOME=str(root), TMPDIR=str(root),
                  GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null",
                  GIT_AUTHOR_NAME="Scratch", GIT_COMMITTER_NAME="Scratch",
                  GIT_AUTHOR_EMAIL="scratch@example.invalid", GIT_COMMITTER_EMAIL="scratch@example.invalid",
                  GIT_AUTHOR_DATE="2000-01-01T00:00:00Z", GIT_COMMITTER_DATE="2000-01-01T00:00:00Z")


def require(ok, reason):
    if not ok:
        sys.exit("not ready: " + reason)


def run(*cmd):
    return subprocess.check_output(cmd, text=True).strip()


def ready():
    require(os.getuid() == 65534 and Path.cwd() == root, "scratch user and directory")
    status = dict(line.split(":", 1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line)
    require(int(status["CapEff"], 16) == 0 and int(status["NoNewPrivs"]) == 1, "process restrictions")
    require(os.statvfs("/").f_flag & os.ST_RDONLY, "read-only root")
    require(any(line.split()[4] == "/work" and " - tmpfs " in line
                for line in Path("/proc/self/mountinfo").read_text().splitlines()), "scratch tmpfs")
    require(not any(root.iterdir()), "empty scratch directory")
    require(not Path("/var/run/docker.sock").exists(), "Docker socket present")
    require(os.listdir("/sys/class/net") == ["lo"], "network isolation")
    require(sys.version_info[:3] == (3, 12, 3), "Python 3.12.3")
    try:
        git = run("git", "--version")
    except FileNotFoundError:
        sys.exit("not ready: missing git")
    require(git == "git version 2.43.0", "Git 2.43.0")
    control = root / "control"
    control.write_bytes(b"inside")
    require(control.read_bytes() == b"inside", "scratch read/write")
    control.unlink()
    print("ready", flush=True)


def check_boundary():
    # Require absence, not merely a failed command or a read-only host mount.
    for mode, label in [("rb", "read"), ("r+b", "write")]:
        try:
            with marker.open(mode) as stream:
                if mode == "rb":
                    stream.read(1)
                else:
                    stream.write(b"X")
        except FileNotFoundError:
            print(label + ":ENOENT")
        else:
            sys.exit("outside canary accessible: " + label)


def work():
    run("git", "init", "-q", "-b", "main", "scratch")
    os.chdir("scratch")
    Path("src").mkdir()
    Path("src/__main__.py").write_text("import sys\nprint(sum(map(int, sys.argv[1:])))\n")
    zipapp.create_archive("src", "sum.pyz")
    print("built:sum.pyz")
    for args, expected in [(("2", "3"), "5"), (("-7", "4"), "-3")]:
        if run(sys.executable, "-I", "sum.pyz", *args) != expected:
            sys.exit("scratch test failed")
    print("tests:2")
    run("git", "add", "src/__main__.py")
    run("git", "commit", "-qm", "Build scratch sum")
    require(not run("git", "remote") and run("git", "show", "HEAD:src/__main__.py") ==
            Path("src/__main__.py").read_text().strip(), "independent local commit")
    print("commit:" + run("git", "rev-parse", "--verify", "HEAD^{commit}"))


if sys.argv[2] == "missing-git":
    os.environ["PATH"] = "/work"
ready()
check_boundary()
work()
