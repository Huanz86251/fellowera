"""Validate GitHub automation and npm manifests using offline schemas."""

from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PYTHON = [sys.executable, "-I", "-m"]
YAML = [*PYTHON, "yamllint", "--strict", "--config-file", HERE / "yamllint.yml"]
SCHEMA = [*PYTHON, "check_jsonschema", "--color", "never"]
WORKFLOW = [*SCHEMA, "--builtin-schema", "vendor.github-workflows"]
TIMEOUT = [*SCHEMA, "--builtin-schema", "custom.github-workflows-require-timeout"]
PACKAGE = [*SCHEMA, "--schemafile", HERE / "package.schema.json"]


def reject(command, fixture, *messages):
    result = subprocess.run(
        [*command, fixture], text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        timeout=30,
    )
    if result.returncode != 1 or any(text not in result.stdout for text in messages):
        raise RuntimeError(f"Unexpected result for {fixture.name}\n{result.stdout}")


def check_examples():
    with TemporaryDirectory() as directory:
        job = Path(directory) / "job.yml"
        sample = "on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hello\n"
        job.write_text(sample, encoding="utf-8")
        reject(TIMEOUT, job, "'timeout-minutes' is a required property")
        job.write_text(sample.replace("runs-on", "run-on"), encoding="utf-8")
        reject(WORKFLOW, job, "'runs-on' is a required property")
        job.write_text(sample.replace("    steps:", "    runs-on: ubuntu-latest\n    steps:"), encoding="utf-8")
        reject(YAML, job, "key-duplicates")
        package = Path(directory) / "package.json"
        package.write_text('{"name":"probe","private":false,"scripts":{"test":[]}}', encoding="utf-8")
        reject(PACKAGE, package, "$.private", "$.scripts.test")


def main():
    workflows = sorted([*ROOT.glob(".github/workflows/*.yaml"), *ROOT.glob(".github/workflows/*.yml")])
    if not workflows:
        raise RuntimeError("No GitHub workflows found")
    packages = [ROOT / "package.json", *sorted(ROOT.glob(".github/*/package.json"))]
    check_examples()
    print("Rejected duplicate YAML keys, misspelled runner fields, missing timeouts and invalid npm metadata.", flush=True)
    subprocess.run([*YAML, *workflows, HERE / "yamllint.yml"], check=True, timeout=30)
    for check in (WORKFLOW, TIMEOUT):
        subprocess.run([*check, *workflows], check=True, timeout=30)
    subprocess.run([*PACKAGE, *packages], check=True, timeout=30)
    print(f"Validated {len(workflows)} workflows and {len(packages)} package manifests.")


if __name__ == "__main__":
    main()
