"""Check URI, URI-reference and HTTP schema inference without resolving any addresses."""

from itertools import product
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


def reference_results(sources):
    # A NUL delimiter keeps tabs and newlines in the data for negative cases.
    with TemporaryDirectory() as folder:
        reader = Path(folder) / "uris"
        subprocess.run([
            "c++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
            Path(__file__).with_suffix(".cpp"), "-luriparser", "-o", reader,
        ], check=True, timeout=30)
        rows = subprocess.check_output(
            [reader], input=b"".join(text.encode("ascii") + b"\0" for text in sources), timeout=15,
        ).decode("ascii").splitlines()
    for result in rows:
        assert result in {"invalid", "relative", "absolute"}, result
        yield {"uri": result == "absolute", "uri-reference": result != "invalid"}


def samples():
    # RFC 6068 section 2 permits mail with a subject and no recipient.
    yield from ("mailto:", "mailto:?subject=Hi", "mailto:?subject=Team%20meeting&body=See%20you",
                "mailto:user@example.invalid?subject=Hi")
    for parts in product(
        ("case:", "case+1:", ""),
        ("", "here", "path/part", "/", "//example.invalid", "//[2001:db8::1]/a"),
        ("", "?", "?q", "?q=a:b", "?q=%22word%22"), ("", "#", "#part"),
    ):
        yield "".join(parts)
    yield from ("1:2", "12:30", ":", ":::", '?q="text"', 'https://example.invalid/"',
                "1%3A2", "./1:2", "1/2:3", "a:b", "http://[::1]")
    for parts in product(
        ("https://", "//", "hello://"),
        ("", "user@", "user:pw@", "user:pw@@", "@", "host%00@", "a%3Ab@"),
        ("example.invalid", "", "087.10.0.1", "127.3.2.1", "2001:db8::1", "[::1]", "[v1.abc]",
         "[Vf.:]", "[::ffff:192.0.2.1]", "[::ffff:192.0.2.01]"),
        ("", ":12", ":", ":abc"), ("/", "/p?q=1#frag"),
    ):
        yield "".join(parts)
    # The C string API ends at NUL. Exercise every other ASCII character.
    for prefix in ("a:", "", "/", "./", "//example.invalid/", "mailto:", "mailto:?",
                   "case://host/p?q=", "case://host/#", "https://x"):
        for code in range(1, 128):
            yield prefix + chr(code)


def main():
    requests = []
    sources = list(dict.fromkeys(samples()))
    for text, reference in zip(sources, reference_results(sources), strict=True):
        for kind, valid in reference.items():
            request = {"kind": "schema", "schema": {"format": kind}, "data": text}
            requests.append((request, valid))
        if text.startswith("https://"):
            requests.append(({"kind": "infer", "rows": [json.dumps(text)]}, reference["uri"]))
    assert len(requests) == 7144, len(requests)
    source = "".join(json.dumps(request) + "\n" for request, _ in requests)
    output = subprocess.run(
        ["node", Path(__file__).with_name("bridge.mjs")], input=source,
        text=True, stdout=subprocess.PIPE, check=True, timeout=30,
    )
    for (request, expected), raw in zip(requests, output.stdout.splitlines(), strict=True):
        value = json.loads(raw)["value"]
        actual = value.get("format") == "uri" if request["kind"] == "infer" else value
        assert actual is expected, (request, expected, value)
    print(f"liburiparser verified {len(requests)} JSON Schema URI assertions and inferred formats.")


if __name__ == "__main__":
    main()
