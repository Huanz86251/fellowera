"""Rebuild the compile-only Chinese template faces from the pinned originals."""

import hashlib
import subprocess
from pathlib import Path

from fontTools import __version__, subset
from fontTools.ttLib import TTFont


ROOT = Path(__file__).resolve().parent.parent
INPUT = ROOT / '.local/latex-runtime/engines/latex/fonts/noto-cjk-sc-v2'
OUTPUT = ROOT / 'public/engines/latex/fonts/chinese-template-subset-v1'
FACES = (
    ('NotoSerifCJKsc-Regular', '2a2eae2628df83556c54018c41e20fa532c1b862c5256ae8b3f23feb918d12ca',
     'FellowEra Template Song', 'Regular'),
    ('NotoSansCJKsc-Bold', 'b5f0d1a190a7f9b43c310a8850630af12553df32c4c050543f9059732d9b4c0a',
     'FellowEra Template Hei', 'Bold'),
)


def unicode_coverage():
    template_sources = subprocess.check_output(['node', '--input-type=module', '-e', '''
        import { templateProject } from './src/latex/templates.js';
        for (const id of ['zh', 'zh-indexed-report']) console.log(...Object.values(templateProject(id).files));
    '''], cwd=ROOT, encoding='utf-8')
    coverage = set(map(ord, template_sources))
    for first, last in [(0x20, 0x100), (0x2000, 0x2070), (0x3000, 0x3040), (0xFF00, 0xFFF0)]:
        coverage.update(range(first, last))
    for row in range(0xA1, 0xF8):
        for column in range(0xA1, 0xFF):
            try:
                coverage.add(ord(bytes([row, column]).decode('gb2312')))
            except UnicodeDecodeError:
                continue
    return coverage


def rename_face(font, family, style, postscript_name):
    full_name = family + ' ' + style
    names = {1: family, 3: postscript_name + '-1.0', 4: full_name, 6: postscript_name}
    for record in font['name'].names:
        if record.nameID in names:
            record.string = names[record.nameID]
    cff = font['CFF '].cff
    top = cff.topDictIndex[0]
    top.FullName, top.FamilyName = full_name, family
    cff.fontNames[0] = postscript_name
    for index, description in enumerate(top.FDArray):
        description.FontName = postscript_name + '-FD' + str(index)


def main():
    if __version__ != '4.61.1':
        raise SystemExit('Use fontTools 4.61.1 to reproduce the pinned font files.')
    coverage = unicode_coverage()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for original, pin, family, style in FACES:
        source = INPUT / (original + '.otf')
        if hashlib.sha256(source.read_bytes()).hexdigest() != pin:
            raise SystemExit(f'The source font differs from its published pin: {source}')
        options = subset.Options()
        options.canonical_order = True
        options.layout_features = ['*']
        options.name_IDs = ['*']
        options.name_languages = ['*']
        with TTFont(source, recalcTimestamp=False) as font:
            subsetting = subset.Subsetter(options=options)
            subsetting.populate(unicodes=coverage)
            subsetting.subset(font)
            name = family.replace(' ', '') + '-' + style
            rename_face(font, family, style, name)
            target = OUTPUT / (name + '.otf')
            font.save(target)
        body = target.read_bytes()
        print(f'{target.name}\t{len(body)}\t{hashlib.sha256(body).hexdigest()}')


if __name__ == '__main__':
    main()
