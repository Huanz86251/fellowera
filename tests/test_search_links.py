"""Exercise the local search link audit with small generated pages."""
import importlib.util
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).parents[1] / 'tools/check-search-links.py'
SPEC = importlib.util.spec_from_file_location('search_links', SCRIPT)
links = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(links)
ROOT = links.ROOT


class SearchLinks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.stage = Path(tmp.name)
        self.inventory = ['', 'fil-ph.html', 'privacy/']
        self.sitemap()
        self.alternates = ''.join(
            f'<link rel="alternate" hreflang="{lang}" href="{ROOT}{route}">'
            for lang, route in [('en', ''), ('tl-PH', 'fil-ph.html'), ('x-default', '')])
        self.page('', 'en', '<a href="./fil-ph.html#pasok" lang="fil-PH" hrefLang="tl-PH">Filipino</a>')
        self.page('fil-ph.html', 'fil-PH', '<p id="pasok"></p><a href="./privacy/" hreflang="en">Privacy</a>')
        self.page('privacy/', 'en', '<a href="https://example.org">External link</a>')

    def sitemap(self):
        items = ''.join(f'<url><loc>{ROOT}{route}</loc></url>' for route in self.inventory)
        (self.stage / 'sitemap.xml').write_text(
            f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{items}</urlset>', encoding='utf-8')

    def page(self, route, lang, body, head=''):
        file = self.stage / links.route(ROOT + route)
        file.parent.mkdir(parents=True, exist_ok=True)
        alternate = '' if route == 'privacy/' else self.alternates
        file.write_text(f'<html lang="{lang}"><head><link rel="canonical" href="{ROOT}{route}">'
                        f'{alternate}{head}</head><body>{body}</body></html>', encoding='utf-8')

    def issues(self):
        return {error['issue'] for error in links.audit(self.stage)['errors']}

    def test_reachable_and_external(self):
        report = links.audit(self.stage)
        self.assertEqual(report['errors'], [])
        self.assertEqual((report['reachable'], report['links'], report['external']), (3, 3, 1))
        self.assertEqual(report['alternates'], 6)

    def test_download_links_are_verified_on_disk(self):
        self.page('privacy/', 'en', '<a href="../example.pdf">Example</a>')
        self.assertEqual(self.issues(), {'missing local download'})
        (self.stage / 'example.pdf').write_bytes(b'')
        self.assertEqual(self.issues(), {'missing local download'})
        (self.stage / 'example.pdf').write_bytes(b'%PDF-1.7')
        report = links.audit(self.stage)
        self.assertEqual((report['downloads'], report['errors']), (1, []))

    def test_nonindexed_pages_must_exist_and_keep_their_canonical_and_fragments(self):
        self.page('privacy/', 'en', '<a href="../converter.html#preview">Preview</a>')
        self.page('converter.html', 'en', '<div id="preview"></div>')
        self.assertEqual(self.issues(), {'indexable link target absent from sitemap'})
        noindex = '<meta name="robots" content="noindex, follow">'
        self.page('converter.html', 'en', '', noindex + '<link rel="canonical" href="/">')
        self.assertEqual(self.issues(), {'unlisted canonical mismatch', 'missing fragment'})
        self.page('converter.html', 'en', '<div id="preview"></div>', noindex)
        self.assertEqual(self.issues(), set())

    def test_english_only_and_partially_translated_guides(self):
        self.inventory.extend(['guide.html', 'support/'])
        self.sitemap()
        self.page('privacy/', 'en', '<a href="../guide.html">Guide</a>')
        self.alternates = ''
        self.page('support/', 'en', 'Contact')
        self.alternates = ''.join(f'<link rel="alternate" hreflang="{code}" href="{ROOT}guide.html">'
                                  for code in ('en', 'x-default'))
        for languages, expected in [('en', set()), ('en fil-ph', {'incomplete alternate family'})]:
            self.page('guide.html', 'en', f'<div id="root" data-index-languages="{languages}"></div>'
                                          '<a href="./support/">Help</a>')
            self.assertEqual(self.issues(), expected)

    def test_html_language_alias_is_informational(self):
        self.page('', 'en', '<a href="fil-ph.html" hrefLang="fil-PH">Filipino</a>')
        report = links.audit(self.stage)
        self.assertEqual(report['errors'], [])
        self.assertEqual(report['language_aliases'], 1)

    def test_missing_fragment_and_duplicate_id(self):
        self.page('fil-ph.html', 'fil-PH', '<p id="other"></p><p id="other"></p>')
        self.assertTrue({'missing fragment', 'duplicate id'} <= self.issues())

    def test_encoded_fragment(self):
        self.page('', 'en', '<a href="fil-ph.html#p%61sok" hreflang="tl-PH">P</a>')
        self.assertEqual(self.issues(), set())

    def test_language_and_target(self):
        self.page('', 'en', '<a href="fil-ph.html">P</a><a href="no.html">Other</a>')
        self.assertEqual(self.issues(), {'unexpected language change', 'missing local link target'})

    def test_recovery_language_override(self):
        (self.stage / 'site-recovery.html').write_text('<meta name="robots" content="noindex">', encoding='utf-8')
        self.page('privacy/', 'en', '<a href="../site-recovery.html?lang=fil-ph" hreflang="tl-PH">Ibalik</a>')
        self.assertEqual(self.issues(), set())
        self.page('privacy/', 'en', '<a href="../site-recovery.html?lang=fil-ph">Recover</a>')
        self.assertEqual(self.issues(), {'wrong language parameter'})

    def test_private_pilot(self):
        self.page('privacy/', 'en', '<a href="../latex-pilot/?view=account&amp;lang=en">Account</a>')
        self.assertEqual(self.issues(), {'missing local link target'})
        pilot = self.stage / 'latex-pilot/index.html'
        pilot.parent.mkdir()
        pilot.write_text('<p>Account</p>', encoding='utf-8')
        self.assertEqual(self.issues(), {'utility missing noindex'})
        pilot.write_text('<meta name="robots" content="noindex">', encoding='utf-8')
        self.assertEqual(self.issues(), set())

    def test_hidden_or_missing_links_are_not_reachable(self):
        self.page('', 'en', '<script>"<a href=fil-ph.html>"</script><template><a href="privacy/">P</a></template>')
        self.assertEqual(self.issues(), {'not reachable through homepage links'})

    def test_canonical_and_robots(self):
        self.page('privacy/', 'en', '', '<link rel="canonical" href="/"><meta name="GOOGLEBOT" content="none">')
        self.assertEqual(self.issues(), {'canonical mismatch', 'excluded from indexing'})

    def test_alternate_language(self):
        self.alternates = self.alternates.replace('tl-PH', 'fr')
        self.page('', 'en', '<a href="fil-ph.html" hreflang="en">Wrong label</a>')
        self.assertTrue({'nonreciprocal alternates', 'alternate language mismatch', 'link language mismatch',
                         'incomplete alternate family'} <= self.issues())

    def test_alternate_absent_and_wrong_default(self):
        self.page('', 'en', '', f'<link rel="alternate" hreflang="x-default" href="{ROOT}missing.html">')
        self.assertTrue({'duplicate hreflang', 'alternate absent from sitemap',
                         'x-default must point to English'} <= self.issues())

    def test_duplicate_and_missing_pages(self):
        self.inventory.extend(['', 'gone.html'])
        self.sitemap()
        self.assertEqual(self.issues(), {'duplicate sitemap entry', 'missing HTML'})

    def test_noncanonical_sitemap_urls(self):
        for url in ['http://fellowera.com/', ROOT + '?lang=en', ROOT + 'p.html#fragment', ROOT + '../']:
            with self.assertRaises(ValueError):
                links.route(url)


if __name__ == '__main__':
    unittest.main()
