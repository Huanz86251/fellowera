"""Query capability ownership and run fixed checks with scoped, expiring local evidence.

This portable tool uses only Python's standard library. Registries are canonical;
generated navigation and local receipts never promote a feature's declared state.
"""
from __future__ import annotations

import argparse
import ast
import fnmatch
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import time
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

REGISTRY = "harness/capabilities.json"
CHECKS = "harness/checks.json"
GENERATED = "docs/PROJECT_MAP.generated.md"
SKIP_PARTS = {".git", ".local", ".venv", "node_modules", "build", "dist", ".gradle", ".hvigor", "oh_modules", "__pycache__"}
SOURCE_SUFFIXES = {".py", ".kt", ".kts", ".java", ".ets", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".cpp", ".h", ".c"}
STATES = {"planned", "partial", "implemented", "needs_review"}
ID = re.compile(r"^[a-z][a-z0-9_.-]*$")
ENV_NAME = re.compile(r"^[A-Z][A-Z0-9_]*$")


def json_text(value):
    """Serialize reproducibly while preserving readable Chinese text."""
    return json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def safe_path(root, reference, *, glob=False):
    """Accept normalized project-relative paths without traversal, drives or links escaping root."""
    if not isinstance(reference, str) or not reference or "\\" in reference or ":" in reference or "\x00" in reference:
        raise ValueError(f"Invalid relative path: {reference!r}")
    pieces = reference.split("/")
    if reference.startswith("/") or any(part in {"", ".", ".."} for part in pieces):
        raise ValueError(f"Path must be canonical and relative: {reference!r}")
    if not glob and any(char in reference for char in "*?["):
        raise ValueError(f"Concrete path required: {reference}")
    path = (root / reference).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError(f"Path escapes project: {reference}")
    return path


def read_json(root, name):
    """Read a UTF-8 registry or local receipt through the project boundary."""
    return json.loads(safe_path(root, name).read_text(encoding="utf-8-sig"))


def write_json(root, name, value):
    """Atomically replace a local JSON pointer without losing complete run records."""
    target = safe_path(root, name)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + "." + uuid.uuid4().hex + ".tmp")
    temporary.write_text(json_text(value), encoding="utf-8")
    temporary.replace(target)


def digest(data):
    """Hash raw bytes; line endings are intentionally part of the actual build input."""
    return hashlib.sha256(data).hexdigest()


def framed_hash(parts):
    """Hash named inputs with unambiguous length framing."""
    result = hashlib.sha256()
    for name, data in sorted(parts.items()):
        result.update(name.encode() + b"\0" + str(len(data)).encode() + b"\0" + data)
    return result.hexdigest()


def matches(name, pattern):
    """Match repository globs, including zero directories in a double-star segment."""
    if fnmatch.fnmatchcase(name, pattern):
        return True
    if "**/" in pattern:
        return matches(name, pattern.replace("**/", "", 1))
    return False


def ignored(name):
    """Keep generated builds, caches and local evidence outside source input closures."""
    return bool(SKIP_PARTS.intersection(PurePosixPath(name).parts))


def expand(root, patterns, *, allow_generated=False, require_match=True):
    """Expand bounded repository input globs and reject escaping matches or empty declarations."""
    names = set()
    for pattern in patterns:
        safe_path(root, pattern, glob=True)
        if not allow_generated and ignored(pattern):
            raise ValueError(f"Generated/cache path cannot be an input: {pattern}")
        found = []
        for path in root.glob(pattern):
            name = path.relative_to(root).as_posix()
            safe_path(root, name)
            if path.is_file() and (allow_generated or not ignored(name)):
                found.append(name)
        if require_match and not found:
            raise ValueError(f"Input has no files: {pattern}")
        names.update(found)
    return sorted(names)


def registries(root):
    """Load canonical capability and fixed-check registries."""
    return read_json(root, REGISTRY), read_json(root, CHECKS)


def by_id(rows):
    """Index unique rows after validation; this helper does not silently certify duplicates."""
    return {row["id"]: row for row in rows}


def source_names(root, registry):
    """List hand-maintained source files under explicitly registered source roots."""
    result = set()
    for name in registry.get("source_roots", []):
        directory = safe_path(root, name)
        if not directory.exists():
            continue
        for path in directory.rglob("*"):
            relative = path.relative_to(root).as_posix()
            if path.is_file() and path.suffix in SOURCE_SUFFIXES and not ignored(relative):
                safe_path(root, relative)
                result.add(relative)
    return sorted(result)


def closure(identifier, capabilities):
    """Resolve the declared transitive dependency closure, refusing cycles or unknown IDs."""
    complete, visiting = set(), set()

    def visit(current):
        if current in visiting:
            raise ValueError(f"Capability dependency cycle at {current}")
        if current not in capabilities:
            raise ValueError(f"Unknown capability dependency: {current}")
        if current in complete:
            return
        visiting.add(current)
        for dependency in capabilities[current].get("depends_on", []):
            visit(dependency)
        visiting.remove(current)
        complete.add(current)

    visit(identifier)
    return complete


def module_owners(name, modules):
    """Find declared module owners rather than guessing ownership from file names."""
    return [module["id"] for module in modules if any(matches(name, pattern) for pattern in module.get("paths", []))]


def static_import_edges(root, names):
    """Resolve local Python, relative TS/ArkTS and Kotlin-package imports; dynamic imports remain outside scope."""
    available = set(names)
    texts = {name: safe_path(root, name).read_text(encoding="utf-8-sig") for name in names}
    packages = {}
    for name, text in texts.items():
        if name.endswith((".kt", ".java")):
            package = re.search(r"(?m)^\s*package\s+([\w.]+)", text)
            if package:
                declared = set(re.findall(r"\b(?:class|interface|object|typealias)\s+(\w+)", text))
                # Kotlin extension receivers are referenced types, not declarations in this file.
                # Keep this conservative static scan separate from compiler dependency evidence.
                members = re.findall(r"\b(?:fun|val|var)\s+(?:<[^>\n]*>\s*)?([\w?]+(?:<[^>\n]*>)?(?:\.[\w?]+)*)", text)
                declared.update(member.rsplit('.', 1)[-1] for member in members if '<' not in member.rsplit('.', 1)[-1])
                packages.setdefault(package[1], []).append((name, declared))
    edges = set()
    for name, text in texts.items():
        parent = PurePosixPath(name).parent
        if name.endswith(".py"):
            try:
                tree = ast.parse(text)
            except SyntaxError:
                continue
            for node in ast.walk(tree):
                refs = []
                if isinstance(node, ast.Import):
                    refs = [alias.name for alias in node.names]
                elif isinstance(node, ast.ImportFrom):
                    refs = [node.module or ""]
                    refs += [(node.module + "." if node.module else "") + alias.name for alias in node.names if alias.name != "*"]
                for ref in refs:
                    path = ref.replace(".", "/")
                    bases = [PurePosixPath(path), parent / path]
                    if isinstance(node, ast.ImportFrom) and node.level:
                        base = parent
                        for _ in range(node.level - 1):
                            base = base.parent
                        bases = [base / path]
                    for base in bases:
                        for candidate in [str(base) + ".py", str(base / "__init__.py")]:
                            if candidate in available:
                                edges.add((name, candidate))
        elif name.endswith((".ets", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")):
            for ref in re.findall(r"(?:\bfrom\s+|\bimport\s*\(?\s*)['\"]([^'\"]+)['\"]", text):
                ref = ref.split("?", 1)[0]
                if ref.startswith("."):
                    resolved = (root / str(parent) / ref).resolve()
                    if not resolved.is_relative_to(root.resolve()):
                        raise ValueError(f"Import escapes project: {name} -> {ref}")
                    relative = resolved.relative_to(root.resolve()).as_posix()
                    for suffix in ["", ".ets", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", "/index.ets", "/index.ts", "/index.js"]:
                        if relative + suffix in available:
                            edges.add((name, relative + suffix))
        elif name.endswith((".kt", ".java")):
            for imported in re.findall(r"(?m)^\s*import\s+([\w.*]+)", text):
                for package, targets in packages.items():
                    if imported.startswith(package + "."):
                        symbol = imported[len(package) + 1:].split(".", 1)[0]
                        edges.update((name, target) for target, declared in targets if target != name and (symbol == "*" or symbol in declared))
    return sorted(edges)


def missing_test_commands(root, definitions):
    """Require each executable test file to be selected by a harness command."""
    tests = root / "tests"
    pending = {path.relative_to(root).as_posix() for pattern in
               ("*.test.mjs", "*.node.mjs", "*.spec.js", "test_*.py")
               for path in tests.rglob(pattern) if path.is_file()}
    for check in definitions.values():
        command = check.get("command")
        if not isinstance(command, list) or not all(isinstance(arg, str) for arg in command):
            continue
        for arg in command:
            if arg.startswith("tests/"):
                pending.discard(arg)
        # unittest discovers Python files only and recurses into packages.
        if "unittest" in command and "discover" in command and "-s" in command:
            index = command.index("-s") + 1
            if index < len(command):
                directory = Path(command[index])
                for name in tuple(pending):
                    if not name.endswith(".py") or not Path(name).is_relative_to(directory):
                        continue
                    parent = Path(name).parent
                    while parent != directory and (root / parent / "__init__.py").is_file():
                        parent = parent.parent
                    if parent == directory:
                        pending.discard(name)
    return [f"No check command selects test: {name}" for name in sorted(pending)]


def validate(root, registry, checks):
    """Check IDs, source ownership, declared dependencies and fixed-check registration consistency."""
    errors = []
    if registry.get("schema_version") != 1 or checks.get("schema_version") != 1:
        errors.append("Both registries must use supported schema_version 1")
    for label, rows in [("modules", registry.get("modules", [])), ("capabilities", registry.get("capabilities", [])), ("checks", checks.get("checks", []))]:
        ids = [row.get("id") for row in rows]
        if len(set(ids)) != len(ids):
            errors.append(f"Duplicate {label} ID")
        for identifier in ids:
            if not isinstance(identifier, str) or not ID.fullmatch(identifier):
                errors.append(f"Invalid {label} ID: {identifier!r}")
    if errors:
        return errors
    modules, capabilities, definitions = by_id(registry.get("modules", [])), by_id(registry.get("capabilities", [])), by_id(checks.get("checks", []))
    for module in modules.values():
        for pattern in module.get("paths", []):
            safe_path(root, pattern, glob=True)
        for dependency in module.get("allowed_dependencies", []):
            if dependency not in modules:
                errors.append(f"{module['id']}: unknown allowed module dependency {dependency}")
    for capability in capabilities.values():
        identifier = capability["id"]
        if capability.get("module") not in modules:
            errors.append(f"{identifier}: unknown owner module {capability.get('module')}")
        if capability.get("state") not in STATES:
            errors.append(f"{identifier}: invalid declared state; verified is derived from scoped evidence")
        for platform, status in capability.get("platforms", {}).items():
            if isinstance(status, str):
                status = {"state": status}
            if status.get("state") not in STATES:
                errors.append(f"{identifier}/{platform}: invalid state")
        try:
            closure(identifier, capabilities)
            for name in capability.get("files", []) + capability.get("tests", []):
                if not safe_path(root, name).is_file():
                    errors.append(f"{identifier}: missing registered file {name}")
            for entry in capability.get("entrypoints", []):
                if not safe_path(root, entry.split("::", 1)[0]).is_file():
                    errors.append(f"{identifier}: missing entrypoint {entry}")
        except ValueError as error:
            errors.append(str(error))
        for check_id in capability.get("checks", []):
            if check_id not in definitions or identifier not in definitions[check_id].get("capabilities", []):
                errors.append(f"{identifier}: check registration is not reciprocal: {check_id}")
        for dependency in capability.get("depends_on", []):
            target = capabilities.get(dependency)
            if target and target.get("module") != capability.get("module"):
                owner = modules.get(capability.get("module"), {})
                if target.get("module") not in owner.get("allowed_dependencies", []):
                    errors.append(f"{identifier}: disallowed module dependency -> {dependency}")
    names = source_names(root, registry)
    for name in names:
        owners = module_owners(name, modules.values())
        if len(owners) != 1:
            errors.append(f"{name}: expected one module owner, found {owners}")
        registrations = [cap for cap in capabilities.values() if name in cap.get("files", [])]
        if not registrations:
            errors.append(f"{name}: no capability registers this source file")
        for cap in registrations:
            if cap.get("module") not in owners:
                errors.append(f"{name}: capability {cap['id']} has a different owner module")
    for source, target in static_import_edges(root, names):
        owners, targets = module_owners(source, modules.values()), module_owners(target, modules.values())
        if len(owners) == len(targets) == 1 and owners[0] != targets[0] and targets[0] not in modules[owners[0]].get("allowed_dependencies", []):
            errors.append(f"Disallowed static import: {source} -> {target}")
        source_capabilities = [cap for cap in capabilities.values() if source in cap.get("files", [])]
        target_capabilities = {cap["id"] for cap in capabilities.values() if target in cap.get("files", [])}
        for capability in source_capabilities:
            try:
                registered = closure(capability["id"], capabilities)
            except ValueError:
                continue
            if target_capabilities and not registered.intersection(target_capabilities):
                errors.append(f"{capability['id']}: static import dependency not registered: {source} -> {target}; add the actual owner to depends_on")
    for check in definitions.values():
        identifier = check["id"]
        if not check.get("scope") or not check.get("environment") or check.get("kind") not in {"unit", "build", "runtime", "structure"}:
            errors.append(f"{identifier}: explicit scope, environment and supported kind required")
        command = check.get("command")
        if not isinstance(command, list) or not command or not all(isinstance(arg, str) and arg for arg in command):
            errors.append(f"{identifier}: command must be a nonempty argument array")
        environment_inputs = check.get("environment_inputs", [])
        if not isinstance(environment_inputs, list) or not all(
            isinstance(name, str) and ENV_NAME.fullmatch(name) for name in environment_inputs
        ) or len(set(environment_inputs)) != len(environment_inputs):
            errors.append(f"{identifier}: environment_inputs must contain unique environment variable names")
        parser = check.get("result_parser")
        if parser not in {"unittest", "junit", "artifact"}:
            errors.append(f"{identifier}: unsupported result parser")
        if parser == "artifact" and (check.get("kind") != "build" or not check.get("artifacts")):
            errors.append(f"{identifier}: artifact evidence is only a build check and requires artifacts")
        if parser in {"junit", "unittest"} and (type(check.get("minimum_tests", 1)) is not int or check.get("minimum_tests", 1) < 1):
            errors.append(f"{identifier}: positive minimum_tests required")
        if parser == "junit" and not check.get("result_path"):
            errors.append(f"{identifier}: JUnit result_path required")
        for pattern in check.get("artifacts", []) + ([check["result_path"]] if check.get("result_path") else []):
            safe_path(root, pattern, glob=True)
        try:
            if not check.get("inputs"):
                errors.append(f"{identifier}: explicit check inputs required")
            else:
                expand(root, check["inputs"])
        except ValueError as error:
            errors.append(f"{identifier}: {error}")
        if not check.get("capabilities"):
            errors.append(f"{identifier}: no covered capabilities")
        for capability_id in check.get("capabilities", []):
            if capability_id not in capabilities or identifier not in capabilities[capability_id].get("checks", []):
                errors.append(f"{identifier}: capability registration is not reciprocal: {capability_id}")
    errors.extend(missing_test_commands(root, definitions))
    return sorted(set(errors))


def check_fingerprint(root, registry, checks, identifier):
    """Bind source, check definition, runner and declared execution settings."""
    definition = by_id(checks["checks"])[identifier]
    capabilities = by_id(registry["capabilities"])
    covered = set()
    for capability_id in definition["capabilities"]:
        covered.update(closure(capability_id, capabilities))
    names = set(expand(root, definition["inputs"]))
    covered_modules = {capabilities[capability_id]["module"] for capability_id in covered}
    relevant_modules = [module for module in registry.get("modules", []) if module["id"] in covered_modules]
    parts = {"@runner": Path(__file__).read_bytes(), "@check": json_text(definition).encode(), "@modules": json_text(relevant_modules).encode()}
    parts["@platform"] = sys.platform.encode()
    settings = {name: os.environ.get(name) for name in definition.get("environment_inputs", [])}
    parts["@settings"] = json_text(settings).encode()
    for capability_id in sorted(covered):
        capability = capabilities[capability_id]
        parts["@capability/" + capability_id] = json_text(capability).encode()
        names.update(capability.get("files", []))
        names.update(capability.get("tests", []))
    parts["@source-inventory"] = json_text([name for name in source_names(root, registry) if module_owners(name, relevant_modules)]).encode()
    for name in sorted(names):
        if ignored(name):
            raise ValueError(f"Generated/cache path cannot be an input: {name}")
        parts[name] = safe_path(root, name).read_bytes()
    return framed_hash(parts), {name: digest(parts[name]) for name in sorted(names)}


def parse_unittest(output):
    """Require a nonempty unittest summary and reject skips or expected/unexpected failures."""
    totals = re.findall(r"(?m)^Ran (\d+) tests? in ", output)
    tests = int(totals[-1]) if totals else 0
    skipped = sum(map(int, re.findall(r"skipped=(\d+)", output)))
    failure = bool(re.search(r"(?m)^FAILED\b|expected failures=|unexpected successes=", output))
    return {"tests": tests, "skipped": skipped, "failures": int(failure), "errors": 0, "passed": tests > 0 and skipped == 0 and not failure and bool(re.search(r"(?m)^OK\s*$", output))}


def parse_junit(paths):
    """Count actual testcases, ignoring flattering suite totals and rejecting hidden failure/skip nodes."""
    tests = skipped = failures = errors = 0
    for path in paths:
        content = path.read_bytes()
        if len(content) > 32 * 1024 * 1024 or b"<!DOCTYPE" in content.upper() or b"<!ENTITY" in content.upper():
            raise ValueError("JUnit document exceeds budget or contains unsupported entity declarations")
        root = ET.fromstring(content)
        if root.tag not in {"testsuite", "testsuites"}:
            raise ValueError("JUnit root must be testsuite or testsuites")
        cases = list(root.iter("testcase"))
        if any(not case.get("name") for case in cases):
            raise ValueError("JUnit testcase requires a nonempty name")
        tests += len(cases)
        skipped += sum(1 for _ in root.iter("skipped")) + sum(1 for case in cases if case.get("status") in {"disabled", "notrun"})
        failures += sum(1 for _ in root.iter("failure"))
        errors += sum(1 for _ in root.iter("error"))
        for suite in root.iter():
            if suite.tag in {"testsuite", "testsuites"}:
                for attribute in ["tests", "failures", "errors", "skipped", "disabled"]:
                    if attribute in suite.attrib and (not suite.attrib[attribute].isdigit() or int(suite.attrib[attribute]) < 0):
                        raise ValueError(f"JUnit {attribute} must be a nonnegative integer")
            if suite.tag in {"testsuite", "testsuites"} and "tests" in suite.attrib:
                if int(suite.attrib["tests"]) != len(list(suite.iter("testcase"))):
                    raise ValueError("JUnit summary differs from actual testcase count")
            if suite.tag in {"testsuite", "testsuites"}:
                for attribute, element in [("failures", "failure"), ("errors", "error"), ("skipped", "skipped")]:
                    if attribute in suite.attrib and int(suite.attrib[attribute]) > len(list(suite.iter(element))):
                        raise ValueError(f"JUnit {attribute} summary has unrepresented results")
        if any(int(suite.get("disabled", "0")) > 0 for suite in root.iter() if suite.tag in {"testsuite", "testsuites"}):
            skipped += 1
    return {"tests": tests, "skipped": skipped, "failures": failures, "errors": errors, "passed": tests > 0 and not (skipped or failures or errors)}


def artifact_state(root, patterns):
    """Capture metadata and hashes of bounded output artifacts without treating them as source inputs."""
    result = {}
    for name in expand(root, patterns, allow_generated=True, require_match=False):
        path = safe_path(root, name)
        stat = path.stat()
        result[name] = {"sha256": digest(path.read_bytes()), "size": stat.st_size, "mtime_ns": stat.st_mtime_ns}
    return result


def evidence(root, registry, checks, identifier):
    """Derive freshness by checking current inputs and every stored evidence artifact."""
    try:
        receipt = read_json(root, f".local/harness/latest/{identifier}.json")
    except FileNotFoundError:
        return {"status": "not_run"}
    if receipt.get("runner") != "project_map.run_check" or receipt.get("check_id") != identifier:
        return {"status": "invalid", "reason": "Receipt identity mismatch"}
    definition = by_id(checks["checks"])[identifier]
    current, _ = check_fingerprint(root, registry, checks, identifier)
    if current != receipt.get("fingerprint"):
        return {"status": "stale", "run_id": receipt.get("run_id"), "scope": receipt.get("scope")}
    for name, sha in receipt.get("evidence_files", {}).items():
        path = safe_path(root, name)
        if not path.is_file() or digest(path.read_bytes()) != sha:
            return {"status": "invalid", "reason": f"Evidence missing or changed: {name}"}
    counts = receipt.get("counts", {})
    valid = receipt.get("passed") is True and receipt.get("inputs_unchanged") is True and receipt.get("exit_code") == 0 and bool(receipt.get("evidence_files"))
    if definition["result_parser"] != "artifact":
        valid = valid and type(counts.get("tests")) is int and counts["tests"] >= definition.get("minimum_tests", 1) and counts.get("skipped") == 0 and counts.get("failures") == 0 and counts.get("errors") == 0
    else:
        valid = valid and bool(receipt.get("outputs")) and receipt.get("outputs_fresh") is True
    return {"status": "passed" if valid else "failed", "run_id": receipt.get("run_id"), "scope": definition["scope"], "kind": definition["kind"], "counts": counts, "authority": "editable_local_evidence_not_independent_ci_or_device_certification"}


def run_check(root, identifier):
    """Execute one registered argv command, preserve failures and reject stale/empty/changing-input success."""
    registry, checks = registries(root)
    errors = validate(root, registry, checks)
    if errors:
        raise ValueError("Registry invalid:\n" + "\n".join(errors))
    definition = by_id(checks["checks"]).get(identifier)
    if definition is None:
        raise ValueError(f"Unknown check: {identifier}")
    capabilities = by_id(registry["capabilities"])
    if any(capabilities[name]["state"] == "planned" for name in definition["capabilities"]):
        raise ValueError("A planned capability cannot be verified; first register actual partial/implemented work")
    # Fixed build/report paths can overlap between checks; serialize registered runs.
    lock_path = safe_path(root, ".local/harness/locks/runner.lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        lock_fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        raise ValueError(f"Check already running or stale lock needs investigation: {lock_path}") from None
    release_lock = False
    try:
        with os.fdopen(lock_fd, "w", encoding="utf-8") as lock_file:
            lock_file.write(json_text({"pid": os.getpid(), "check_id": identifier}))
        receipt = execute_check(root, registry, checks, definition)
        release_lock = not receipt.get("requires_process_review", False)
        if not release_lock:
            lock_path.write_text(json_text({"pid": os.getpid(), "check_id": identifier, "run_id": receipt["run_id"], "status": "blocked_until_descendant_processes_are_checked", "reason": "The command timed out; descendant processes may still be writing shared outputs."}), encoding="utf-8")
        return receipt
    finally:
        if release_lock:
            lock_path.unlink(missing_ok=True)


def execute_check(root, registry, checks, definition):
    """Run under an owned lock and bind all output files to an immutable run directory."""
    identifier, run_id = definition["id"], str(uuid.uuid4())
    run_name = f".local/harness/runs/{run_id}"
    run_dir = safe_path(root, run_name)
    run_dir.mkdir(parents=True)
    fingerprint, inputs = check_fingerprint(root, registry, checks, identifier)
    patterns = definition.get("artifacts", []) if definition["result_parser"] == "artifact" else ([definition["result_path"]] if definition.get("result_path") else [])
    before_outputs = artifact_state(root, patterns)
    command = [sys.executable if arg == "python" and index == 0 else arg for index, arg in enumerate(definition["command"])]
    started_ns = time.time_ns()
    receipt = {"runner": "project_map.run_check", "check_id": identifier, "run_id": run_id, "scope": definition["scope"], "environment": definition["environment"], "kind": definition["kind"], "command": definition["command"], "fingerprint": fingerprint, "inputs": inputs, "started_at": datetime.now(timezone.utc).isoformat(), "passed": False, "inputs_unchanged": False}
    receipt["platform"] = sys.platform
    output, counts, return_code = "", {}, -1
    try:
        result = subprocess.run(command, cwd=root, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=definition.get("timeout_seconds", 900), shell=False)
        output, return_code = result.stdout + "\n" + result.stderr, result.returncode
        after_outputs = artifact_state(root, patterns)
        fresh = bool(after_outputs) and all(data["mtime_ns"] >= started_ns and data != before_outputs.get(name) and data["size"] > 0 for name, data in after_outputs.items())
        for pattern in patterns:
            fresh = fresh and any(matches(name, pattern) for name in after_outputs)
        receipt["outputs_fresh"] = fresh
        receipt["outputs"] = after_outputs
        if definition["result_parser"] == "unittest":
            counts = parse_unittest(output)
        elif definition["result_parser"] == "junit":
            counts = parse_junit([safe_path(root, name) for name in after_outputs])
            counts["passed"] = counts["passed"] and fresh
        else:
            counts = {"tests": None, "skipped": None, "failures": None, "errors": None, "passed": fresh}
        current_registry, current_checks = registries(root)
        current, _ = check_fingerprint(root, current_registry, current_checks, identifier)
        receipt["inputs_unchanged"] = current == fingerprint
        receipt["passed"] = return_code == 0 and counts.get("passed") is True and receipt["inputs_unchanged"] and (definition["result_parser"] == "artifact" or counts.get("tests", 0) >= definition.get("minimum_tests", 1))
    except (OSError, ValueError, ET.ParseError, subprocess.TimeoutExpired, KeyError) as error:
        output += f"\nRunner failure: {type(error).__name__}: {error}\n"
        receipt["error"] = str(error)
        if isinstance(error, subprocess.TimeoutExpired):
            receipt["requires_process_review"] = True
    log_name = run_name + "/output.log"
    safe_path(root, log_name).write_text(output, encoding="utf-8")
    receipt.update(exit_code=return_code, counts=counts, finished_at=datetime.now(timezone.utc).isoformat())
    evidence_files = {log_name: digest(safe_path(root, log_name).read_bytes())}
    for index, (name, data) in enumerate(receipt.get("outputs", {}).items()):
        if definition["result_parser"] == "junit":
            preserved = f"{run_name}/report-{index}.xml"
            safe_path(root, preserved).write_bytes(safe_path(root, name).read_bytes())
            evidence_files[preserved] = data["sha256"]
        else:
            evidence_files[name] = data["sha256"]
    receipt["evidence_files"] = evidence_files
    write_json(root, run_name + "/receipt.json", receipt)
    write_json(root, f".local/harness/latest/{identifier}.json", receipt)
    return receipt


def capability_view(root, registry, checks, capability):
    """Show implementation separately from each fixed check's bounded current evidence."""
    result = dict(capability)
    result["verification"] = {identifier: evidence(root, registry, checks, identifier) for identifier in capability.get("checks", [])}
    result["verification_note"] = "Passed checks prove only their stated scope; they do not promote declared state or certify device UX."
    return result


def impact(registry, query):
    """Find direct owners and transitive consumers using declared capability dependencies."""
    capabilities = by_id(registry["capabilities"])
    initial = {query} if query in capabilities else {identifier for identifier, cap in capabilities.items() if query in cap.get("files", []) or any(entry.split("::", 1)[0] == query for entry in cap.get("entrypoints", []))}
    affected = set(initial)
    changed = True
    while changed:
        before = set(affected)
        affected.update(identifier for identifier, cap in capabilities.items() if affected.intersection(cap.get("depends_on", [])))
        changed = before != affected
    return {"query": query, "direct": sorted(initial), "affected": sorted(affected), "checks": sorted({check for identifier in affected for check in capabilities[identifier].get("checks", [])}), "limits": "Declared dependencies; unresolved dynamic consumers require source review."}


def conflicts(root, registry, plan):
    """Report overlapping files, capability writes and shared dependent impacts for parallel tasks."""
    tasks = plan.get("tasks", [])
    result = []
    for task in tasks:
        for name in task.get("files", []):
            safe_path(root, name)
        for identifier in task.get("capabilities", []):
            if identifier not in by_id(registry["capabilities"]):
                raise ValueError(f"Unknown planned capability: {identifier}")
    for index, first in enumerate(tasks):
        for second in tasks[index + 1:]:
            files = sorted(set(first.get("files", [])) & set(second.get("files", [])))
            capabilities = sorted(set(first.get("capabilities", [])) & set(second.get("capabilities", [])))
            first_impact = {item for ref in first.get("capabilities", []) + first.get("files", []) for item in impact(registry, ref)["affected"]}
            second_impact = {item for ref in second.get("capabilities", []) + second.get("files", []) for item in impact(registry, ref)["affected"]}
            shared = sorted(first_impact & second_impact)
            if files or capabilities or shared:
                result.append({"tasks": [first.get("id"), second.get("id")], "overlapping_files": files, "overlapping_capabilities": capabilities, "shared_impact": shared, "requires_coordination": True})
    return result


def navigation(registry):
    """Generate a compact ownership and gap tree solely from canonical capability declarations."""
    lines = ["# Component map", "", "Run `python tools/project_map.py sync` to regenerate this file. Use `show` to review the checks recorded for a component.", ""]
    for module in registry["modules"]:
        lines += [f"## {module['id']}", ""]
        for capability in registry["capabilities"]:
            if capability.get("module") != module["id"]:
                continue
            lines += [f"- **{capability['id']}** — {capability.get('title', '')} · `{capability.get('state')}`", f"  {capability.get('summary', '')}"]
            if capability.get("requirements"):
                lines.append("  Requirements · " + ", ".join(capability["requirements"]))
            if capability.get("entrypoints"):
                lines.append("  Entry points · " + ", ".join(f"`{entry}`" for entry in capability["entrypoints"]))
            if capability.get("depends_on"):
                lines.append("  Dependencies · " + ", ".join(capability["depends_on"]))
            if capability.get("gaps"):
                lines.append("  Open questions · " + " / ".join(capability["gaps"]))
        lines.append("")
    return "\n".join(lines)


def symbols(root, name):
    """List source declarations with line numbers; Python summaries use their actual docstrings."""
    text = safe_path(root, name).read_text(encoding="utf-8-sig")
    if name.endswith(".py"):
        tree = ast.parse(text)
        return [{"name": node.name, "line": node.lineno, "kind": type(node).__name__, "summary": (ast.get_docstring(node) or "Unspecified").splitlines()[0]} for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))]
    return [{"name": match[2], "line": text[:match.start()].count("\n") + 1, "kind": match[1]} for match in re.finditer(r"\b(fun|class|interface|struct|function|enum)\s+(\w+)", text)]


def main(argv=None):
    """Provide cheap discovery, structural checks, impact analysis and explicit check execution."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter, epilog="Examples:\n  python tools/project_map.py brief reading\n  python tools/project_map.py show reader.text\n  python tools/project_map.py impact core/src/.../ReadingState.kt\n  python tools/project_map.py run-check engineering.harness\n  python tools/project_map.py conflicts harness/change-plan.json\n\nOnly run-check executes registered commands. check/sync do not run builds or grant acceptance.")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("command", choices=["brief", "find", "show", "impact", "check", "run-check", "sync", "conflicts", "symbols"])
    parser.add_argument("query", nargs="?")
    args = parser.parse_args(argv)
    root = args.root.resolve()
    try:
        registry, checks = registries(root)
        if args.command == "check":
            errors = validate(root, registry, checks)
            generated = safe_path(root, GENERATED)
            if generated.exists() and generated.read_text(encoding="utf-8") != navigation(registry):
                errors.append(f"Generated navigation is stale: run sync ({GENERATED})")
            evidence_summary = {definition["id"]: evidence(root, registry, checks, definition["id"]) for definition in checks.get("checks", [])} if not errors else {}
            result = {"passed": not errors, "errors": errors, "capabilities": len(registry.get("capabilities", [])), "source_files": len(source_names(root, registry)), "checks": evidence_summary, "scope": "registry/source ownership/static dependency structure; no runtime certification"}
        elif args.command == "sync":
            errors = validate(root, registry, checks)
            if errors:
                raise ValueError("\n".join(errors))
            path = safe_path(root, GENERATED)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(navigation(registry), encoding="utf-8")
            result = {"generated": GENERATED, "verification_changed": False}
        elif args.command == "run-check":
            receipt = run_check(root, args.query)
            result = {key: receipt.get(key) for key in ["check_id", "run_id", "passed", "scope", "exit_code", "counts", "inputs_unchanged", "outputs_fresh", "requires_process_review", "error"]}
            result["receipt"] = f".local/harness/runs/{receipt['run_id']}/receipt.json"
        elif args.command in {"brief", "find"}:
            tokens = (args.query or "").casefold().split()
            rows = [cap for cap in registry["capabilities"] if not tokens or any(token in json_text({key: cap.get(key) for key in ["id", "title", "summary", "aliases", "requirements", "files"]}).casefold() for token in tokens)]
            result = {"query": args.query, "total": len(rows), "truncated": len(rows) > 15, "capabilities": [{key: cap.get(key) for key in ["id", "title", "state", "summary", "entrypoints", "depends_on", "checks", "gaps"]} for cap in rows[:15]], "next": "show <id> / impact <id>; inspect actual source before adding a synonymous module"}
        elif args.command == "show":
            capability = by_id(registry["capabilities"]).get(args.query)
            if not capability:
                raise ValueError(f"Unknown capability: {args.query}")
            result = capability_view(root, registry, checks, capability)
        elif args.command == "impact":
            result = impact(registry, args.query)
        elif args.command == "conflicts":
            result = {"conflicts": conflicts(root, registry, read_json(root, args.query))}
        else:
            result = symbols(root, args.query)
        print(json_text(result), end="")
        return 1 if isinstance(result, dict) and result.get("passed") is False else 0
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(json_text({"error": str(error)}), end="")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
