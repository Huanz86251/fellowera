"""Offline reduction of untrusted diagnostics against a fixed public checkout."""

import io
import re
import stat
import tokenize
from pathlib import Path

_PUBLIC = re.compile(
    r"(?:src|tests|scripts|\.github/[a-z0-9-]+-checks)"
    r"(?:/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)+\.(?:jsx?|mjs|py)"
)
_SENSITIVE = re.compile(
    r"credential|passwd|password|secret|private|token|cookie|bearer|api.?key|"
    r"oauth|(?:^|[./_-])(?:auth|key|ops|env|deploy|release|backup|session|"
    r"fixture|sample|email|identity|recovery|node_modules|vendor|generated)",
    re.I,
)
_MAX_SIZE = 512 * 1024


def public_file(root: Path, path: str) -> bool:
    if not isinstance(path, str) or len(path) > 240 or not _PUBLIC.fullmatch(path) or _SENSITIVE.search(path):
        return False
    try:
        file = root.resolve(strict=True) / path
        if file.resolve(strict=True) != file:
            return False
        info = file.stat()
        return stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= _MAX_SIZE
    except (OSError, RuntimeError):
        return False


_CATEGORIES = {
    "hook-dependency": r"New hook dependency warning",
    "syntax": r"SyntaxError|IndentationError|unexpected token",
    "timeout": r"TimeoutError|\btimeout\b.{0,120}exceeded|timed out|timeout of \d+",
    "assertion": r"AssertionError|ERR_ASSERTION|expect\(.{0,200}\)\.|assertion failed",
    "type": r"TypeError",
    "reference": r"ReferenceError|NameError|AttributeError",
    "dependency": r"MODULE_NOT_FOUND|ModuleNotFoundError|Cannot find module|ImportError",
    "memory": r"heap out of memory|MemoryError|out of memory",
}
_RUNNERS = {
    "playwright": r"playwright|\.spec\.js:|\[chromium\]|\[webkit\]",
    "node-test": r"node:test|ERR_TEST_FAILURE|TestContext\.|not ok \d+",
    "python": r"Traceback \(most recent call last\)|File \"[^\"]+\.py\", line ",
}
_SIGNALS = {name: re.compile(pattern, re.I) for name, pattern in (_CATEGORIES | _RUNNERS).items()}
# Only the two marked fields ever leave the parser, after local validation.
_LOCATION = re.compile(
    r"""(?:^|[\s('"]|\#\#\[error\]|file=)"""
    r"""(?P<path>(?:file://)?[a-zA-Z0-9_./-]{1,360}\.(?:jsx?|mjs|py))"""
    r"""(?::|", line |,line=)(?P<line>[1-9][0-9]{0,5})(?![0-9])"""
)


def _relative(root, path):
    path = path.removeprefix("file://")
    for prefix in (f"{root}/", "/home/runner/work/fellowera/fellowera/", "/github/workspace/", "./"):
        if path.startswith(prefix):
            path = path[len(prefix) :]
            break
    if "/" not in path and path.endswith(".spec.js"):
        return "tests/browser/" + path
    return path


def extract(log: str, root: Path) -> dict:
    """Bound work even on repeated or oversized diagnostics. Never return their text."""
    root = root.resolve()
    facts = set()
    frames = []
    stack = []
    checked = set()
    for raw in log[-1_048_576:].splitlines()[-10_000:]:
        if not raw or len(raw) > 4096:
            continue
        row = re.sub(r"\x1b\[[0-9;]*m", "", raw)
        if re.search(r"\[\d+/\d+\] .*\.spec\.js:", row):
            continue  # Playwright progress includes locations of passing tests too.
        if "New hook dependency warning" in row:
            row = re.sub(r"(New hook dependency warning [a-zA-Z0-9_./-]+) (\d+) ", r"\1:\2 ", row)
        for label, pattern in _SIGNALS.items():
            if label not in facts and pattern.search(row):
                facts.add(label)
        if len(frames) == 6 or len(checked) >= 96:
            continue
        for match in _LOCATION.finditer(row):
            path = _relative(root, match["path"])
            line = int(match["line"])
            if (path, line) in checked:
                continue
            checked.add((path, line))
            if public_file(root, path):
                try:
                    data = (root / path).read_bytes()
                    if line <= data.count(b"\n") + int(not data.endswith(b"\n")):
                        frame = {"path": path, "line": line}
                        if re.search(r"\bat (?:[^\n]{1,140}\()?$", row[:match.start("path")]) or 'File "' in row:
                            stack.append(frame)
                        frames.append(frame)
                except OSError:
                    pass
            if len(frames) == 6 or len(checked) >= 96:
                break
    # A test declaration or later progress line is weaker evidence than its failing call stack.
    if stack:
        head = stack[-1] if stack[0]["path"].endswith(".py") else stack[0]
        frames = [head] + [frame for frame in stack if frame != head]
    kind = next((name for name in _CATEGORIES if name in facts), "unknown")
    return {"kind": kind, "frames": frames, "facts": sorted(facts)}


def _python_lines(text):
    # Preserve line numbers. Suppress entire f-strings, including expressions.
    lines = [""] * (text.count("\n") + 1)
    depth = 0
    try:
        for token in tokenize.generate_tokens(io.StringIO(text).readline):
            if token.type == tokenize.ERRORTOKEN:
                return []
            if token.type == getattr(tokenize, "FSTRING_START", -1):
                depth += 1
            if (
                depth == 0
                and token.start[1] <= 320
                and token.type in (tokenize.NAME, tokenize.OP, tokenize.NUMBER, tokenize.STRING)
            ):
                row, col = token.start
                word = "..." if token.type == tokenize.STRING else token.string
                lines[row - 1] = lines[row - 1].ljust(col) + word
            if token.type == getattr(tokenize, "FSTRING_END", -1):
                depth -= 1
    except (tokenize.TokenError, SyntaxError):
        return []
    return lines


# Scan from the beginning of the file so a window cannot start inside a literal.
_JS = re.compile(
    r"""//[^\n]*|/\*.*?(?:\*/|\Z)|'(?:\\.|[^'\\\n])*+'|"(?:\\.|[^"\\\n])*+"|"""
    r"""[=!]==?|=>|(?:\+\+|--)|[\w$]+|\s+|.""",
    re.S,
)
_REGEX = re.compile(r"""/(?:\\.|\[(?:\\.|[^\\\]\n])*+\]|[^/\[\\\n])++/[a-z]*""")
_TEMPLATE = re.compile(r"`|\$\{|\\.|[^`$\\]+|.", re.S)
_PREFIX = set("= == === != !== => ( [ { , : ; ! ? | & return throw case".split())


def _js_lines(text, jsx):
    chunks = []
    # Hide templates in full, including nested interpolation. A stack keeps
    # braces inside expressions separate from literal template text.
    stack = []
    previous = "="
    pos = 0
    while pos < len(text):
        literal = bool(stack) and stack[-1] == "`"
        pattern = _TEMPLATE if literal else _JS
        match = pattern.match(text, pos)
        token = match[0]
        hidden = bool(stack)
        if literal:
            if token == "`":
                stack.pop()
            elif token == "${":
                stack.append("}")
        elif token == "`":
            stack.append("`")
            token = "..."
        elif token in ("'", '"'):
            return []  # Incomplete string
        elif token.startswith(("//", "/*")):
            token = "\n" * token.count("\n")
        elif token.startswith(("'", '"')):
            token = "..." + "\n" * token.count("\n")
        elif token == "/" and previous in _PREFIX:
            match = _REGEX.match(text, pos)
            if not match:
                return []
            token = "..."
        elif (
            token == "<" and (jsx or previous in _PREFIX) and re.match(r"[A-Za-z_>]", text[pos + 1 : pos + 2])
        ):
            # JSX bodies may contain arbitrary prose. Stop at the first element.
            break
        elif stack and token == "{":
            stack.append("}")
        elif stack and token == "}":
            stack.pop()
        if token.strip() and not literal:
            previous = token.strip()
        chunks.append("\n" * token.count("\n") if hidden else token)
        pos = match.end()
    return "".join(chunks).split("\n")


_RISK = re.compile(
    r"[\x00-\x08\x0b-\x1f\x7f]|/.*/|@|\\|credential|passw|secret|private|token|cookie|bearer|api.?key|"
    r"authorization|ssh.?key|access.?key|client.?id|user.?id|user.?input|personal|email|"
    r"process\.env|environ|gh[pousr]_|github_pat|AKIA|\d{5}|[\w$]{49}",
    re.I,
)
_FUNCTION = re.compile(
    r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s+|def\s+|"
    r"(?:const|let|var)\s+)([a-zA-Z_$][\w$]*)\s*(?:\(|=\s*(?:async\s+)?(?:[\w$]+|\([^;]*\))\s*=>)"
)


def source(root: Path, path: str, line: int) -> dict | None:
    if type(line) is not int or line < 1 or not public_file(root, path):
        return None
    try:
        text = (root / path).read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        return None
    lines = _python_lines(text) if path.endswith(".py") else _js_lines(text, path.endswith(".jsx"))
    if line > len(lines) or line > text.count("\n") + int(not text.endswith("\n")):
        return None
    functions = []
    context = []
    for index, code in enumerate(lines[: line + 7], 1):
        if len(code) > 320 or not code.isascii() or _RISK.search(code):
            continue
        if index <= line and code.strip() not in ("", ";", ","):
            indent = len(code) - len(code.lstrip())
            while functions and indent <= functions[-1][0]:
                functions.pop()
            match = _FUNCTION.match(code)
            if match:
                functions.append((indent, match[1]))
            elif re.match(r"^(?:test|it|describe)(?:\.\w+)*\(", code):
                functions.append((indent, "test"))
        if index >= line - 7 and code.strip():
            context.append((index, f"{index} {code.rstrip()}"))
    # Keep the failing line even when preceding lines consume most of the budget.
    while context and sum(len(row) + 1 for _, row in context) > 1300:
        context.pop(0 if line - context[0][0] > context[-1][0] - line else -1)
    if not context:
        return None
    function = functions[-1][1] if functions else ""
    return {"path": path, "line": line, "function": function, "snippet": "\n".join(row for _, row in context)}
