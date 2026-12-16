"""Compare two saved FellowEra public robots.txt receipts."""

import argparse
import json
from pathlib import Path
import re


ORIGIN = 'https://fellowera.com'
COMPARISON_ORIGINS = (ORIGIN, 'https://tools.fellowera.com')
MANAGED = 'cloudflare-managed'
DIGEST = re.compile(r'[0-9a-f]{64}')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_robots(path, origin):
    receipt = json.loads(path.read_text(encoding='utf-8'))
    require(isinstance(receipt, dict) and receipt.get('origin') == origin
            and receipt.get('siteUrl') == origin + '/',
            f'{path}: expected a public HTTPS readback for {origin}')
    responses = receipt.get('staticResponses')
    require(isinstance(responses, list), f'{path}: missing static responses')
    robots = [row for row in responses if isinstance(row, dict) and row.get('path') == '/robots.txt']
    require(len(robots) == 1, f'{path}: expected one /robots.txt response')
    row = robots[0]
    require(row.get('status') == 200 and row.get('type') == 'text/plain',
            f'{path}: expected HTTP 200 for text/plain robots.txt')
    digest = row.get('sha256')
    size = row.get('bytes')
    mode = row.get('hostedPolicy')
    require(isinstance(digest, str) and DIGEST.fullmatch(digest)
            and type(size) is int and size > 0, f'{path}: invalid robots.txt bytes or SHA-256')
    require(mode in (None, MANAGED), f'{path}: unknown hosted policy marker')
    if mode == MANAGED:
        staged = row.get('stagedSha256')
        require(isinstance(staged, str) and DIGEST.fullmatch(staged) and staged != digest,
                f'{path}: invalid staged SHA-256 for the managed response')
    else:
        require('stagedSha256' not in row, f'{path}: unexpected staged digest for a stage-only response')
        staged = digest
    return {'receipt': str(path), 'bytes': size, 'sha256': digest,
            'hostedPolicy': mode, 'stagedSha256': staged}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reviewed', type=Path, help='an earlier, operator-reviewed public HTTP receipt')
    parser.add_argument('observed', type=Path, help='the public HTTP receipt to inspect')
    parser.add_argument('--origin', default=ORIGIN, choices=COMPARISON_ORIGINS,
                        help='receipt origin for this offline comparison')
    args = parser.parse_args()
    try:
        baseline = read_robots(args.reviewed, args.origin)
        observed = read_robots(args.observed, args.origin)
    except (OSError, ValueError) as error:
        parser.exit(2, str(error) + '\n')

    same_body = baseline['sha256'] == observed['sha256']
    if same_body and baseline['bytes'] != observed['bytes']:
        parser.exit(2, 'The same response digest has conflicting byte counts.\n')
    same_stage = baseline['stagedSha256'] == observed['stagedSha256']
    same_mode = baseline['hostedPolicy'] == observed['hostedPolicy']
    review = not (same_body and same_stage and same_mode)
    print(json.dumps({
        'origin': args.origin,
        'baseline': baseline,
        'observed': observed,
        'responseBytesChanged': not same_body,
        'stagedBytesChanged': not same_stage,
        'managedPolicyMarkerChanged': not same_mode,
        'hostedPrefixChanged': not same_body if same_stage else None,
        'operatorReviewNeeded': review,
    }, indent=2))
    return int(review)


if __name__ == '__main__':
    raise SystemExit(main())
