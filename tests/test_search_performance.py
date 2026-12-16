"""Synthetic URL and performance rows only. No network or Search Console account."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

SCRIPT = Path(__file__).parents[1] / 'tools/search-performance.py'
SPEC = importlib.util.spec_from_file_location('search_performance', SCRIPT)
search = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(search)
URL = 'https://fellowera.com/jsonl-viewer-en.html'


class SearchPerformance(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def source(self, value, *, before=False, name='report.csv'):
        path = self.root / (('before-' if before else '') + name)
        path.write_text(value, encoding='utf-8-sig')
        return (path, '2026-10-01', '2026-10-02') if before else (path, '2026-10-03', '2026-10-04')

    def api(self, payload, before=False):
        return self.source(json.dumps(payload), before=before, name='report.json')

    def test_ui_tables_never_become_joint_data(self):
        archive = self.root / 'report.zip'
        with ZipFile(archive, 'w') as f:
            f.writestr('Filters.csv', 'Filter,Value\nSearch type,Web')
            f.writestr('Chart.csv', 'Date,Clicks,Impressions,CTR,Position\n2026-10-03,6,60,10%,7')
            for heading, key in [('Top queries', '"one, two"'), ('Top pages', URL), ('Country', 'Canada'), ('Device', 'Mobile')]:
                f.writestr(heading + '.csv', f'{heading},Clicks,Impressions,CTR,Position\n{key},2,20,10%,7')
        report = search.compare((archive, '2026-10-03', '2026-10-04'))
        tables = {tuple(t['dimensions']): t['rows'][0] for t in report['tables']}
        self.assertEqual(len(tables), 5)
        self.assertEqual(tables[()]['current']['clicks'], 6)
        self.assertEqual(tables['query',]['query'], 'one, two')
        self.assertIsNone(tables['query',]['page'])
        self.assertIsNone(tables['page',]['country'])
        self.assertIsNone(tables['device',]['query'])
        self.assertEqual(tables['page',]['page_locale'], 'en')
        self.assertEqual(report['multiple_page_candidates'], [])

    def test_periods_weighted_positions_and_absent_rows(self):
        header = 'Date,Query,Page,Country,Device,Clicks,Impressions,Position\n'
        previous = self.source(header + f'2026-10-01,jsonl,{URL},CAN,MOBILE,1,10,62\n', before=True)
        current = self.source(header + f'2026-10-03,jsonl,{URL},CAN,MOBILE,1,10,49\n'
                              + f'2026-10-04,jsonl,{URL},CAN,MOBILE,4,90,9\n'
                              + f'2026-10-04,pdf,{URL},CAN,MOBILE,0,5,0')
        rows = search.compare(current, previous)['tables'][0]['rows']
        self.assertEqual(rows[0]['current'], {'clicks': 5, 'impressions': 100, 'ctr': 0.05, 'position': 13})
        self.assertEqual(rows[0]['delta']['position'], -49)
        self.assertAlmostEqual(rows[0]['delta']['ctr'], -0.05)
        self.assertIsNone(rows[1]['previous'])
        self.assertIsNone(rows[1]['delta'])
        self.assertIsNone(rows[1]['current']['position'])

    def test_ordered_api_keys_and_missing_query(self):
        payload = {'rows': [{'keys': ['MOBILE', URL, None], 'clicks': 1, 'impressions': 10}]}
        current = self.api(payload)
        with self.assertRaises(ValueError):
            search.compare(current)
        row = search.compare(current, dimensions=['device', 'page', 'query'])['tables'][0]['rows'][0]
        self.assertEqual(row['device'], 'MOBILE')
        self.assertIsNone(row['query'])
        self.assertIsNone(row['country'])
        self.assertIsNone(row['current']['position'])
        self.assertIsNone(row['previous'])

    def test_compatible_empty_and_incompatible_api_aggregations(self):
        current = self.api({'responseAggregationType': 'byPage'})
        before = self.api({'responseAggregationType': 'byProperty'}, before=True)
        self.assertEqual(search.compare(current, dimensions=['page'])['tables'][0]['rows'], [])
        with self.assertRaises(ValueError):
            search.compare(current, before, ['page'])

    def test_canonical_locale_is_not_market_or_suffix_guess(self):
        paths = search.page_locales()
        self.assertEqual(len(set(paths.values())), 30)
        for path, locale in [('/', 'en'), ('/jsonl-viewer.html', 'zh'), ('/jsonl-viewer-zh-hant.html', 'zh-hant'),
                             ('/latex/editor-pt-br.html', 'pt-br'), ('/latex-package-compatibility.html', 'en')]:
            self.assertEqual(paths[path], locale)
        self.assertNotIn('/anything-pt-br.html', paths)

    def test_missing_position_is_not_zero_and_unknown_language_stays_null(self):
        current = self.source('Top pages,Clicks,Impressions,Position\nhttps://fellowera.com/old?a=b,0,2,3\n'
                              'https://fellowera.com/old#anchor,0,8,\n')
        row = search.compare(current)['tables'][0]['rows'][0]
        self.assertIsNone(row['current']['position'])
        self.assertEqual(row['page'], 'https://fellowera.com/old')
        self.assertIsNone(row['page_locale'])

    def test_flags_only_joint_market_device_and_language_matches(self):
        header = 'Query,Page,Country,Device,Clicks,Impressions,Position\n'
        current = self.source(header + ''.join(f'viewer,https://fellowera.com/{page},CAN,{device},2,40,9\n'
                              for page, device in [('jsonl-viewer-en.html', 'MOBILE'), ('json-viewer-en.html', 'MOBILE'),
                                                   ('jsonl-viewer.html', 'MOBILE'), ('csv-viewer-en.html', 'DESKTOP')]))
        matches = search.compare(current)['multiple_page_candidates']
        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0]['pages'], [URL.replace('jsonl-', 'json-'), URL])

    def test_migrated_host_and_http_are_kept_separate_from_current_pages(self):
        header = 'Query,Page,Country,Device,Clicks,Impressions,Position\n'
        current = self.source(header + ''.join(f'viewer,{origin}/jsonl-viewer-en.html,CAN,MOBILE,2,40,9\n'
                              for origin in ['https://fellowera.com', 'https://tools.fellowera.com', 'http://fellowera.com']))
        report = search.compare(current)
        self.assertEqual(len(report['tables'][0]['rows']), 3)
        self.assertEqual(report['multiple_page_candidates'], [])

    def test_directory_overlapping_grain_rejected(self):
        self.source('Top queries,Clicks,Impressions\nexample,2,10')
        self.source('Query,Clicks,Impressions\nexample,2,10', name='copy.csv')
        with self.assertRaises(ValueError):
            search.compare((self.root, '2026-10-03', '2026-10-04'))

    def test_api_integer_valued_doubles_and_incomplete_data(self):
        row = {'keys': ['MOBILE'], 'clicks': 100.0, 'impressions': 1.7090884e7}
        good = self.api({'rows': [row], 'metadata': None})
        item = search.compare(good, dimensions=['device'])['tables'][0]['rows'][0]
        self.assertEqual(item['current']['impressions'], 17090884)
        for value in [True, 1.5, float('inf'), -10.0]:
            with self.assertRaises(ValueError):
                search.compare(self.api({'rows': [row | {'clicks': value}]}), dimensions=['device'])
        with self.assertRaises(ValueError):
            search.compare(self.api({'rows': [row, row]}), dimensions=['device'])
        for meta in [{'firstIncompleteDate': '2026-10-04'}, {'first_incomplete_date': 20261004}, 'invalid']:
            with self.assertRaises(ValueError):
                search.compare(self.api({'rows': [row], 'metadata': meta}), dimensions=['device'])

    def test_unknown_query_has_no_comparison(self):
        row = {'keys': [' ', URL], 'clicks': 1, 'impressions': 5}
        current = self.api({'rows': [row]})
        before = self.api({'rows': [row]}, before=True)
        entry = search.compare(current, before, ['query', 'page'])['tables'][0]['rows'][0]
        self.assertIsNone(entry['query'])
        self.assertIsNone(entry['delta'])

    def test_ui_search_types_must_match(self):
        snapshots = []
        for kind, start, end in [('Web', '2026-10-03', '2026-10-04'), ('Image', '2026-10-01', '2026-10-02')]:
            folder = self.root / kind
            folder.mkdir()
            (folder / 'Filters.csv').write_text('Filter,Value\nSearch type,' + kind)
            (folder / 'Queries.csv').write_text('Top queries,Clicks,Impressions\nviewer,1,5')
            snapshots.append((folder, start, end))
        with self.assertRaises(ValueError):
            search.compare(*snapshots)

    def test_dates_and_unsupported_headers(self):
        for value in ['Date,Clicks,Impressions\n2026-11-01,1,10',
                      'Query,Page,Top keywords,Clicks,Impressions\nviewer,url,data,2,20',
                      'Top queries,Clicks,Impressions\nviewer,1,']:
            with self.assertRaises(ValueError):
                search.compare(self.source(value))
        current = self.source('Top queries,Clicks,Impressions\nviewer,1,5')
        with self.assertRaises(ValueError):
            search.compare(current, current)


if __name__ == '__main__':
    unittest.main()
