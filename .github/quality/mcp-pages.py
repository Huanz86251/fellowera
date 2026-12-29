"""Recover every numbered excerpt using Python's UTF-16 codec and physical TeX lines."""

import json
import re
import sys


def verify(source, limit, pages):
    data = source.encode("utf-16-le")
    current = 0
    first = 1
    assert pages
    for index, page in enumerate(pages):
        assert page["offset"] == current and page["fromLine"] == first, (index, current, first)
        stop = page["nextOffset"]
        assert (stop is None) == (index == len(pages) - 1)
        if stop is None:
            stop = len(data) // 2
        assert current <= stop <= current + limit and (stop > current or not data)
        # Strict decoding fails if the boundary splits a surrogate pair.
        fragment = data[current * 2:stop * 2].decode("utf-16-le")
        assert not (fragment.endswith("\r") and data.startswith("\n".encode("utf-16-le"), stop * 2))
        expected = []
        last = first
        # U+2028 and U+2029 are manuscript characters, not CR or LF.
        for line in re.findall(r"[^\r\n]*(?:\r\n?|\n|$)", fragment):
            if line:
                last = first
                expected.append(f"{first} {line}")
                first += int(line.endswith(("\n", "\r")))
        assert len(expected) <= 400 and page["toLine"] == last, index
        assert page["text"] == "".join(expected), (index, current, stop)
        current = stop
    assert current * 2 == len(data)


if __name__ == "__main__":
    cases = json.load(sys.stdin)
    for case in cases:
        verify(**case)
    print(f"Verified {len(cases)} manuscripts across {sum(len(case['pages']) for case in cases)} MCP responses.")
