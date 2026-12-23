#!/usr/bin/env python3
"""Draws the synthetic side-view approach jump (a simple mannequin) as raw
frames on stdout, for end-to-end tests of the tracking pipeline when no real
clip is at hand. The poses come from tools/synth-poses.mjs, which takes them
from tests/helpers/synth.mjs, so the clip and the unit tests share one
ground truth. See tools/make-synth-clip.sh.

Known truth: penultimate contact 0.600 s (far foot), plant contact 0.720 s
(near foot), lowest hip 0.780 s, takeoff 0.900 s (toes leave the ground),
landing 1.500 s (toes touch), so the flight is 0.600 s and the jump height
g t^2 / 8 = 44.1 cm. The feet roll up onto the ball before takeoff and land
toes first. Athlete 178 cm with Winter's segment proportions. Facing right,
so the camera sees the left side.

Usage: python3 synth_jump.py poses.json > frames.rgb
"""
import json
import sys

from PIL import Image, ImageDraw

W, H = 960, 540
K = 1.7            # px per cm
GROUND = 500       # ground line, px
HEAD_R = 11.0


def px(p):
    return p[0] * K, GROUND - p[1] * K


def capsule(d, a, b, w, fill):
    d.line([a, b], fill=fill, width=int(w))
    r = w / 2
    for p in (a, b):
        d.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=fill)


def frame(pose):
    img = Image.new('RGB', (W, H), (122, 128, 120))
    d = ImageDraw.Draw(img)
    d.rectangle([0, GROUND, W, H], fill=(168, 74, 52))           # track
    d.rectangle([0, GROUND + 10, W, GROUND + 14], fill=(235, 235, 235))
    d.rectangle([0, 0, W, 120], fill=(150, 170, 190))              # sky-ish
    hip, sho, head = pose['hip'], pose['sho'], pose['head']
    elb, wri = pose['elb'], pose['wri']
    skin, skin_far = (224, 172, 135), (190, 140, 108)
    shirt = (40, 90, 180)
    shoe = (240, 240, 240)

    def leg(side, col_skin, col_shorts):
        L = pose['legs'][side]
        capsule(d, px(hip), px(L['knee']), 17 * K, col_shorts)
        capsule(d, px(L['knee']), px(L['ank']), 12 * K, col_skin)
        # Shoe: heel to ball (the sole that lifts) and ball to toe tip.
        capsule(d, px(L['heel']), px(L['ball']), 7 * K, shoe)
        capsule(d, px(L['ball']), px(L['toe']), 6 * K, shoe)
        capsule(d, px(L['ank']), px(L['heel']), 7 * K, shoe)

    def arm(col, sleeve):
        capsule(d, px(sho), px(elb), 10 * K, sleeve)
        capsule(d, px(elb), px(wri), 8 * K, col)
        dx, dy = wri[0] - elb[0], wri[1] - elb[1]
        n = max(1e-6, (dx * dx + dy * dy) ** 0.5)
        hand = (wri[0] + 4 * dx / n, wri[1] + 4 * dy / n)
        capsule(d, px(wri), px(hand), 8 * K, col)

    # far side first; both arms swing together in a jump
    leg('far', skin_far, (15, 15, 18))
    arm(skin_far, (30, 70, 150))
    capsule(d, px(hip), px(sho), 30 * K, shirt)
    capsule(d, px(sho), px((head[0], head[1] - 6)), 9 * K, skin)  # neck
    hx, hy = px(head)
    r = HEAD_R * K
    d.ellipse([hx - r, hy - r * 1.1, hx + r, hy + r * 1.1], fill=skin)
    d.chord([hx - r, hy - r * 1.15, hx + r, hy + r * 0.6], 180, 360, fill=(40, 28, 20))  # hair
    d.ellipse([hx + r * 0.45, hy - r * 0.2, hx + r * 0.65, hy], fill=(30, 30, 30))       # eye
    d.polygon([(hx + r * 0.9, hy - r * 0.05), (hx + r * 1.15, hy + r * 0.3), (hx + r * 0.9, hy + r * 0.35)], fill=skin)  # nose
    leg('near', skin, (25, 25, 30))
    arm(skin, shirt)
    return img


def main():
    with open(sys.argv[1]) as f:
        poses = json.load(f)
    out = sys.stdout.buffer
    for pose in poses['frames']:
        out.write(frame(pose).tobytes())


if __name__ == '__main__':
    main()
