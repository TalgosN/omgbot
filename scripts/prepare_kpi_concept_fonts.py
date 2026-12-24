"""Download the existing OMG typography for isolated, offline design previews."""
from io import BytesIO
from pathlib import Path
import re

import requests
from fontTools.ttLib import TTFont


ROOT = Path(__file__).resolve().parents[1] / 'design' / 'kpi-concepts' / 'fonts'


def get(url):
    response = requests.get(url, timeout=30, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    })
    response.raise_for_status()
    return response.content


def main():
    ROOT.mkdir(parents=True, exist_ok=True)
    font = TTFont(BytesIO(get('https://fonts.cdnfonts.com/s/160/Furore.woff')))
    assert set(map(ord, 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ')).issubset(font.getBestCmap())
    font.flavor = 'woff2'
    font.save(ROOT / 'furore.woff2')
    css = get('https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap').decode()
    seen = set()
    for subset, block in re.findall(r'/\* (cyrillic|latin) \*/\s*(@font-face\s*\{[^}]+\})', css):
        if subset in seen:
            continue
        seen.add(subset)
        url = re.search(r'url\(([^)]+)\)', block).group(1)
        content = get(url)
        font = TTFont(BytesIO(content))
        assert 'fvar' in font, 'Expected a real variable font, not synthetic weights'
        if subset == 'cyrillic':
            assert set(map(ord, 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя')).issubset(font.getBestCmap())
        (ROOT / f'montserrat-{subset}.woff2').write_bytes(content)
        print(subset, len(content), [(axis.axisTag, axis.minValue, axis.maxValue) for axis in font['fvar'].axes])
    assert seen == {'cyrillic', 'latin'}
    print('Local WOFF2 fonts prepared; Cyrillic coverage verified.')


if __name__ == '__main__':
    main()
