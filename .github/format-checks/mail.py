"""Decode the wire bytes, including header folding and both MIME alternatives."""
import json
import sys
from email import policy
from email.parser import BytesParser
from email.utils import parseaddr, unquote
from html.parser import HTMLParser


class Body(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self.text = []
        self.language = None

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == 'html':
            self.language = (values['lang'], values['dir'])
        if tag == 'a':
            self.links.append(values['href'])

    def handle_data(self, data):
        self.text.append(data)


def check(case):
    raw = case['wire'].encode('ascii')
    assert all(len(line) <= 998 and b'\n' not in line and b'\r' not in line for line in raw.split(b'\r\n'))
    message = BytesParser(policy=policy.default).parsebytes(raw)
    for key, expected in [('From', 'invite@fellowera.com'), ('Reply-To', 'support@fellowera.com'), ('To', case['to'])]:
        assert len(message.get_all(key)) == 1
        actual = [address.addr_spec for address in message[key].addresses]
        assert actual == [expected], (key, expected, actual)
    # The legacy address parser retains syntactic quotes around the local part.
    raw_to = next(value for key, value in message.raw_items() if key == 'To')
    local, domain = parseaddr(raw_to)[1].rsplit('@', 1)
    assert unquote(local) + '@' + domain == case['to']
    if not case['to'].startswith('=?') or '?=' not in case['to']:
        assert raw_to == case['to']
    assert message['From'].addresses[0].display_name == 'FellowEra'
    assert str(message['Subject']) == case['subject']
    assert message.get_content_type() == 'multipart/alternative'
    plain, html = message.iter_parts()
    assert [part.get_content_type() for part in (plain, html)] == ['text/plain', 'text/html']
    assert plain.get_content(errors='strict').replace('\r\n', '\n') == case['text']
    content = html.get_content(errors='strict').replace('\r\n', '\n')
    for part in message.walk():
        assert not part.defects, part.defects
        for name, header in part.items():
            assert not header.defects, (name, header.defects)
    body = Body()
    body.feed(content)
    body.close()
    assert body.language == (case['tag'], case['dir'])
    if 'link' in case:
        assert content == case['html'] and case['title'] in body.text
        assert body.links == [case['link']]
        assert case['text'].splitlines().count(case['link']) == 1
    else:
        assert body.links == ['https://fellowera.com/']
        for value in (case['code'], case['reference']):
            assert body.text.count(value) == 1 and value not in case['subject']


cases = json.load(sys.stdin)
assert len(cases) >= 30 * 7
for item in cases:
    check(item)
print(f"Decoded {len(cases)} synthetic account and invitation messages with Python email.")
