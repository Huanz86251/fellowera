"""Compare local Search Console exports without joining unrelated report tables."""
import argparse
import csv
import io
import json
import math
from collections import defaultdict
from datetime import date
from pathlib import Path
import subprocess
from urllib.parse import urlsplit, urlunsplit
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[1]
DIMENSIONS = ('query', 'page', 'country', 'device')
COLUMN_NAMES = {
    'query': ('query', 'top queries', '热门查询', '查询'),
    'page': ('page', 'top pages', '热门网页', '网页'),
    'country': ('country', 'countries', '国家/地区', '国家/地域'),
    'device': ('device', 'devices', '设备'),
    'date': ('date', '日期'),
    'clicks': ('clicks', '点击次数', '点击量'),
    'impressions': ('impressions', '展示次数', '展示量'),
    'position': ('position', 'average position', '排名', '平均排名'),
    'ctr': ('ctr', 'average ctr', '点击率', '平均点击率'),
}
HEADERS = {label: key for key, labels in COLUMN_NAMES.items() for label in labels}


def page_locales():
    """Read the directory and editor URL conventions directly from the site."""
    code = """
      import { toolPages } from './src/app/tool-pages.js';
      import { canonicalToolHref, publicLatexPath, webLocales, latexPackageReportLocales,
        latexPackageReportFilename } from './src/app/web-locales.js';
      const paths = {};
      for (const { id } of webLocales) {
        paths['/' + publicLatexPath(id)] = id;
        for (const tool of [null, ...Object.keys(toolPages)]) paths[canonicalToolHref(tool, id).slice(1)] = id;
      }
      for (const { id } of latexPackageReportLocales) paths['/' + latexPackageReportFilename(id)] = id;
      console.log(JSON.stringify(paths));
    """
    return json.loads(subprocess.check_output(['node', '--input-type=module', '-e', code], cwd=ROOT))


def csv_tables(path):
    if path.is_dir():
        for member in sorted(path.iterdir()):
            if member.is_file() and member.suffix.lower() == '.csv':
                with member.open(encoding='utf-8-sig', newline='') as stream:
                    yield stream
    elif path.suffix.lower() == '.zip':
        with ZipFile(path) as archive:
            for member in archive.infolist():
                if member.filename.lower().endswith('.csv') and not member.filename.startswith('__MACOSX/'):
                    with io.TextIOWrapper(archive.open(member), encoding='utf-8-sig', newline='') as stream:
                        yield stream
    else:
        with path.open(encoding='utf-8-sig', newline='') as stream:
            yield stream


def read_tables(path, dimensions, metadata):
    if path.suffix.lower() == '.json':
        payload = json.loads(path.read_text(encoding='utf-8-sig'))
        if not isinstance(payload, dict) or 'error' in payload:
            raise ValueError('Expected a successful Search Analytics response.')
        metadata['aggregation'] = payload.get('responseAggregationType')
        state = payload.get('metadata')
        if state is None:
            state = {}
        if not isinstance(state, dict):
            raise ValueError('Expected a Search Analytics metadata object.')
        incomplete = state.get('firstIncompleteDate') or state.get('first_incomplete_date')
        if incomplete is not None and not isinstance(incomplete, str):
            raise ValueError('Expected a date string for incomplete Search Console data.')
        if incomplete and date.fromisoformat(incomplete) <= date.fromisoformat(metadata['through']):
            raise ValueError('The declared range includes incomplete Search Console data.')
        if 'rows' not in payload and metadata['aggregation']:
            payload['rows'] = []
        if not isinstance(payload.get('rows'), list):
            raise ValueError('Expected a Search Analytics JSON object with a rows array.')
        names = payload.get('dimensions', dimensions)
        if not isinstance(names, list) or not names or (dimensions and names != dimensions):
            raise ValueError('Specify the exact ordered API request dimensions using --dimensions.')
        if not all(isinstance(name, str) for name in names) or set(names) - {*DIMENSIONS, 'date'} or len(set(names)) != len(names):
            raise ValueError('Unsupported or repeated API dimension.')

        def api_rows():
            for record in payload['rows']:
                if not isinstance(record, dict) or not isinstance(record.get('keys'), list) or len(record['keys']) != len(names):
                    raise ValueError('Each API row must have one key per dimension.')
                yield dict(zip(names, record['keys'])) | {key: record.get(key) for key in ('clicks', 'impressions', 'position')}

        yield names, api_rows()
        return

    for stream in csv_tables(path):
        reader = csv.reader(stream, strict=True)
        raw = [label.strip().lower() for label in next(reader, [])]
        if raw and raw[0] in ('filter', 'filters', '过滤条件', '过滤器'):
            for label, value in reader:
                if label.strip().lower() in ('search type', '搜索类型'):
                    metadata['search_type'] = value.strip().lower()
            continue
        if raw and raw[0] in ('search appearance', '搜索结果呈现方式'):
            continue
        names = [HEADERS.get(label) for label in raw]
        if None in names or len(set(names)) != len(names) or not {'clicks', 'impressions'} <= set(names):
            raise ValueError('Expected a single-period UTF-8 Search Console table with known headers and counts.')
        yield names, (dict(zip(names, row, strict=True)) for row in reader if row)


def count(value):
    if isinstance(value, float) and value.is_integer() and value >= 0:
        return int(value)
    if not str(value).isdecimal():
        raise ValueError('Clicks and impressions must be nonnegative integers.')
    return int(value)


def page_url(value):
    if value is None:
        return None
    url = urlsplit(value)
    if url.scheme not in ('https', 'http') or url.netloc.lower() not in ('fellowera.com', 'tools.fellowera.com'):
        raise ValueError('Expected a FellowEra search result URL.')
    return urlunsplit((url.scheme, url.netloc.lower(), url.path or '/', '', ''))


def metrics(rows):
    clicks = impressions = 0
    weight = 0.0
    known = True
    for row in rows:
        visits, views = count(row['clicks']), count(row['impressions'])
        if visits > views:
            raise ValueError('A row has more clicks than impressions.')
        clicks += visits
        impressions += views
        if row.get('position') in (None, ''):
            if views:
                known = False
        else:
            if isinstance(row['position'], bool) or not isinstance(row['position'], (float, int, str)):
                raise ValueError('Expected a numeric position.')
            position = float(row['position'])
            if position == 0 and views:
                known = False
            elif not math.isfinite(position) or position < 0 or (views and position < 1):
                raise ValueError('Search Console positions must be finite and one-based.')
            weight += position * views
    return {'clicks': clicks, 'impressions': impressions, 'ctr': clicks / impressions if impressions else None,
            'position': weight / impressions if known and impressions else None}


def period(source, dimensions):
    path, first, last = source
    start, end = date.fromisoformat(first), date.fromisoformat(last)
    if end < start:
        raise ValueError('Invalid date range.')
    metadata = {'from': start.isoformat(), 'through': end.isoformat(), 'days': (end - start).days + 1,
                'source': 'api' if Path(path).suffix.lower() == '.json' else 'csv', 'aggregation': None, 'search_type': None}
    groups = {}
    for names, rows in read_tables(Path(path), dimensions, metadata):
        grain = tuple(key for key in DIMENSIONS if key in names)
        if not grain and 'date' not in names:
            raise ValueError('A table needs at least one dimension.')
        if grain in groups:
            raise ValueError('Overlapping exports at the same grain must be supplied separately.')
        buckets = defaultdict(list)
        seen = set()
        for row in rows:
            if 'date' in names and (not isinstance(row['date'], str) or not start <= date.fromisoformat(row['date']) <= end):
                raise ValueError('A data row falls outside the declared period.')
            if any(row.get(k) is not None and not isinstance(row[k], str) for k in DIMENSIONS):
                raise ValueError('Expected string dimensions.')
            key = tuple((row.get(k) or '').strip() or None for k in DIMENSIONS)
            point = (key, row.get('date'))
            if point in seen:
                raise ValueError('A repeated dimension and date combination would duplicate metrics.')
            seen.add(point)
            query, page, country, device = key
            buckets[query, page_url(page), country, device].append(row)
        groups[grain] = {key: metrics(values) for key, values in buckets.items()}
    if not groups:
        raise ValueError('No supported performance table found.')
    return groups, metadata


def compare(current, previous=None, dimensions=None):
    new, interval = period(current, dimensions)
    old, baseline = period(previous, dimensions) if previous else ({}, None)
    if baseline and (baseline['through'] >= interval['from'] or baseline['days'] != interval['days']):
        raise ValueError('Use equal lengths and a previous range ending before the current range.')
    if baseline and any(interval[k] != baseline[k] for k in ('source', 'aggregation', 'search_type')):
        raise ValueError('Both periods must use the same export type, search type and aggregation.')
    routes = page_locales()
    report = {'current': interval, 'previous': baseline, 'tables': []}
    for grain in sorted(new.keys() | old.keys()):
        before, after = old.get(grain, {}), new.get(grain, {})
        output = []
        for key in sorted(before.keys() | after.keys(), key=lambda k: tuple(value or '' for value in k)):
            entry = dict(zip(DIMENSIONS, key))
            page = entry['page']
            entry['page_locale'] = routes.get(urlsplit(page).path) if page else None
            prior, recent = before.get(key), after.get(key)
            delta = None
            if prior and recent and all(entry[k] is not None for k in grain):
                delta = {k: recent[k] - prior[k] if None not in (prior[k], recent[k]) else None for k in recent}
            output.append(entry | {'current': recent, 'previous': prior, 'delta': delta})
        report['tables'].append({'dimensions': list(grain), 'has_current_table': grain in new,
                                 'has_previous_table': grain in old, 'rows': output})
    candidates = defaultdict(set)
    for query, page, country, device in new.get(DIMENSIONS, {}):
        if all((query, page, country, device)) and page.startswith('https://fellowera.com/'):
            locale = routes.get(urlsplit(page).path)
            if locale:
                candidates[query, country, device, locale].add(page)
    report['multiple_page_candidates'] = [
        {'query': query, 'country': country, 'device': device, 'page_locale': locale, 'pages': sorted(pages)}
        for (query, country, device, locale), pages in sorted(candidates.items()) if len(pages) > 1
    ]
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('current', 'previous'):
        parser.add_argument('--' + name, nargs=3, required=name == 'current', metavar=('EXPORT', 'FROM', 'THROUGH'),
                            help='CSV, ZIP, directory or API JSON with inclusive YYYY-MM-DD dates')
    parser.add_argument('--dimensions', help='Ordered API keys, e.g. query,page,country,device,date')
    args = parser.parse_args()
    try:
        dimensions = [key.strip() for key in args.dimensions.split(',')] if args.dimensions else None
        report = compare(args.current, args.previous, dimensions)
        print(json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2))
    except (ValueError, OSError, csv.Error, BadZipFile) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
