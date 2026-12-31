"""Verify RTF default-language IDs and saved PDF catalog tags with two independent readers."""

import json
import subprocess
from base64 import b64decode
from io import BytesIO
from locale import windows_locale
from pathlib import Path

from pypdf import PdfReader

# Regional LCIDs checked against ICU's uloc_getLocaleForLCID. Avoid legacy
# names where Python and ICU disagree about the territory. The two Spanish
# sort orders (1034 and 3082) describe the same language and region.
LCIDS = (
    1025, 1028, 1031, 1033, 1034, 1036, 1037, 1040, 1041, 1042, 1043, 1045, 1046, 1049, 1054, 1055,
    1056, 1057, 1058, 1065, 1066, 1081, 1086, 1089, 1093, 1097, 1124, 2049, 2052, 2055, 2057, 2058,
    2060, 2064, 2067, 2070, 2080, 2110, 3073, 3076, 3079, 3081, 3082, 3084, 4097, 4100, 4103, 4105,
    4106, 4108, 5121, 5124, 5127, 5129, 5130, 5132, 6145, 6153, 6154, 6156, 7169, 7177, 7178, 8193,
    8202, 9217, 9226, 10241, 10249, 10250, 11265, 11273, 11274, 12289, 12297, 12298, 13313, 13321,
    13322, 14337, 15361, 15370, 16385, 16393, 16394, 17417, 17418, 18442, 19466, 20490, 21514,
)
TAGS = {code: windows_locale[code].replace("_", "-") for code in LCIDS}
# ICU 76 also names these two regional codes, absent in Python 3.12.
TAGS.update({2117: "bn-BD", 2121: "ta-LK"})


def cases():
    for code, tag in TAGS.items():
        yield r"{\rtf1\ansi\deflang" + str(code) + r" Report\par}", tag
    yield r"{\rtf1\ansi Report\par}", None
    yield r"{\rtf1\ansi\deflang65535 Report\par}", None
    yield r"{\rtf1\ansi\deflangfe1041 Report\par}", None
    yield r"{\rtf1\ansi Write \\deflang1041 in a header.\par}", None


examples = list(cases())
result = subprocess.check_output(
    ["node", Path(__file__).with_suffix(".mjs")],
    input=json.dumps([rtf for rtf, _ in examples]).encode(), timeout=30,
)
for (rtf, expected), row in zip(examples, result.splitlines(), strict=True):
    detected, encoded = json.loads(row)
    reader = PdfReader(BytesIO(b64decode(encoded, validate=True)), strict=True)
    actual = reader.trailer["/Root"]["/Lang"]
    assert detected == expected and actual == (expected or "en"), (rtf, expected, detected, actual)
print(f"Checked {len(TAGS)} RTF language codes and {len(examples) - len(TAGS)} controls through PDF export.")
