"""Compare the application's ASCII hostname assertion against Python idna."""

from itertools import product
import json
from pathlib import Path
import subprocess

import idna

# Use the Punycode codec directly to keep invalid IDNA labels in the corpus.
# Context matters for joiners, middle dots, numerals and right-to-left scripts.
left = ['', 'a', 'b', 'l', 'ñ', 'ç', 'ह्', '한', '例', 'こ', 'シ', 'م', 'א', 'β']
middle = list('·͵׳״・۱١') + [
    '\u200d', '\u200c', '\u0308', '\u302e', '\u302f', '\u00ad', '\u2001',
    'ß', 'ς', 'ϐ', 'ç', '👋', '😊', 'ⓐ',
]
right = ['', 'l', 'a', 'β', 'ת', 'د', 'シ', '한', '中', 'は', '2']
words = {''.join(pieces) for pieces in product(left, middle, right)}
words.update('bücher café παράδειγμα 例子 मिसाल 例え مثال مثال۱ שלום السعودية 한국 мария उदाहरण ක් l·l'.split())
expected = {}
for word in sorted(words):
    label = 'xn--' + word.encode('punycode').decode('ascii')
    try:
        idna.decode(label)
        expected[label] = True
    except idna.IDNAError:
        expected[label] = False

run = subprocess.run(['node', Path(__file__).with_suffix('.mjs')], input=json.dumps(list(expected)),
                     text=True, capture_output=True, check=True, timeout=30)
actual = json.loads(run.stdout)
assert actual.keys() == expected.keys()
errors = [name for name in expected if actual[name] != expected[name]]
assert not errors, (len(errors), errors[:5])
assert 0 < sum(expected.values()) < len(expected)
print(f"Python idna matched all {len(expected)} labels, including {sum(expected.values())} valid cases.")
