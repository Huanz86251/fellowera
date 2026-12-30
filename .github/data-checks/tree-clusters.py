"""Split synthetic tree text using the native utf8proc reference reader."""

import ctypes
import json
import sys

boundary = ctypes.CDLL("libutf8proc.so").utf8proc_grapheme_break_stateful
boundary.argtypes = (ctypes.c_int32, ctypes.c_int32, ctypes.POINTER(ctypes.c_int32))
boundary.restype = ctypes.c_bool


def clusters(text):
    state = ctypes.c_int32()
    start = 0
    for index in range(1, len(text)):
        if boundary(ord(text[index - 1]), ord(text[index]), ctypes.byref(state)):
            yield text[start:index]
            start = index
    if text:
        yield text[start:]


json.dump([list(clusters(item)) for item in json.load(sys.stdin)], sys.stdout)
