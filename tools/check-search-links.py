"""Read a local FellowEra public release and check its crawlable links without network requests."""

import argparse
import json
import re
from collections import Counter, deque
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, unquote, urljoin, urlsplit
from xml.etree import ElementTree

ROOT = 'https://fellowera.com/'
AUXILIARY = {'/site-recovery.html', '/latex-pilot/'}


def single_language(path):
    return path in {'/privacy/', '/support/', '/terms/', '/latex-mcp/'} or path.startswith('/learn/latex/')


class Page(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.lang = ''
        self.excluded = False
        self.canonical = []
        self.alternate = []
        self.index_languages = None
        self.links = []
        self.ids = Counter()
        self.skip = 0
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'template'):
            self.skip += 1
        if self.skip:
            return
        a = dict(attrs)
        if a.get('id'):
            self.ids[a['id']] += 1
        if a.get('id') == 'root' and 'data-index-languages' in a:
            self.index_languages = (a['data-index-languages'] or '').lower().split()
        if tag == 'html':
            self.lang = (a.get('lang') or '').lower()
        elif tag == 'meta' and (a.get('name') or '').lower() in ('robots', 'googlebot'):
            if re.search(r'\b(?:noindex|none)\b', a.get('content') or '', re.I):
                self.excluded = True
        elif tag == 'link':
            rel = (a.get('rel') or '').lower().split()
            if 'canonical' in rel:
                self.canonical.append(a.get('href'))
            if 'alternate' in rel and a.get('hreflang'):
                self.alternate.append((a['hreflang'].lower(), a.get('href')))
        elif tag == 'a' and 'href' in a:
            self.links.append((a.get('href') or '', (a.get('hreflang') or '').lower()))

    def handle_endtag(self, tag):
        if tag in ('script', 'style', 'template') and self.skip:
            self.skip -= 1


def route(url):
    path = urlsplit(url).path
    if not re.fullmatch(r'/(?:[a-z0-9-]+/)*(?:[a-z0-9-]+\.html)?', path) or url != ROOT[:-1] + path:
        raise ValueError(f'Expected a canonical HTTPS path in sitemap.xml, got {url!r}')
    return path[1:] + ('index.html' if path.endswith('/') else '')


def search_tag(lang):
    return 'tl-ph' if lang == 'fil-ph' else lang


def locale(lang):
    return {'zh-cn': 'zh', 'tl-ph': 'fil-ph'}.get(lang, lang)


def audit(stage):
    sitemap = ElementTree.parse(stage / 'sitemap.xml')
    inventory = Counter(loc.text or '' for loc in sitemap.iter('{http://www.sitemaps.org/schemas/sitemap/0.9}loc'))
    if ROOT not in inventory:
        raise ValueError('The English homepage must appear in sitemap.xml.')
    errors = []

    def flag(url, issue, target):
        errors.append(dict(url=url, issue=issue, target=target))

    pages = {}
    for url, count in inventory.items():
        path = stage / route(url)
        if count > 1:
            flag(url, 'duplicate sitemap entry', count)
        if urlsplit(url).path in AUXILIARY:
            flag(url, 'non-indexable utility listed', url)
        if not path.is_file():
            flag(url, 'missing HTML', path.relative_to(stage).as_posix())
            continue
        page = pages[url] = Page(path.read_text(encoding='utf-8'))
        if not page.lang:
            flag(url, 'missing lang', None)
        if page.excluded:
            flag(url, 'excluded from indexing', url)
        if page.canonical != [url]:
            flag(url, 'canonical mismatch', page.canonical)
        for ident, occurrences in page.ids.items():
            if occurrences > 1:
                flag(url, 'duplicate id', ident)

    # HTML lang uses Filipino (fil-PH). Google accepts the ISO 639-1 tag tl-PH.
    # The package reports form a smaller family than the main directory.
    catalog_root = ROOT + 'latex-package-compatibility'
    standard = {search_tag(page.lang) for url, page in pages.items() if not url.startswith(catalog_root)}
    catalog = {search_tag(page.lang) for url, page in pages.items() if url.startswith(catalog_root)}
    locale_codes = {locale(page.lang) for page in pages.values()}
    edges = {url: set() for url in pages}
    utilities = {}
    unlisted = {}
    downloads = set()
    hints = []
    external = 0
    for url, page in pages.items():
        by_tag = dict(page.alternate)
        if len(by_tag) != len(page.alternate):
            flag(url, 'duplicate hreflang', page.alternate)
        if not single_language(urlsplit(url).path) or page.alternate:
            languages = catalog if url.startswith(catalog_root) else standard
            if page.index_languages is not None:
                # Only translations in the tool's search policy should be linked as alternates.
                languages = {search_tag('zh-cn' if code == 'zh' else code) for code in page.index_languages}
            if set(by_tag) - {'x-default'} != languages:
                flag(url, 'incomplete alternate family', sorted(languages ^ (set(by_tag) - {'x-default'})))
            if by_tag.get(search_tag(page.lang)) != url:
                flag(url, 'missing self alternate', page.lang)
            if not by_tag.get('x-default') or by_tag['x-default'] != by_tag.get('en'):
                flag(url, 'x-default must point to English', by_tag.get('x-default'))
        for code, target in page.alternate:
            other = pages.get(target)
            if not other:
                flag(url, 'alternate absent from sitemap', target)
            elif code not in ('x-default', search_tag(other.lang)):
                flag(url, 'alternate language mismatch', target)
            elif by_tag != dict(other.alternate):
                flag(url, 'nonreciprocal alternates', target)

        for href, hint in page.links:
            parsed = urlsplit(urljoin(url, href))
            if parsed.netloc != 'fellowera.com':
                external += 1
                continue
            target = parsed._replace(query='', fragment='').geturl()
            other = pages.get(target)
            if parsed.path in AUXILIARY and parsed.scheme == 'https':
                if target not in utilities:
                    path = stage / route(target)
                    utilities[target] = Page(path.read_text(encoding='utf-8')) if path.is_file() else None
                other = utilities[target]
                if other and not other.excluded:
                    flag(url, 'utility missing noindex', href)
            elif not other and parsed.scheme == 'https':
                # A sitemap lists indexable HTML, not every local download or translation.
                if re.fullmatch(r'/(?:[a-z0-9-]+/)*[a-zA-Z0-9._-]+\.(?:csv|png|zip|pdf|vtt|mp4|md)', parsed.path):
                    path = stage / parsed.path[1:]
                    if not path.is_file() or not path.stat().st_size:
                        flag(url, 'missing local download', href)
                    else:
                        downloads.add(target)
                    continue
                if target not in unlisted:
                    try:
                        path = stage / route(target)
                    except ValueError:
                        flag(url, 'missing local link target', href)
                        continue
                    unlisted[target] = Page(path.read_text(encoding='utf-8')) if path.is_file() else None
                    if unlisted[target]:
                        if not unlisted[target].excluded:
                            flag(url, 'indexable link target absent from sitemap', href)
                        if unlisted[target].canonical != [target]:
                            flag(url, 'unlisted canonical mismatch', href)
                other = unlisted[target]
            if not other:
                flag(url, 'missing local link target', href)
                continue
            if target in pages:
                edges[url].add(target)
            if parsed.fragment and unquote(parsed.fragment) not in other.ids:
                flag(url, 'missing fragment', href)
            requested = parse_qs(parsed.query, keep_blank_values=True).get('lang')
            # A labelled cross-language link can explicitly choose another
            # locale. Utility and workbench templates otherwise default to English.
            if requested is not None:
                expected = locale(hint or page.lang)
                if parsed.path not in AUXILIARY | {'/latex/'} or expected not in locale_codes or requested != [expected]:
                    flag(url, 'wrong language parameter', href)
            elif hint and hint != search_tag(other.lang):
                if hint == other.lang:
                    hints.append(dict(url=url, href=href, lang=hint, search_tag=search_tag(other.lang)))
                else:
                    flag(url, 'link language mismatch', href)
            if not hint and not requested and page.lang != other.lang:
                flag(url, 'unexpected language change', href)

    reachable = set()
    pending = deque([ROOT])
    while pending:
        here = pending.popleft()
        if here not in reachable and here in pages:
            reachable.add(here)
            pending.extend(edges[here] - reachable)
    for url in sorted(set(pages) - reachable):
        flag(url, 'not reachable through homepage links', url)
    return dict(language_aliases=len(hints), alias_examples=hints[:5], pages=len(pages), reachable=len(reachable), auxiliary=len(utilities),
                downloads=len(downloads), unlisted=sum(p is not None for p in unlisted.values()),
                links=sum(len(page.links) for page in pages.values()), external=external,
                alternates=sum(len(page.alternate) for page in pages.values()), errors=errors)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', type=Path, help='Directory containing sitemap.xml and the staged HTML')
    args = parser.parse_args()
    try:
        report = audit(args.stage)
    except (OSError, ValueError, ElementTree.ParseError) as exc:
        parser.error(str(exc))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    raise SystemExit(1 if report['errors'] else 0)
