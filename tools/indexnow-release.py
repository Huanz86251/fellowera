import argparse
import hashlib
import json
import re
import subprocess
from collections import Counter
from datetime import datetime, timezone
from email.parser import BytesParser
from html.parser import HTMLParser
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from xml.etree import ElementTree


HOST = 'fellowera.com'
SITE = f'https://{HOST}/'
HOSTS = (HOST, 'tools.fellowera.com')
ENDPOINT = 'https://www.bing.com/indexnow'
ROBOTS_EXCLUSION = re.compile(r'\b(?:noindex|none)\b', re.I)
MIME_SITEMAP = ('application/xml', 'text/xml')


class CheckError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise CheckError(message)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


class Page(HTMLParser):
    def __init__(self, data):
        super().__init__()
        self.in_head = False
        self.skip = None
        self.canonical = []
        self.excluded = False
        self.links = Counter()
        self.words = []
        self.feed(data.decode('utf-8'))
        self.close()
        self.text = ' '.join(' '.join(self.words).split())

    def handle_starttag(self, tag, attrs):
        if self.skip:
            return
        if tag in ('script', 'style', 'template'):
            self.skip = tag
            return
        attrs = dict(attrs)
        if tag == 'head':
            self.in_head = True
        if tag == 'link' and self.in_head and 'canonical' in (attrs.get('rel') or '').lower().split():
            self.canonical.append(attrs.get('href'))
        if tag == 'meta' and self.in_head:
            name = (attrs.get('name') or '').lower()
            content = attrs.get('content') or ''
            if name in ('robots', 'bingbot') and ROBOTS_EXCLUSION.search(content):
                self.excluded = True
            if name == 'description':
                self.words.append(content)
        if tag == 'a' and attrs.get('href'):
            self.links[attrs['href']] += 1

    def handle_endtag(self, tag):
        if tag == self.skip:
            self.skip = None
        if tag == 'head':
            self.in_head = False

    def handle_data(self, data):
        if not self.skip:
            self.words.append(data)

    def count(self, field, marker):
        return self.text.count(' '.join(marker.split())) if field == 'text' else self.links[marker]


def stage_path(url, site=SITE):
    require(isinstance(url, str), 'The scope requires a canonical URL for each page')
    path = urlsplit(url).path
    require(re.fullmatch(r'/(?:[a-z0-9-]+/)*(?:[a-z0-9-]+\.html)?', path) and url == site[:-1] + path,
            'A scope URL is outside the supported HTTPS canonical paths on the selected host')
    return path[1:] + ('index.html' if path.endswith('/') else '')


def locations(sitemap):
    return Counter(item.text for item in ElementTree.fromstring(sitemap).iter('{http://www.sitemaps.org/schemas/sitemap/0.9}loc'))


def plan_scope(previous, candidate, scope_file, site=SITE):
    scope_data = scope_file.read_bytes()
    entries = json.loads(scope_data)
    require(isinstance(entries, list) and 1 <= len(entries) <= 10_000, 'The scope requires a nonempty list of up to 10,000 pages')
    require(all(isinstance(entry, dict) for entry in entries), 'Each scope entry must describe one page')
    sitemap = (candidate / 'sitemap.xml').read_bytes()
    prior_locations = locations((previous / 'sitemap.xml').read_bytes())
    current_locations = locations(sitemap)
    urls = set()
    pages = []
    for entry in entries:
        url = entry.get('url')
        name = stage_path(url, site)
        require(url not in urls and current_locations[url] == 1, 'Expected one unique sitemap location for ' + url)
        urls.add(url)
        field, before, after = (entry.get(key) for key in ('field', 'before', 'after'))
        require(field in ('text', 'href') and isinstance(after, str) and bool(after.strip()) and
                (before is None or isinstance(before, str) and bool(before.strip())),
                'Select an added or changed public text or hyperlink for ' + url)
        body = (candidate / name).read_bytes()
        page = Page(body)
        require(page.canonical == [url] and not page.excluded, 'The staged page requires one self-canonical and no indexing exclusion for ' + url)
        prior_file = (previous / name).read_bytes() if prior_locations[url] else None
        prior = Page(prior_file) if prior_file is not None else None
        prior_count = prior.count(field, after) if prior is not None else 0
        require(page.count(field, after) > prior_count, 'No added text or hyperlink matched the scope witness for ' + url)
        if before is not None:
            require(prior is not None and prior.count(field, before) > page.count(field, before),
                    'The earlier text or hyperlink did not change for ' + url)
        pages.append({'url': url, 'sha256': sha256(body), 'priorSha256': sha256(prior_file) if prior_file is not None else None})
    return {'site': site, 'scopeSha256': sha256(scope_data), 'sitemapSha256': sha256(sitemap), 'pages': pages}


def fetch(url, payload=None):
    with TemporaryDirectory(prefix='fellowera-indexnow-') as directory:
        header, body = Path(directory) / 'headers', Path(directory) / 'body'
        command = ['curl', '-q', '--silent', '--show-error', '--max-time', '15', '--proto', '=https',
                   '--max-filesize', '1048576', '--dump-header', str(header), '--output', str(body),
                   '--header', 'Accept-Encoding: identity', '--write-out', '%{http_code}']
        if payload is None:
            # Pass the same-host verification URL on stdin so the path stays out of argv.
            command += ['--config', '-']
            payload = f'url = "{url}"\n'.encode('ascii')
        else:
            command += ['--header', 'Content-Type: application/json; charset=utf-8', '--data-binary', '@-', url]
        response = subprocess.run(command, input=payload, capture_output=True, check=False)
        require(response.returncode == 0 and response.stdout.isdigit(), 'HTTPS transfer did not complete')
        blocks = header.read_bytes().split(b'\r\n\r\n')
        message = next((part for part in reversed(blocks) if part.startswith(b'HTTP/')), b'').partition(b'\r\n')[2]
        require(bool(message), 'HTTPS response provided no headers')
        headers = BytesParser().parsebytes(message + b'\r\n\r\n')
        content = body.read_bytes()
        require(len(content) <= 1024 * 1024, 'HTTPS response exceeded the readback limit')
        return int(response.stdout), headers, content


def read_key(stage, key_file):
    require(key_file is not None, 'Supply the official release verification file')
    try:
        key = key_file.read_bytes()
        require(re.fullmatch(rb'[A-Za-z0-9-]{8,128}', key), 'Expected one plain IndexNow key')
        name = key.decode('ascii') + '.txt'
        require((stage / name).read_bytes() == key, 'The verification file differs from the official staged root asset')
    except OSError:
        raise CheckError('Could not read the verification file and its staged root asset') from None
    return key, name


def verify_response(url, digest, media_types, headers_apply=True, key=False):
    label = 'Verification file' if key else url
    status, headers, body = fetch(url)
    require(status == 200, label + ' returned HTTP ' + str(status))
    require(sha256(body) == digest and headers.get_content_type() in media_types, label + ' differed from staged bytes or media type')
    exclusions = ','.join(headers.get_all('X-Robots-Tag') or [])
    require(not headers_apply or not ROBOTS_EXCLUSION.search(exclusions), label + ' is excluded by X-Robots-Tag')


def verify_live(plan, key, name):
    site = plan['site']
    verify_response(site + name, sha256(key), ('text/plain',), headers_apply=False, key=True)
    verify_response(site + 'sitemap.xml', plan['sitemapSha256'], MIME_SITEMAP, headers_apply=False)
    for page in plan['pages']:
        verify_response(page['url'], page['sha256'], ('text/html',))


def main():
    parser = argparse.ArgumentParser(description='Prepare and verify an explicit FellowEra production IndexNow scope.')
    parser.add_argument('prior_assets', type=Path)
    parser.add_argument('release_assets', type=Path)
    parser.add_argument('scope', type=Path, help='JSON list of changed canonical URLs with text or link witnesses')
    parser.add_argument('--host', choices=HOSTS, default=HOST, help='FellowEra canonical host for live checks; the previous host is available for offline plans')
    parser.add_argument('--key-file', type=Path, help='file containing the official staged host-root verification key')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--verify-live', action='store_true', help='read the production key, sitemap and pages over HTTPS')
    mode.add_argument('--notify-from', metavar='PREFLIGHT_JSON', type=Path, help='send once using the matching prior HTTPS receipt')
    args = parser.parse_args()
    receipt = {'observationUtc': datetime.now(timezone.utc).isoformat(), 'indexing': 'unverified',
               'notification': {'attempted': False}}
    result = 0
    try:
        require(args.host == HOST or not (args.verify_live or args.notify_from),
                'Live IndexNow checks and notifications require ' + HOST)
        plan = plan_scope(args.prior_assets, args.release_assets, args.scope, f'https://{args.host}/')
        receipt['plan'] = plan
        if args.verify_live:
            key, name = read_key(args.release_assets, args.key_file)
            verify_live(plan, key, name)
            receipt['livePreflight'] = {'result': 'passed', 'keySha256': sha256(key)}
        if args.notify_from:
            preflight = json.loads(args.notify_from.read_bytes())
            key, _ = read_key(args.release_assets, args.key_file)
            require(isinstance(preflight, dict) and preflight.get('plan') == plan and
                    preflight.get('livePreflight') == {'result': 'passed', 'keySha256': sha256(key)} and
                    preflight.get('notification') == {'attempted': False} and isinstance(preflight.get('observationUtc'), str),
                    'A matching read-only production preflight receipt is required')
            receipt['notification'] = {'attempted': True, 'endpoint': ENDPOINT, 'preflightUtc': preflight['observationUtc']}
            payload = json.dumps({'host': args.host, 'key': key.decode('ascii'), 'urlList': [page['url'] for page in plan['pages']]}).encode('ascii')
            status, _, _ = fetch(ENDPOINT, payload)
            receipt['notification'].update(httpStatus=status, status={200: 'received', 202: 'received, key validation pending'}.get(status, 'rejected'))
            require(status in (200, 202), 'IndexNow did not accept the notification')
    except (OSError, ValueError, ElementTree.ParseError, CheckError) as error:
        receipt['error'] = str(error)
        result = 1
    print(json.dumps(receipt, indent=2))
    return result


if __name__ == '__main__':
    raise SystemExit(main())
