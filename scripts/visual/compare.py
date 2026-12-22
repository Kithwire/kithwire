#!/usr/bin/env python3
"""Compare stable component PNGs from two captures; never update baselines implicitly."""
import argparse
from pathlib import Path
from PIL import Image, ImageChops

parser = argparse.ArgumentParser()
parser.add_argument('baseline', type=Path)
parser.add_argument('actual', type=Path)
parser.add_argument('--pattern', default='*-states-*.png')
parser.add_argument('--crop-top', type=int, default=0)
parser.add_argument('--crop-bottom', type=int, default=0)
args = parser.parse_args()
if args.crop_top < 0 or args.crop_bottom < 0:
    parser.error('Crop sizes must be non-negative')
files = sorted(args.baseline.glob(args.pattern))
if not files:
    raise SystemExit('No baseline images matched')
failed = []
for path in files:
    other = args.actual / path.name
    if not other.exists():
        failed.append(f'{path.name}: missing')
        continue
    with Image.open(path).convert('RGB') as expected, Image.open(other).convert('RGB') as actual:
        if args.crop_top + args.crop_bottom >= min(expected.height, actual.height):
            failed.append(f'{path.name}: crop removes the entire image')
            continue
        if expected.size == actual.size and (args.crop_top or args.crop_bottom):
            box = (0, args.crop_top, expected.width, expected.height - args.crop_bottom)
            expected, actual = expected.crop(box), actual.crop(box)
        if expected.size != actual.size:
            failed.append(f'{path.name}: size {expected.size} != {actual.size}')
        elif ImageChops.difference(expected, actual).getbbox():
            failed.append(f'{path.name}: pixels changed')
        else:
            print(f'PASS {path.name}')
if failed:
    raise SystemExit('\n'.join(failed))
print(f'{len(files)} images match exactly')
