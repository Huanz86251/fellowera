#!/usr/bin/env python3
"""Review and remove a small batch of inactive FellowEra Account releases."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path, PurePosixPath

SHA = re.compile(r"[0-9a-f]{40}\Z")
DIGEST = re.compile(r"[0-9a-f]{64}\Z")
DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
COMMON = set("source-revision .release-checksum node_modules package.json package-lock.json scripts src".split())
LAYOUTS = [COMMON | set(extra.split()) for extra in (
    ".npm-deploy.log tests", ".npm-deploy.log tools", ".npm-deploy.log", ".runtime-files.sha256 tools",
    ".runtime-files.sha256 tools .dependency-projection.json", ".runtime-files.sha256 tools .account-dependencies.json",
)]
DATA = re.compile(r"(^|/)(?:\.env(?:\..*)?|\.npmrc|\.git|vault|secrets?|id_(?:rsa|ed25519)|[^/]+\.(?:sqlite[3]?|db|pem|key|p12)(?:-(?:wal|shm|journal))?)(?:/|$)", re.I)
PROPS = ("Id", "MainPID", "WorkingDirectory", "ExecStart", "ExecStartPre", "ExecStartPost", "ExecStop",
         "ExecStopPost", "ExecReload", "RootDirectory", "RootImage", "FragmentPath", "DropInPaths")
ACCOUNT = "fellowera-latex-account.service"


def require(value, message):
    if not value:
        raise ValueError(message)


def raise_walk_error(error):
    raise error


def packed(value):
    return json.dumps(value, separators=(",", ":"), sort_keys=True, ensure_ascii=True).encode()


def digest(value):
    return hashlib.sha256(value).hexdigest()


def read_file(path, limit=32 * 1024 * 1024):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        opened = os.fstat(stream.fileno())
        require(stat.S_ISREG(opened.st_mode) and opened.st_size <= limit, "Invalid metadata file.")
        data = stream.read(limit + 1)
        require(len(data) <= limit, "Metadata file is too large.")
        return data


def plain(path, device=None):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and (device is None or info.st_dev == device)
            and not info.st_mode & 0o022, "Unexpected directory, permissions or storage device.")
    return info


def identity(info):
    result = [info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid]
    if not stat.S_ISDIR(info.st_mode):
        result += [info.st_size, info.st_mtime_ns]
    return result


def release_marker(path, revision):
    require(read_file(path / "source-revision", 128) in (revision.encode(), (revision + "\n").encode()),
            "Release source marker mismatch.")
    checksum = read_file(path / ".release-checksum", 128).decode().removesuffix("\n")
    require(DIGEST.fullmatch(checksum), "Release archive checksum is invalid.")
    return checksum


def layout(deploy, explicit):
    info = plain(deploy)
    releases = deploy / "releases"
    plain(releases, info.st_dev)
    link = deploy / "current"
    require(link.is_symlink(), "Current is not a release symlink.")
    raw = os.readlink(link)
    revision = Path(raw).name
    require(SHA.fullmatch(revision) and raw in (str(releases / revision), "releases/" + revision),
            "Current must point directly at a single release.")
    require(explicit is None or explicit == revision, "Current and --active disagree.")
    current = releases / revision
    plain(current, info.st_dev)
    checksum = release_marker(current, revision)
    entries = sorted(entry.name for entry in releases.iterdir())
    require(all(SHA.fullmatch(name) for name in entries), "Unexpected entry or deployment stage in releases.")
    for name in entries:
        plain(releases / name, info.st_dev)
    return releases, revision, checksum, raw, info.st_dev


def safe_name(name):
    require(name and not any(ord(char) < 32 or ord(char) == 127 for char in name),
            "Unexpected file name in release.")


def runtime_manifest(release, rows):
    checksum_file = ".runtime-files.sha256"
    if checksum_file not in rows:
        return
    signed = set()
    for line in read_file(release / checksum_file).decode().splitlines():
        match = re.fullmatch(r"([0-9a-f]{64}) [ *](?:\./)?([^\\]+)", line)
        require(match, "Unexpected runtime checksum format.")
        expected, name = match.groups()
        parts = PurePosixPath(name).parts
        require(parts and all(item not in (".", "..", "/") for item in parts) and name not in signed
                and name in rows and stat.S_ISREG(rows[name][2]), "Unexpected runtime manifest entry.")
        require(digest(read_file(release / name)) == expected, "Runtime checksum mismatch.")
        signed.add(name)
    require({"package.json", "package-lock.json"} <= signed, "Incomplete runtime manifest.")
    signed_dirs = {str(parent) for name in signed for parent in PurePosixPath(name).parents}
    extra = {name for name, row in rows.items() if name.split("/")[0] in ("scripts", "src", "tools", "tests")
             and name not in (signed_dirs if stat.S_ISDIR(row[2]) else signed)}
    require(not extra, "Unlisted runtime files or folders.")


def dependencies_match_layout(release, rows):
    lock = json.loads(read_file(release / "node_modules/.package-lock.json"))
    packages = lock.get("packages")
    require(isinstance(packages, dict), "Unrecognized installed npm lock.")
    prefixes = {str(parent) for package in packages for parent in PurePosixPath(package).parents}
    for name in rows:
        if not name.startswith("node_modules/"):
            continue
        if name == "node_modules/.package-lock.json" or name == "node_modules/.bin" or name.startswith("node_modules/.bin/"):
            continue
        prefix, _, item = name.rpartition("node_modules/")
        deepest = item.split("/")
        if deepest[0] == ".bin":
            require(prefix.removesuffix("/") in packages, "Unexpected nested npm bin directory.")
            continue
        package_end = 2 if deepest[0].startswith("@") else 1
        package = prefix + "node_modules/" + "/".join(deepest[:package_end])
        require(package in packages or name in prefixes,
                "Unlisted installed package or dependency entry.")


def tree(release, device):
    rows = {}
    top = {item.name for item in release.iterdir()}
    require(top in LAYOUTS, "Unrecognized release layout or extra user files.")
    for base, folders, filenames, fd in os.fwalk(release, follow_symlinks=False, onerror=raise_walk_error):
        relative = Path(base).relative_to(release)
        for name in folders + filenames:
            path = (relative / name).as_posix()
            safe_name(path)
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            mode = info.st_mode
            require(info.st_dev == device and (stat.S_ISLNK(mode) or not mode & 0o022)
                    and not DATA.search(path) and not mode & 0o6000, "Unsafe or unexpected release content.")
            if stat.S_ISLNK(mode):
                target = os.readlink(name, dir_fd=fd)
                safe_name(target)
                resolved = Path(os.path.normpath(release / relative / target))
                require(path.startswith("node_modules/") and not os.path.isabs(target)
                        and resolved.is_relative_to(release / "node_modules"), "External or unexpected release symlink.")
                rows[path] = identity(info) + [target]
            else:
                require(stat.S_ISDIR(mode) or stat.S_ISREG(mode), "Special file in release.")
                rows[path] = identity(info)
    for name in top:
        tail = rows[name]
        directories = {"node_modules", "scripts", "src", "tools", "tests"}
        required_type = stat.S_ISDIR if name in directories else stat.S_ISREG
        require(required_type(tail[2]), "Unexpected release entry type.")
    runtime_manifest(release, rows)
    dependencies_match_layout(release, rows)
    return rows


def service_properties():
    names = subprocess.check_output(["systemctl", "list-units", "--type=service", "--all", "--no-legend",
                                     "--plain", "--no-pager"], text=True, timeout=15)
    units = {line.split()[0] for line in names.splitlines() if line.split()}
    units.add(ACCOUNT)
    records = {}
    ordered = sorted(units)
    for offset in range(0, len(ordered), 40):
        raw = subprocess.check_output(["systemctl", "show", "--no-pager", "--all",
                                      "--property=" + ",".join(PROPS), "--", *ordered[offset:offset + 40]],
                                     text=True, timeout=15)
        for section in raw.strip().split("\n\n"):
            pairs = dict(line.split("=", 1) for line in section.splitlines() if "=" in line)
            if "Id" in pairs:
                records[pairs["Id"]] = pairs
    require(ACCOUNT in records and units <= records.keys(), "Unable to inspect all loaded service units.")
    return records


def proc_refs(proc, candidates, service_pid, current):
    pattern = candidate_pattern(candidates)
    blockers = set()
    require(os.readlink(proc / str(service_pid) / "cwd") == str(current), "Account process cwd is not the active release.")
    for entry in sorted(proc.iterdir(), key=lambda item: item.name):
        if not entry.name.isdecimal():
            continue
        try:
            control = (entry / "stat").read_bytes()
            if control.rsplit(b")", 1)[-1].split()[0] in (b"Z", b"X"):
                continue
            args = (entry / "cmdline").read_bytes()
            fields = [(entry / "maps").read_bytes(), args, (entry / "mountinfo").read_bytes()]
            # Kernel threads have no user mappings, executable or cwd.
            if args or fields[0]:
                for part in ("cwd", "exe", "root"):
                    fields.append(os.fsencode(os.readlink(entry / part)))
            for fd in (entry / "fd").iterdir():
                try:
                    fields.append(os.fsencode(os.readlink(fd)))
                except FileNotFoundError:
                    continue
            if any(pattern.search(field.replace(b"\\040", b" ")) for field in fields):
                blockers.add("process " + entry.name)
        except (FileNotFoundError, ProcessLookupError):
            # A missing individual ephemeral fd can close while the process lives.
            if entry.exists():
                require(False, "Could not complete inspection of a live process.")
    return blockers


def candidate_pattern(candidates):
    return re.compile(b"(?:" + b"|".join(re.escape(os.fsencode(path)) for path in candidates) + rb")(?![a-zA-Z0-9_-])")


def external_refs(roots, configs, releases, candidates):
    pattern = candidate_pattern(candidates)
    blockers = set()
    for root in roots:
        device = plain(root).st_dev
        for base, dirs, files in os.walk(root, followlinks=False, onerror=raise_walk_error):
            for name in sorted(dirs + files):
                path = Path(base) / name
                if path == releases:
                    dirs.remove(name)
                    continue
                info = path.lstat()
                if stat.S_ISLNK(info.st_mode):
                    target = os.readlink(path)
                    direct = Path(os.path.normpath(path.parent / target))
                    resolved = direct.resolve()
                    if pattern.search(os.fsencode(direct)) or pattern.search(os.fsencode(resolved)):
                        blockers.add("external symlink")
                elif stat.S_ISDIR(info.st_mode):
                    require(info.st_dev == device, "An external reference root crosses a storage device.")
                elif any(path.is_relative_to(config) for config in configs) and (
                        path.suffix in {".service", ".socket", ".timer", ".conf", ".mount"}):
                    if pattern.search(read_file(path, 1024 * 1024)):
                        blockers.add("static service configuration")
    # Inspect pointers in other releases with directory entries alone. Do not
    # open their source, package metadata or regular dependency payloads.
    def release_links(folder):
        with os.scandir(folder) as entries:
            for entry in entries:
                if entry.is_symlink():
                    path = Path(entry.path)
                    direct = Path(os.path.normpath(path.parent / os.readlink(path)))
                    # Standard npm bin links stay inside the same release.
                    sibling = releases / path.relative_to(releases).parts[0]
                    if direct.is_relative_to(sibling):
                        continue
                    if pattern.search(os.fsencode(direct)) or pattern.search(os.fsencode(direct.resolve())):
                        blockers.add("symlink in another release")
                elif entry.is_dir(follow_symlinks=False):
                    release_links(entry.path)
    for release in sorted(releases.iterdir()):
        if release not in candidates:
            release_links(release)
    return blockers


def mounts_clear(proc, paths):
    for line in (proc / "self/mountinfo").read_text().splitlines():
        path = Path(re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), line.split()[4]))
        require(not any(path.is_relative_to(root) for root in paths), "Mount point within or at a cleanup candidate.")


def check_references(deploy, releases, active, batch, roots, configs, proc=Path("/proc"), service_reader=service_properties):
    candidates = [releases / name for name in batch]
    mounts_clear(proc, candidates + [releases])
    records = service_reader()
    account = records[ACCOUNT]
    pid = int(account["MainPID"])
    require(pid > 1 and account["WorkingDirectory"] in (str(deploy / "current"), str(releases / active))
            and account.get("RootDirectory") in (None, "", "/") and not account.get("RootImage"),
            "Unexpected Account service state.")
    if not candidates:
        require(os.readlink(proc / str(pid) / "cwd") == str(releases / active),
                "Account process cwd is not the active release.")
        return
    pattern = candidate_pattern(candidates)
    blockers = {"service " + name for name, fields in records.items()
                if any(pattern.search(os.fsencode(val)) for val in fields.values())}
    blockers |= proc_refs(proc, candidates, pid, releases / active)
    blockers |= external_refs(roots, configs, releases, candidates)
    require(not blockers, "Old release has active references: " + ", ".join(sorted(blockers)))


def remove_known(fd, relative, rows):
    markers = {"source-revision", ".release-checksum"}
    for item in sorted(os.listdir(fd), key=lambda name: (not relative and name in markers, name)):
        name = f"{relative}/{item}" if relative else item
        expected = rows.get(name)
        info = os.stat(item, dir_fd=fd, follow_symlinks=False)
        require(expected and identity(info) == expected[:len(identity(info))], "Release entry changed before removal.")
        if stat.S_ISDIR(info.st_mode):
            child = os.open(item, DIRECTORY, dir_fd=fd)
            try:
                require(identity(os.fstat(child)) == expected, "Release directory changed before removal.")
                remove_known(child, name, rows)
            finally:
                os.close(child)
            os.rmdir(item, dir_fd=fd)
        else:
            if stat.S_ISLNK(info.st_mode):
                require(os.readlink(item, dir_fd=fd) == expected[-1], "Release link changed before removal.")
            os.unlink(item, dir_fd=fd)


def locked(deploy, exclusive):
    path = deploy / ".deploy-lock"
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(descriptor)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_mode & 0o022,
                "Unexpected deploy lock file.")
        fcntl.flock(descriptor, (fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH) | fcntl.LOCK_NB)
        require(identity(os.lstat(path)) == identity(info), "The deployment lock was replaced.")
        return descriptor
    except BaseException:
        os.close(descriptor)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deploy", default="/opt/fellowera", type=Path)
    parser.add_argument("--active")
    parser.add_argument("--batch-size", default=1, type=int)
    parser.add_argument("--revision", action="append", default=[])
    parser.add_argument("--reference-root", action="append", default=[], type=Path)
    parser.add_argument("--config-root", action="append", default=[], type=Path)
    parser.add_argument("--plan-file", type=Path)
    parser.add_argument("--apply", metavar="SHA256")
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    require(1 <= args.batch_size <= 3 and len(args.revision) <= args.batch_size, "Use batches of one to three releases.")
    require(not args.active or SHA.fullmatch(args.active), "Invalid active revision.")
    apply = args.apply is not None
    require(os.geteuid() == 0, "Run on the host as root to inspect every process.")
    require(not args.resume or apply, "Resume requires apply.")
    require((args.plan_file is not None) == apply, "Supply the approved plan file for apply.")
    require(not apply or (DIGEST.fullmatch(args.apply) and args.active and not args.revision),
            "Apply requires an exact active revision and a complete plan digest.")
    deploy = args.deploy.absolute()
    require(deploy.resolve(strict=True) == deploy, "The deployment root must be an ordinary absolute path.")
    plain(deploy)
    if apply:
        require(args.plan_file.is_file(), "Keep the original approved plan before resuming a partially removed batch.")
        require(not args.plan_file.resolve().is_relative_to(deploy),
                "Keep the approved plan outside the deployment directory.")
    fd = locked(deploy, apply)
    try:
        execute(args, deploy, apply, fd)
    finally:
        os.close(fd)


def execute(args, deploy, apply, lock_fd):
    releases, active, archive_hash, pointer, device = layout(deploy, args.active)
    roots = sorted({deploy, *(path.absolute() for path in args.reference_root),
                    *(path.absolute() for path in args.config_root)})
    configs = sorted({path.absolute() for path in args.config_root})
    require(configs, "Supply at least one static service configuration root.")
    require(all(root.resolve(strict=True) == root and not root.is_relative_to(releases) for root in roots),
            "Unexpected external reference root.")
    scope = dict(deploy=str(deploy), active=active, activeArchive=archive_hash, pointer=pointer,
                 pointerIdentity=identity((deploy / "current").lstat()), lockIdentity=identity(os.fstat(lock_fd)),
                 releaseDirectory=identity(releases.lstat()), roots=list(map(str, roots)), configs=list(map(str, configs)))
    if apply:
        raw = read_file(args.plan_file, 64 * 1024 * 1024)
        plan = json.loads(raw)
        require(digest(packed(plan)) == args.apply and plan.get("version") == 1 and plan.get("scope") == scope,
                "The plan digest or deployment scope has changed.")
        batch = list(plan["releases"])
        require(0 < len(batch) <= 3, "Invalid deletion batch.")
    else:
        batch = sorted(set(args.revision or [item.name for item in sorted(releases.iterdir())
                                             if item.name != active][:args.batch_size]))
    require(all(SHA.fullmatch(name) and name != active for name in batch), "Invalid inactive revision.")
    if not apply:
        check_references(deploy, releases, active, batch, roots, configs)
        plan = dict(version=1, scope=scope, releases={})
        for name in batch:
            path = releases / name
            plan["releases"][name] = dict(archive=release_marker(path, name),
                                          root=identity(plain(path, device)), entries=tree(path, device))
        print("Plan SHA-256 " + digest(packed(plan)), file=sys.stderr)
        print(packed(plan).decode())
        return
    # Resume accepts only missing entries. Validate the complete batch before the first unlink.
    parent = os.open(releases, DIRECTORY)
    try:
        for name in batch:
            path = releases / name
            record = plan["releases"][name]
            if args.resume and not path.exists():
                continue
            require(identity(plain(path, device)) == record["root"], "Release directory identity changed.")
            child = os.open(name, DIRECTORY, dir_fd=parent)
            try:
                if not args.resume:
                    require(release_marker(path, name) == record["archive"] and tree(path, device) == record["entries"],
                            "Release files changed after planning.")
                else:
                    names = set(os.listdir(child))
                    if names - {"source-revision", ".release-checksum"}:
                        require(release_marker(path, name) == record["archive"], "Release markers changed during cleanup.")
                    verify_remaining(child, "", record["entries"])
            finally:
                os.close(child)
        require(layout(deploy, active)[2:4] == (archive_hash, pointer), "Active release changed before removal.")
        check_references(deploy, releases, active, batch, roots, configs)
        for name in batch:
            try:
                child = os.open(name, DIRECTORY, dir_fd=parent)
            except FileNotFoundError:
                if args.resume:
                    continue
                raise
            try:
                require(identity(os.fstat(child)) == plan["releases"][name]["root"], "Release directory was replaced.")
                mounts_clear(Path("/proc"), [releases / name])
                remove_known(child, "", plan["releases"][name]["entries"])
            finally:
                os.close(child)
            os.rmdir(name, dir_fd=parent)
            print(json.dumps({"removed": name}), flush=True)
    finally:
        os.close(parent)


def verify_remaining(fd, prefix, rows):
    for item in os.listdir(fd):
        path = f"{prefix}/{item}" if prefix else item
        info = os.stat(item, dir_fd=fd, follow_symlinks=False)
        expected = rows.get(path)
        current = identity(info)
        if stat.S_ISLNK(info.st_mode):
            current += [os.readlink(item, dir_fd=fd)]
        require(expected == current, "Unexpected remaining content in a resumed release.")
        if stat.S_ISDIR(info.st_mode):
            child = os.open(item, DIRECTORY, dir_fd=fd)
            try:
                verify_remaining(child, path, rows)
            finally:
                os.close(child)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.SubprocessError) as error:
        # Suppress command arguments and file contents from failures.
        print("Retention refused: " + (str(error) if isinstance(error, ValueError) else type(error).__name__),
              file=sys.stderr)
        sys.exit(1)
