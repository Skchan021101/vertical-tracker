#!/usr/bin/env python3
"""Renders a synthetic side-view approach jump (a simple mannequin) as raw
frames on stdout, for end-to-end tests of the tracking pipeline when no real
clip is at hand. Pipe into ffmpeg; see tools/make-synth-clip.sh.

Known truth (tests/helpers/synth.mjs uses the same kinematics):
  penultimate contact 0.600 s (far foot), plant contact 0.720 s (near foot),
  lowest hip 0.780 s, takeoff 0.900 s, landing 1.500 s
  (flight 0.600 s, so jump height g t^2 / 8 = 44.1 cm).
Athlete 178 cm with Winter's segment proportions. Facing right, so the camera
sees the left side.
"""
import math
import sys

from PIL import Image, ImageDraw

W, H, FPS = 960, 540, int(sys.argv[1]) if len(sys.argv) > 1 else 240
DUR = 2.2
K = 1.7            # px per cm
GROUND = 500       # ground line, px
G = 981.0          # cm/s^2
T_OFF, T_LAND = 0.90, 1.50

# Winter (2009) segment lengths as fractions of body height 178 cm.
THIGH, SHANK, ANKLE_H = 0.245 * 178, 0.246 * 178, 0.039 * 178
TORSO, UPPER, FORE = 0.288 * 178, 0.186 * 178, 0.146 * 178
HEAD_R = 11.0
STAND_HIP = THIGH + SHANK + ANKLE_H   # hip height standing, cm


def lerp(a, b, u):
    return a + (b - a) * u


def ease(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3 - 2 * u)


def keyed(t, keys):
    """Piecewise smooth interpolation through (t, value) keys."""
    if t <= keys[0][0]:
        return keys[0][1]
    for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
        if t <= t1:
            return lerp(v0, v1, ease((t - t0) / (t1 - t0)))
    return keys[-1][1]


def hip_x(t):  # cm from left edge
    return keyed(t, [(0, 70), (0.6, 230), (0.78, 250), (0.9, 262), (1.5, 292), (1.8, 300), (2.2, 300)]) if t < T_OFF or t > T_LAND \
        else 262 + (t - T_OFF) / (T_LAND - T_OFF) * 30


def hip_y(t):  # hip height above ground, cm
    if T_OFF <= t <= T_LAND:
        v = G * (T_LAND - T_OFF) / 2
        s = t - T_OFF
        return STAND_HIP + 4 + v * s - G * s * s / 2
    return keyed(t, [(0, STAND_HIP - 6), (0.2, STAND_HIP - 4), (0.4, STAND_HIP - 12), (0.6, STAND_HIP - 18),
                     (0.78, STAND_HIP - 36), (0.9, STAND_HIP + 4), (1.5, STAND_HIP + 4), (1.65, STAND_HIP - 26),
                     (2.0, STAND_HIP - 2), (2.2, STAND_HIP - 2)])


# Foot (ankle) paths: (t, x, lift). Each key ends a segment; lift is the peak
# height of that segment's swing (0 = the foot stays on the ground).
NEAR = [(0, 40, 0), (0.12, 40, 0), (0.35, 175, 18), (0.6, 175, 0), (0.72, 268, 12), (0.9, 268, 0)]
FAR = [(0, 95, 0), (0.2, 95, 0), (0.6, 252, 22), (0.9, 252, 0)]


def foot(t, path, side):
    if T_OFF < t < T_LAND:   # legs hang under the hip in flight
        u = (t - T_OFF) / (T_LAND - T_OFF)
        hx = hip_x(t)
        return hx + (6 if side == 'near' else -4) - 10 * math.sin(math.pi * u), hip_y(t) - (THIGH + SHANK) + 6 + 6 * math.sin(math.pi * u)
    if t >= T_LAND:
        return hip_x(T_LAND) + (8 if side == 'near' else -6), ANKLE_H
    if t <= path[0][0]:
        return path[0][1], ANKLE_H
    for (t0, x0, l0), (t1, x1, l1) in zip(path, path[1:]):
        if t <= t1:
            u = (t - t0) / (t1 - t0)
            return lerp(x0, x1, swing(u)), ANKLE_H + math.sin(math.pi * u) * l1
    return path[-1][1], ANKLE_H


def arm_angle(t):  # degrees from straight down, positive = forward
    swing = 25 * math.sin(2 * math.pi * t / 0.6)
    return keyed(t, [(0, swing), (0.45, 20), (0.62, -70), (0.75, -75), (0.9, 150), (1.2, 165), (1.5, 60),
                     (1.8, 10), (2.2, 5)]) if t > 0.45 else swing


def lean(t):  # trunk lean forward, degrees
    return keyed(t, [(0, 12), (0.6, 18), (0.78, 32), (0.9, 8), (1.5, 5), (1.65, 22), (2.0, 8), (2.2, 6)])


def swing(u):
    """Starts at rest, still moving at foot strike: each touchdown is exact."""
    return 0.7 * u * u * (3 - 2 * u) + 0.3 * u


def reach(hip, ank):
    """A leg can't be longer than thigh + shank: past that the heel lifts and
    the ankle rises toward the hip (up on the toes at takeoff and landing)."""
    L = THIGH + SHANK - 0.01
    dx, dy = ank[0] - hip[0], ank[1] - hip[1]
    d = math.hypot(dx, dy)
    return ank if d <= L else (hip[0] + dx * L / d, hip[1] + dy * L / d)


def px(x, y):
    return x * K, GROUND - y * K


def knee(hip, ank, l1, l2):
    dx, dy = ank[0] - hip[0], ank[1] - hip[1]
    d = math.hypot(dx, dy)
    d = min(d, l1 + l2 - 0.01)
    a = math.atan2(dy, dx)
    off = math.acos(max(-1, min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d))))
    c1 = (hip[0] + l1 * math.cos(a + off), hip[1] + l1 * math.sin(a + off))
    c2 = (hip[0] + l1 * math.cos(a - off), hip[1] + l1 * math.sin(a - off))
    return c1 if c1[0] > c2[0] else c2   # knee points forward (+x)


def capsule(d, a, b, w, fill):
    d.line([a, b], fill=fill, width=int(w))
    r = w / 2
    for p in (a, b):
        d.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=fill)


def frame(t):
    img = Image.new('RGB', (W, H), (122, 128, 120))
    d = ImageDraw.Draw(img)
    d.rectangle([0, GROUND, W, H], fill=(168, 74, 52))           # track
    d.rectangle([0, GROUND + 10, W, GROUND + 14], fill=(235, 235, 235))
    d.rectangle([0, 0, W, 120], fill=(150, 170, 190))              # sky-ish
    hip = (hip_x(t), hip_y(t))
    ln = math.radians(lean(t))
    sho = (hip[0] + TORSO * math.sin(ln), hip[1] + TORSO * math.cos(ln))
    head = (sho[0] + 22 * math.sin(ln * 0.6) + 4, sho[1] + 22 * math.cos(ln * 0.6))
    skin, skin_far = (224, 172, 135), (190, 140, 108)
    shirt, shorts = (40, 90, 180), (25, 25, 30)
    shoe = (240, 240, 240)

    def leg(side, col_skin, col_shorts):
        ank = reach(hip, foot(t, NEAR if side == 'near' else FAR, side))
        k = knee(hip, ank, THIGH, SHANK)
        P = lambda p: px(*p)
        capsule(d, P(hip), P(k), 17 * K, col_shorts)
        capsule(d, P(k), P(ank), 12 * K, col_skin)
        toe = (ank[0] + 20, ank[1] - 6)
        heel = (ank[0] - 5, ank[1] - 7)
        capsule(d, P(heel), P(toe), 7 * K, shoe)

    def arm(sign, col):
        a = math.radians(arm_angle(t) * sign if sign > 0 else -arm_angle(t) * 0.6 + 10)
        elb = (sho[0] + UPPER * math.sin(a), sho[1] - UPPER * math.cos(a))
        a2 = a + math.radians(20)
        wri = (elb[0] + FORE * math.sin(a2), elb[1] - FORE * math.cos(a2))
        capsule(d, px(*sho), px(*elb), 10 * K, shirt if col == skin else (30, 70, 150))
        capsule(d, px(*elb), px(*wri), 8 * K, col)
        hand = (wri[0] + 4 * math.sin(a2), wri[1] - 4 * math.cos(a2))
        capsule(d, px(*wri), px(*hand), 8 * K, col)

    # far side first
    leg('far', skin_far, (15, 15, 18))
    arm(1, skin_far)  # both arms swing together in a jump
    capsule(d, px(*hip), px(*sho), 30 * K, shirt)
    capsule(d, px(*sho), px(head[0], head[1] - 6), 9 * K, skin)  # neck
    hx, hy = px(*head)
    r = HEAD_R * K
    d.ellipse([hx - r, hy - r * 1.1, hx + r, hy + r * 1.1], fill=skin)
    d.chord([hx - r, hy - r * 1.15, hx + r, hy + r * 0.6], 180, 360, fill=(40, 28, 20))  # hair
    d.ellipse([hx + r * 0.45, hy - r * 0.2, hx + r * 0.65, hy], fill=(30, 30, 30))       # eye
    d.polygon([(hx + r * 0.9, hy - r * 0.05), (hx + r * 1.15, hy + r * 0.3), (hx + r * 0.9, hy + r * 0.35)], fill=skin)  # nose
    leg('near', skin, shorts)
    arm(1, skin)
    return img


def main():
    n = int(round(DUR * FPS))
    out = sys.stdout.buffer
    for i in range(n):
        out.write(frame(i / FPS).tobytes())


if __name__ == '__main__':
    main()
