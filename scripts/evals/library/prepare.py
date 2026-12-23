"""Export just the server inputs. This never checks out a branch or modifies the user's setup."""

import argparse
import io
import json
import os
import shutil
import subprocess
import tarfile
from hashlib import sha256

from drive import BASE, ENV, HERE, LAB

INPUTS = ["packages", "plugins/worktable", "skills/worktable-library", "package.json"]
FIXTURES = ["regular", "empty", "crowded", "shared", "ask", "requested", "large"]


def git(*args):
    return subprocess.check_output(["git", *args], cwd=BASE)


def fingerprint(tree):
    digest = sha256()
    for root in INPUTS:
        f = tree / root
        for path in sorted(f.rglob("*") if f.is_dir() else [f]):
            if "node_modules" in path.relative_to(tree).parts or not path.is_file():
                continue
            digest.update(
                path.relative_to(tree).as_posix().encode() + b"\0" + sha256(path.read_bytes()).digest()
            )
    return digest.hexdigest()


def snapshot(base):
    return {
        "base": git("rev-parse", base).decode().strip(),
        "before": fingerprint(LAB / "before"),
        "after": fingerprint(LAB / "after"),
        "bun": subprocess.check_output(["bun", "--version"], text=True).strip(),
        "codex": subprocess.check_output(["codex", "--version"], text=True).strip(),
        "claude": subprocess.check_output(["claude", "--version"], text=True).strip(),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("baseline", help="Commit containing the old behavior")
    opt = parser.parse_args()
    os.umask(0o077)
    base = git("rev-parse", "--verify", opt.baseline + "^{commit}").decode().strip()
    if not (BASE / "node_modules").is_dir():
        raise SystemExit("Install repository dependencies first")
    if LAB.exists():
        raise SystemExit(f"Preserve or move the existing lab first: {LAB}")
    LAB.mkdir(parents=True)
    (LAB / "runs").mkdir()
    (LAB / "seeds").mkdir()
    before, after = LAB / "before", LAB / "after"
    before.mkdir()
    with tarfile.open(fileobj=io.BytesIO(git("archive", base, *INPUTS))) as source:
        source.extractall(before, filter="data")
    for name in (
        git("ls-files", "-z", "--cached", "--others", "--exclude-standard", *INPUTS).decode().split("\0")
    ):
        if not name or not (BASE / name).is_file():
            continue
        dest = after / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(BASE / name, dest)
    for tree in [before, after]:
        for directory in ["node_modules", "apps", "assets"]:
            (tree / directory).symlink_to(BASE / directory, target_is_directory=True)
        local = tree / "packages/node_modules/@worktable"
        local.mkdir(parents=True)
        for pkg in (tree / "packages").glob("*/package.json"):
            (local / pkg.parent.name).symlink_to(pkg.parent, target_is_directory=True)
    (LAB / "versions.json").write_text(json.dumps(snapshot(base), indent=2) + "\n")
    for name in FIXTURES:
        folder = LAB / "seeds" / name
        env = {
            **ENV,
            "HOME": str(LAB),
            "WORKTABLE_WORKSPACE": str(folder / "ws"),
            "WORKTABLE_APP_DIR": str(folder / "app"),
        }
        subprocess.run(["bun", HERE / "seed.ts", folder, name], cwd=BASE, env=env, check=True)
        print("Seeded", name, flush=True)


if __name__ == "__main__":
    main()
