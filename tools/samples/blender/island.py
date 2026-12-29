# Builds the plants of the island showcase scene in Blender: four Mediterranean trees and a
# flowering shrub. The shapes come from this script and a fixed seed, and numpy paints the leaves. The
# trees' bark comes from Poly Haven's CC0 scans, except the cypress's, which is painted too.
#
#   blender --background --factory-startup \
#     --python tools/samples/blender/island.py -- <output folder> --raw <folder> [--preview <folder>]
#
# `bun tools/samples/blender/island.ts <folder> --raw <folder>` runs it and optimizes the files for
# the scene. The raw folder holds pine_bark, bark_brown_01 and bark_willow_02, each with its
# color.jpg, normal.jpg and arm.jpg.
#
# It writes two binary glTF files into the output folder, and prints each part's triangles:
#   trees.glb   cypress, stone-pine, olive and holm-oak, each a wood node and a leaves node; the
#               wood has two lower levels of detail (MSFT_lod) of fewer, plainer branches
#   shrubs.glb  oleander, a wood node and a leaves node, its wood with two lower levels the same way
# The leaves are written full. The asset tool's leaf-card step ranks their cards into levels, which
# the engine thins with distance.
# The far cards are not in these files: `island.ts` bakes each plant's octahedral atlases from the
# raw model with the engine's own baker, so the cards light from stored normals and blend the views
# nearest the eye. The card parts themselves are the engine's quads.
# A crown is a group of pads, each the foliage at the end of a branch. Its leaf cards lie on the
# pads' outer surface and face out of it, so the crown's outline is the species' own: the stone
# pine's flat umbrella, the olive's open, broken crown and the holm oak's dense dome. Each card
# shows a cluster of needles, leaves or flowers that its texture's alpha cuts out, so the leaf
# materials are masked and double sided. The wood and the cards carry ambient occlusion and tints
# in their vertex colors, which glTF multiplies into the base color.
#
# Every vertex carries its sway in the second texture coordinates (TEXCOORD_1), as `common.py`
# says: the first is the bend weight, from 0 at the root to 1 at the freest tips, and the second
# is the phase of the branch that the vertex hangs from, from 0 to 1. --preview also renders each
# plant with Cycles, and a lineup of them all at their true sizes, for a quick look without the
# engine.
#
# Blender's axes: z is up, and a model's front faces -y, which glTF's export turns into +z.

import math
import os
import sys

import bpy
import numpy as np
from mathutils import Vector

# The shared module loads from beside this script, and leaves no bytecode cache in the repository.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    Builder, Plant, arguments, branch_phase, cells, close_up, crown_cards, dilate, export, fbm,
    frame_of, half, image, inside, leaf_part, material, needle_atlas, normal_map, occlusion_of, orm, over,
    paint_leaf, paint_line, plant_reach, plant_top, preview, smoothstep, stage, tent, tube, value_noise,
)

SEED = 20261118

# ---------------------------------------------------------------------------------------------
# Painting
# ---------------------------------------------------------------------------------------------


def paint_sprigs(tile, rng, sprigs, leaves, length, width, tone, twig, mottle, gloss):
    """
    Paints a card's sprays from its back to its front: short thin twigs that stand all over a lobed
    disc and point outward, each with `leaves` separate leaves in turn along its sides. Long rows of
    leaves would close into the shape of one broad leaf from afar, so no twig is long. Sky shows between them, and the ends make a ragged outline. Each leaf has its own tone,
    and the front sprays stand brighter than those behind them. Each leaf also turns about its own
    length, so many look narrow, and a few show the dull felt of their lower face.
    """
    turn = rng.random() * 2 * math.pi
    for place, k in enumerate(rng.permutation(sprigs)):
        a = turn + k * 2.39996
        inner = 0.33 * math.sqrt((k + rng.random()) / sprigs) * (1 + 0.16 * math.sin(3 * a + turn))
        foot = np.array([0.5 + inner * math.cos(a), 0.5 + inner * math.sin(a)])
        heading = a + rng.normal(0, 0.7)
        # No leaf may cross the cell's edge, where it would end at a straight cut.
        reach = min(0.47 - 1.15 * length - inner, 0.09 + 0.07 * rng.random())
        curve = rng.normal(0, 0.6)
        front = 0.7 + 0.5 * place / max(sprigs - 1, 1)
        spots = [foot]
        for j in range(leaves):
            step = heading + curve * j / leaves
            spots.append(spots[-1] + np.array([math.cos(step), math.sin(step)]) * reach / leaves)
        for p, q in zip(spots, spots[1:]):
            paint_line(tile, tuple(p), tuple(q), 0.0035, twig)
        for j, (p, q) in enumerate(zip(spots, spots[1:])):
            along = math.atan2(*(q - p)[::-1])
            side = 1 if j % 2 else -1
            angle = along + side * (0.55 + 0.6 * rng.random())
            long = length * (0.7 + 0.45 * rng.random())
            lit = front * (0.55 + 0.75 * rng.random()) * (0.9 + 0.2 * math.sin(angle))
            hue = np.array([1 + 0.25 * rng.random(), 1.0, 0.85 + 0.2 * rng.random()])
            turned = 0.42 + 0.58 * math.sqrt(rng.random())
            felt = 0.45 if rng.random() < 0.1 else 0.0
            shine = 0.0 if felt else gloss * (0.4 + 0.8 * rng.random())
            paint_leaf(tile, tuple(q), angle, long, width * turned, tone * lit * hue, felt, mottle, 0.85, shine)


def clump_atlas(size, rng, leaves, length, width, tones, twig, gloss, sprigs=0):
    """
    Four clumps of small leaves in a 2 x 2 atlas, as a dense evergreen's foliage looks from a few
    meters away: twigs that fan out from the middle of the bottom edge, and leaves set every way
    around them, thick in the middle and scattered toward a lobed edge, so a card reads as a loose
    tuft of leaves with sky between its outer ones, never as one round sheet.

    With `sprigs`, the leaves stand apart along that many thin twigs, with sky between them. A card
    then reads as many small leaves from near and as loose foliage from afar, never as one broad leaf.
    """
    cell, offsets = cells(size)
    out = np.zeros((size, size, 4), np.float32)
    mottle = fbm(size, size, 8, 8, rng, 4)
    for k, (oy, ox) in enumerate(offsets):
        tile = np.zeros((cell, cell, 4), np.float32)
        for j in range(0 if sprigs else 5):
            a = math.pi / 2 + (j - 2) * 0.45 + rng.normal(0, 0.1)
            paint_line(tile, (0.5, 0.0), (0.5 + 0.35 * math.cos(a), 0.12 + 0.35 * math.sin(a)), 0.007, twig)
        lobes = rng.random(5) * 2 * math.pi
        if sprigs:
            paint_sprigs(tile, rng, sprigs, leaves // sprigs, length, width, np.array(tones[k % len(tones)]), twig,
                         mottle[oy:oy + cell, ox:ox + cell], gloss)
        for j in range(0 if sprigs else leaves):
            # A point in a lobed disc, its edge pulled in and out by a few waves.
            a = rng.random() * 2 * math.pi
            edge = 0.38 + 0.08 * math.cos(3 * a + lobes[0]) + 0.05 * math.cos(5 * a + lobes[1]) + 0.03 * math.cos(7 * a + lobes[2])
            r = edge * min(1.0, abs(rng.normal(0, 0.55)))
            base = (0.5 + r * math.cos(a), 0.52 + r * math.sin(a))
            angle = rng.random() * 2 * math.pi
            reach = length * (0.75 + 0.5 * rng.random())
            tip = (base[0] + math.cos(angle) * reach, base[1] + math.sin(angle) * reach)
            if not (0.04 < tip[0] < 0.96 and 0.04 < tip[1] < 0.96):
                continue
            tone = np.array(tones[k % len(tones)]) * (0.75 + 0.5 * rng.random())
            paint_leaf(tile, base, angle, reach, width, tone, 0.0, mottle[oy:oy + cell, ox:ox + cell], 0.85, gloss * rng.random())
        out[oy:oy + cell, ox:ox + cell] = tile
    return dilate(out)


def cypress_atlas(size, rng):
    """
    A cypress's foliage: four cells of slim plumes that stand up from the bottom edge, each closed by
    short scaly cords that hug it and point up, with a feathery fringe. The plumes stand apart and
    each has its own darkness, so from afar the spire reads as dark upright strokes, never as plates.
    """
    cell, offsets = cells(size)
    out = np.zeros((size, size, 4), np.float32)
    plumes = 27
    for oy, ox in offsets:
        tile = np.zeros((cell, cell, 4), np.float32)
        order = rng.permutation(plumes)
        for n, k in enumerate(order):
            fan = (k + 0.5) / plumes - 0.5
            long = 0.3 + 0.2 * rng.random()
            low = 0.03 + (0.92 - long) * rng.random()
            angle = math.pi / 2 - fan * 0.3 + rng.normal(0, 0.06)
            foot = np.array((0.5 + fan * 0.7 + rng.normal(0, 0.012), low))
            way = np.array((math.cos(angle), math.sin(angle)))
            tone = np.array((0.23, 0.32, 0.165)) * (0.45 + 0.35 * n / (plumes - 1) + 0.55 * rng.random() ** 2)
            half = 0.022 + 0.009 * rng.random()
            cords = 64
            for j in range(cords):
                t = (j + rng.random()) / cords
                side = 1 if j % 2 else -1
                # The plume is a slim flame: widest a third of the way up, and drawn out to its tip.
                wide = half * math.sin(math.pi * min(1.0, 0.12 + t * 0.95) ** 0.7) ** 0.8
                root = foot + way * long * t
                lean = angle - side * (0.12 + 0.26 * rng.random())
                reach = (0.02 + 1.7 * wide) * (0.8 + 0.6 * rng.random())
                end = np.clip(root + np.array((math.cos(lean), math.sin(lean))) * reach, 0.012, 0.988)
                paint_needle(tile, root, end, 0.0052, reach * rng.normal(0, 0.08), tone * (0.7 + 0.6 * rng.random()))
            paint_needle(tile, foot, foot + way * long, 0.006, 0, tone * 0.9)
        out[oy:oy + cell, ox:ox + cell] = tile
    return out


def olive_atlas(size, rng):
    """
    An olive's shoots: thin twigs that rise from the bottom edge and part, with narrow leaves in
    pairs along each. Most shoots show the leaves' dark upper faces, and a few have turned and show
    the silver below. The shoots stand apart, so the crown's dark inside shows between them.
    """
    cell, offsets = cells(size)
    out = np.zeros((size, size, 4), np.float32)
    mottle = fbm(size, size, 8, 8, rng, 4)
    shoots = 17
    for oy, ox in offsets:
        tile = np.zeros((cell, cell, 4), np.float32)
        spots = mottle[oy:oy + cell, ox:ox + cell]
        silver = set(rng.permutation(shoots)[:3])
        for n, k in enumerate(rng.permutation(shoots)):
            fan = (k + 0.5) / shoots - 0.5
            angle = math.pi / 2 - fan * 1.6 + rng.normal(0, 0.3)
            long = (0.2 + 0.14 * rng.random()) * (1 - 0.25 * abs(fan))
            foot = np.array((0.5 + fan * 0.5, 0.04 + 0.6 * rng.random()))
            curve = rng.normal(0, 0.35) - 0.3 * fan
            lit = 0.55 + 0.35 * n / (shoots - 1) + 0.35 * rng.random()
            tone = np.array((0.235, 0.3, 0.165)) * lit
            pairs = 9
            at_, heading = foot, angle
            for j in range(pairs):
                step = np.array((math.cos(heading), math.sin(heading))) * long / pairs
                ahead = at_ + step
                if not (0.1 < ahead[0] < 0.9 and ahead[1] < 0.9):
                    break
                paint_line(tile, tuple(at_), tuple(ahead), 0.004, [0.3, 0.27, 0.22])
                for side in (-1, 1):
                    felt = 1.0 if rng.random() < (0.7 if k in silver else 0.03) else 0.0
                    leaf = heading + side * (0.32 + 0.4 * rng.random())
                    reach = 0.07 * (0.75 + 0.4 * rng.random()) * (1 - 0.3 * j / pairs)
                    paint_leaf(tile, tuple(ahead), leaf, reach, 0.165 * (0.6 + 0.5 * rng.random()),
                               tone * (0.8 + 0.4 * rng.random()), 0.6 * felt, spots, 0.75, 0.0 if felt else 0.15)
                at_, heading = ahead, heading + curve / pairs
        out[oy:oy + cell, ox:ox + cell] = tile
    return dilate(out)


def flower(tile, center, radius, tilt, turn, rng, px, py, petals):
    """
    One oleander flower on a cell: five broad petals that twist around a pale throat, each lit on
    its leading side so the petals read as tilted, a darker ring where they meet, and the whole
    flower foreshortened by `tilt` toward `turn`, as a flower that faces a little away does.
    """
    cell = tile.shape[0]
    dx, dy = px - center[0], py - center[1]
    # Foreshortening: the flower's axis leans by `tilt` toward the direction `turn`.
    ca, sa = math.cos(turn), math.sin(turn)
    a = (dx * ca + dy * sa) / max(math.cos(tilt), 0.3)
    b = -dx * sa + dy * ca
    rr = np.hypot(a, b) / radius
    theta = np.arctan2(b, a) + rng.random() * 6.3
    twisted = theta - 0.9 * rr
    petal = 0.8 + 0.2 * np.cos(5 * twisted)
    coverage = np.clip((petal - rr) * radius * cell * 0.8 + 0.5, 0, 1)
    hue = np.array(petals) * (0.85 + 0.25 * rng.random())
    light = 0.62 + 0.3 * np.sin(5 * twisted + 0.8) + 0.25 * np.clip(rr, 0, 1)
    over(tile, hue[None, None] * light[..., None], coverage)
    ring = np.clip((0.34 - rr) * radius * cell + 0.5, 0, 1) * np.clip((rr - 0.18) * radius * cell + 0.5, 0, 1)
    over(tile, (hue * 0.6)[None, None] * np.ones((cell, cell, 1)), ring * coverage)
    throat = np.clip((0.18 - rr) * radius * cell + 0.5, 0, 1)
    over(tile, np.array([0.98, 0.88, 0.84])[None, None] * np.ones((cell, cell, 1)), throat)


def oleander_shoot(tile, rng, mottle):
    """
    One leafy shoot up a cell: whorls of three long, narrow leaves stand off the stem, some of them
    drooping and a few missing, with sky between them. Each leaf has a tone of its own and a pale
    midrib, so a card reads as many leaves and never as one broad one.
    """
    whorls = 6
    paint_line(tile, (0.5, 0.0), (0.5, 0.74), 0.01, [0.28, 0.3, 0.18])
    for j in range(whorls):
        t = j / (whorls - 1)
        for side in (-1, 1, 0) if j % 2 else (1, -1, 0):
            if rng.random() < 0.14:
                continue
            foot = (0.5, 0.05 + 0.66 * t + 0.03 * rng.random())
            # The third leaf of a whorl stands toward the viewer, so it shows short.
            lean = side * (1.15 - 0.75 * t + rng.normal(0, 0.2)) + (0 if side else rng.normal(0, 0.5))
            long = (0.44 - 0.12 * t) * (0.8 + 0.4 * rng.random()) * (1 if side else 0.6)
            angle = math.pi / 2 + lean
            tone = np.array([0.17, 0.285, 0.125]) * (0.62 + 0.75 * rng.random())
            paint_leaf(tile, foot, angle, long, 0.068, tone, 0.0, mottle, 0.62, 0.25)
            ends = [(foot[0] + math.cos(angle) * long * u, foot[1] + math.sin(angle) * long * u) for u in (0.04, 0.85)]
            paint_line(tile, *ends, 0.003, [min(1.0, c * 1.9 + 0.05) for c in tone])


def oleander_blades(tile, rng, mottle):
    """Four single leaves side by side, each up its own quarter of the cell, narrow and pale along the midrib."""
    for k in range(4):
        x = (k + 0.5) / 4
        tone = np.array([0.17, 0.285, 0.125]) * (0.8 + 0.16 * k)
        paint_leaf(tile, (x, 0.01), math.pi / 2, 0.97, 0.072, tone, 0.0, mottle, 0.68, 0.3)
        paint_line(tile, (x, 0.01), (x, 0.9), 0.007, [min(1.0, c * 1.8 + 0.05) for c in tone])


def oleander_atlas(size, rng):
    """
    The oleander: a cell of a shoot with whorls of leaves, a cell of four single leaves, and two cells of
    its flower heads, one pink and one pale: cymes of five-petalled flowers that face every way a
    little, among a few leaves, with a cluster of closed buds.
    """
    cell, offsets = cells(size)
    out = np.zeros((size, size, 4), np.float32)
    py, px = np.mgrid[0:cell, 0:cell].astype(np.float32) / cell
    for (oy, ox), paint in zip(offsets, (oleander_shoot, oleander_blades)):
        tile = np.zeros((cell, cell, 4), np.float32)
        paint(tile, rng, value_noise(cell, cell, 16, 16, rng))
        out[oy:oy + cell, ox:ox + cell] = dilate(tile)
    for (oy, ox), petals, closed in zip(offsets[2:], ([0.9, 0.36, 0.52], [0.93, 0.87, 0.84]), ([0.72, 0.24, 0.38], [0.78, 0.66, 0.6])):
        tile = np.zeros((cell, cell, 4), np.float32)
        mottle = value_noise(cell, cell, 16, 16, rng)
        for j in range(7):
            a = j * 2 * math.pi / 7 + rng.random() * 0.4
            paint_leaf(tile, (0.5, 0.5), a, 0.46, 0.075, np.array([0.16, 0.3, 0.11]), 0.0, mottle, 0.5, 0.15)
        heads = []
        for j in range(30):
            r = 0.34 * math.sqrt(rng.random())
            a = rng.random() * 2 * math.pi
            heads.append((0.5 + r * math.cos(a), 0.5 + r * math.sin(a)))
        # The flowers lower in the cell lie under the ones above, as a head seen from its side does.
        for cx, cy in sorted(heads, key=lambda h: -h[1]):
            flower(tile, (cx, cy), 0.058 + 0.026 * rng.random(), 0.65 * rng.random(), rng.random() * 6.3, rng, px, py, petals)
        for j in range(12):
            r = 0.34 + 0.07 * rng.random()
            a = rng.random() * 2 * math.pi
            cx, cy = 0.5 + r * math.cos(a), 0.5 + r * math.sin(a)
            ca, sa = math.cos(a), math.sin(a)
            u = ((px - cx) * ca + (py - cy) * sa) / 0.03
            v = (-(px - cx) * sa + (py - cy) * ca) / 0.016
            bud = np.clip((1 - np.hypot(u, v)) * 0.016 * cell + 0.5, 0, 1)
            shade = (0.8 + 0.25 * np.clip(u, -1, 1))[..., None]
            over(tile, np.array([[closed]]) * shade, bud)
        out[oy:oy + cell, ox:ox + cell] = dilate(tile)
    return out


def bark(w, h, rng):
    """The oleander's bark, which tiles around and along a stem: color, height, and roughness."""
    # Smooth grey-green stems.
    mottle = fbm(h, w, 6, 4, rng, 4)
    height = 0.15 * mottle
    color = np.array([0.36, 0.37, 0.29])[None, None] * (0.85 + 0.3 * mottle[..., None])
    rough = 0.7 + 0.1 * mottle
    return color, height, rough


# ---------------------------------------------------------------------------------------------
# Skeletons and crowns
# ---------------------------------------------------------------------------------------------


# Each scanned bark: its Poly Haven name, the width of bark that one tile shows in meters, how much of
# its own hue it keeps, the linear tint that brings it to its species, and how far it stretches along
# the trunk, which draws its ridges out into long fibers.
SCANNED = {
    'pine': ('pine_bark', 1.5, 0.42, (1.24, 1.12, 1.0), 1),
    'olive': ('bark_brown_01', 0.8, 0.25, (0.95, 0.93, 0.86), 1),
    'holm': ('bark_willow_02', 1.4, 0.6, (1.0, 0.96, 0.9), 1),
    'cypress': ('bark_willow_02', 0.65, 0.45, (1.0, 0.93, 0.84), 3.4),
}
# The width of bark that one tile of a painted bark shows, in meters.
PAINTED_WIDTH = 0.6


# The barks whose scan has pale and dark patches, which would show a break where a limb leaves the trunk.
EVENED = ('holm', 'cypress')


def evened(color):
    """A tiling color picture with its broad pale and dark patches leveled out and its fine grain kept."""
    light = color.mean(2)
    fy, fx = np.meshgrid(np.fft.fftfreq(light.shape[0]), np.fft.fftfreq(light.shape[1]), indexing='ij')
    broad = np.fft.ifft2(np.fft.fft2(light) * np.exp(-(fx ** 2 + fy ** 2) * 2 * (math.pi * 28) ** 2)).real
    return np.clip(color * (light.mean() / np.maximum(broad, 0.02))[..., None], 0, 1).astype(np.float32)


def scanned_bark(kind, raw):
    """A species' bark from its scan: color, normals, and occlusion with roughness."""
    scan, _, hue, tint, _ = SCANNED[kind]

    def read(file):
        image = bpy.data.images.load(os.path.join(raw, scan, file))
        image.colorspace_settings.name = 'Non-Color'
        image.scale(512, 512)
        px = np.empty(512 * 512 * 4, np.float32)
        image.pixels.foreach_get(px)
        bpy.data.images.remove(image)
        return px.reshape(512, 512, 4)

    color = read('color.jpg')
    light = color[..., :3] @ np.array([0.3, 0.59, 0.11], np.float32)
    color[..., :3] = np.clip((color[..., :3] * hue + light[..., None] * (1 - hue)) * np.array(tint, np.float32), 0, 1)
    if kind in EVENED:
        color[..., :3] = evened(color[..., :3])
    packed = read('arm.jpg')
    packed[..., 2] = 0
    return material(
        f'bark-{kind}',
        image(f'bark-{kind}-color', color[..., :3]),
        image(f'bark-{kind}-normal', read('normal.jpg'), 'Non-Color'),
        image(f'bark-{kind}-orm', half(packed), 'Non-Color'),
    )


def path(start, direction, length, r0, r1, steps, rng, wobble=0.1, pull=(0, 0, 0)):
    """A branch's points and radii: `steps` steps along a direction that wobbles and leans toward `pull`."""
    points, radii = [Vector(start)], [r0]
    d = Vector(direction).normalized()
    pull = Vector(pull)
    for i in range(1, steps + 1):
        d = (d + pull * (1 / steps) + Vector(rng.normal(0, wobble, 3)) * 0.35).normalized()
        points.append(points[-1] + d * (length / steps))
        radii.append(r0 + (r1 - r0) * (i / steps) ** 0.8)
    return points, radii


def at(points, t):
    """The point and direction at a share `t` of a path."""
    f = t * (len(points) - 1)
    i = min(int(f), len(points) - 2)
    return points[i].lerp(points[i + 1], f - i), (points[i + 1] - points[i]).normalized()


def outward(az, tilt):
    """A direction at an azimuth, tilted from the vertical by `tilt` radians."""
    return Vector((math.sin(tilt) * math.cos(az), math.sin(tilt) * math.sin(az), math.cos(tilt)))


def joined(plant, lower, close=0.3):
    """
    Grows each trunk's limbs out of it: a limb starts inside the trunk, `lower` meters under the fork,
    and leaves along it, while the trunk narrows and closes to a point among its limbs, over `close`
    meters: the longer, the less a shoulder shows under the fork. The trunk's foot takes rings close together, so its roots curve into the ground.
    """
    trunks = [k for k, branch in enumerate(plant.branches) if branch[2] == 0]
    for trunk, after in zip(trunks, [*trunks[1:], len(plant.branches)]):
        points, radii, _ = plant.branches[trunk]
        way = (points[-1] - points[-2]).normalized()
        for line, thick, level in plant.branches[trunk + 1:after]:
            if level != 1:
                continue
            first = (line[1] - line[0]).normalized()
            start = line[0].copy()
            thick[0] = min(radii[-1] * 0.85, thick[0] * 1.35)
            # The first ring is narrow and lies deep in the trunk, so the limb swells out through the
            # bark rather than start at a collar.
            line[0] = start - way * lower + first * 0.04
            line.insert(1, start - way * lower * 0.3 + first * 0.16)
            line.insert(2, start + first * 0.42 + way * 0.04)
            thick[0:1] = [thick[0] * 0.8, thick[0] * 0.92, thick[0] * 0.86]
        # The trunk narrows from where its limbs part, under the bark that they share.
        radii[-1] *= 0.88
        points.append(points[-1] + way * close)
        radii.append(radii[-1] * 0.3)
        for height in (0.65, 0.32, 0.08):
            k = next(k for k, p in enumerate(points) if p.z > height)
            [a, b] = [points[k - 1], points[k]]
            t = (height - a.z) / (b.z - a.z)
            points.insert(k, a.lerp(b, t))
            radii.insert(k, radii[k - 1] + (radii[k] - radii[k - 1]) * t)


def close_rings(points, radii, step, below):
    """Adds rings to a branch, about `step` meters apart, wherever it runs lower than `below`."""
    i = 0
    while i < len(points) - 1:
        a, b = points[i], points[i + 1]
        parts = max(1, round((b - a).length / step)) if min(a.z, b.z) < below else 1
        for j in range(1, parts):
            t = j / parts
            points.insert(i + j, a.lerp(b, t))
            radii.insert(i + j, 0.0)
        ends = radii[i], radii[i + parts]
        for j in range(1, parts):
            radii[i + j] = ends[0] + (ends[1] - ends[0]) * j / parts
        i += parts


def paint_needle(tile, a, b, width, bend, color):
    """A needle from `a` to `b` that bows aside by `bend`, dark at its foot and pale at its fine point."""
    size = tile.shape[0]
    way = np.array(b) - np.array(a)
    long = max(float(np.hypot(*way)), 1e-6)
    way /= long
    pad = width + abs(bend) + 2 / size
    x0, y0 = (np.maximum(np.minimum(a, b) - pad, 0) * size).astype(int)
    x1, y1 = np.minimum((np.maximum(a, b) + pad) * size + 2, size).astype(int)
    py, px = np.mgrid[y0:y1, x0:x1].astype(np.float32) / size
    s = ((px - a[0]) * way[0] + (py - a[1]) * way[1]) / long
    aside = (py - a[1]) * way[0] - (px - a[0]) * way[1] - bend * 4 * s * (1 - s)
    reach = width * (1 - 0.75 * np.clip(s, 0, 1) ** 2)
    coverage = np.clip((reach - np.abs(aside)) * size + 0.5, 0, 1) * (s > 0) * (s < 1)
    over(tile[y0:y1, x0:x1], np.array(color)[None, None] * (0.6 + 0.65 * np.clip(s, 0, 1))[..., None], coverage)


def rounded(points, radii):
    """Adds a ring halfway along each stretch of a branch, on the curve through its rings, so its bends show no facets."""
    ways = []
    for i in range(len(points)):
        a, b = points[max(i - 1, 0)], points[min(i + 1, len(points) - 1)]
        ways.append((b - a).normalized())
    for i in range(len(points) - 1, 0, -1):
        a, b = points[i - 1], points[i]
        points.insert(i, (a + b) / 2 + (ways[i - 1] - ways[i]) * (b - a).length / 8)
        radii.insert(i, (radii[i - 1] + radii[i]) / 2)


# How many needle strokes one spray of the stone pine's picture holds.
STROKES = 104


def pine_atlas(size, rng):
    """
    A stone pine's needles: four sprays of separate needle strokes that point outward and forward. A
    stroke stands for a few needles that lie together, and is just wide enough to stay a pixel wide
    from a few trunks' distance. No two strokes share a foot, and neighbors differ in tone, since a
    star of needles would close from there into the shape of one lobed leaf.
    """
    out = np.zeros((size, size, 4), np.float32)
    cell, offsets = cells(size)
    for oy, ox in offsets:
        tile = np.zeros((cell, cell, 4), np.float32)
        turn = rng.random() * 2 * math.pi
        for n, k in enumerate(rng.permutation(STROKES)):
            a, r = turn + k * 2.39996 + rng.normal(0, 0.15), 0.4 * math.sqrt((k + 0.5) / STROKES)
            middle = np.array((0.5 + math.cos(a) * r, 0.5 + math.sin(a) * r))
            angle = a + rng.normal(0, 0.42)
            half = np.array((math.cos(angle), math.sin(angle))) * 0.095 * (0.75 + 0.5 * rng.random())
            foot, end = np.clip(middle - half, 0.01, 0.99), np.clip(middle + half, 0.01, 0.99)
            tone = np.array((0.27, 0.41, 0.165)) * (0.45 + 0.35 * n / (STROKES - 1) + 0.6 * rng.random() ** 1.5)
            paint_needle(tile, foot, end, 0.0125, rng.normal(0, 0.012), tone)
        out[oy:oy + cell, ox:ox + cell] = tile
    return out


def stone_pine(rng):
    """
    A stone pine: a tall bare trunk with a slight lean, forking high into bare limbs that fan out
    under one wide umbrella, a closed, flat cloud of needle clumps with a lobed rim. A few dead
    stubs stay on the trunk below the crown, as on a pine that shed its lower branches.
    """
    plant = Plant()
    lean = outward(rng.random() * 2 * math.pi, math.radians(4 + 4 * rng.random()))
    points, radii = path((0, 0, -0.3), lean, 9.0, 0.29, 0.18, 12, rng, 0.09)
    trunk = plant.branch(points, radii, 0)
    fork = points[-1]
    for k in range(3):
        p, d = at(points, 0.35 + 0.35 * rng.random())
        stub = outward(rng.random() * 6.3, math.radians(70 + 15 * rng.random()))
        plant.branch(*path(p, stub, 0.5 + 0.4 * rng.random(), 0.05, 0.03, 2, rng, 0.05), 2)
    # The crown is one flat cloud with a lobed rim, thick in its middle and even below. Limbs fan out under it, and clumps of needles
    # cover it, each at the end of a branch that leaves the nearest limb.
    reach, rise, brim = 5.6, 1.6, fork.z + 1.8
    turn = rng.random() * 2 * math.pi
    rim = lambda az: reach * (1 + 0.1 * math.sin(3 * az + turn) + 0.06 * math.sin(5 * az + 2 * turn))
    dome = lambda x, y, share: Vector((x, y, brim + rise * (1 - share ** 2.4)))
    limbs = []
    for k in range(8):
        az = k * 2 * math.pi / 8 + rng.normal(0, 0.16) + turn
        share = 0.74 if k % 2 else 0.5
        # The limb leaves the leaning trunk's own middle, so no part of it stands out of the bark below.
        start = at(points, 1 - 0.09 * rng.random() - (0.05 if k % 2 else 0))[0]
        out = rim(az) * share
        end = fork + dome(math.cos(az) * out, math.sin(az) * out, share) - Vector((0, 0, fork.z + 0.75))
        # It climbs first and then flattens under the dome.
        way = end - start
        first = (Vector((way.x, way.y, 0)) * 0.75 + Vector((0, 0, way.length * 0.62))).normalized()
        line, thick = [], []
        for i in range(8):
            t = i / 7
            bent = start + first * way.length * 0.55 * t * (1 - t) * 1.4 + way * t ** 1.15
            line.append(bent + Vector(rng.normal(0, 0.05 * math.sin(math.pi * t), 3)))
            thick.append(0.135 + (0.045 - 0.135) * t ** 0.8)
        limbs.append((plant.branch(line, thick, 1), line))
    clumps = 38
    for k in range(clumps):
        az = k * 2.39996 + rng.normal(0, 0.12)
        share = math.sqrt((k + 0.5) / clumps)
        out = rim(az) * share * 0.93
        middle = Vector((fork.x, fork.y, 0)) + dome(math.cos(az) * out, math.sin(az) * out, share) + Vector((0, 0, rng.normal(0, 0.16)))
        size = (1.2 + 0.4 * rng.random()) * (1.08 - 0.2 * share)
        # The branch leaves the limb a way back from the clump, so it runs out and up into it.
        limb, line = min(limbs, key=lambda one: min((p - middle).length for p in one[1][3:]))
        near = min(range(2, len(line)), key=lambda i: (line[i] - middle).length)
        foot = line[max(2, near - 1)]
        way = middle - foot
        sag = Vector((way.x, way.y, 0)) * 0.12 - Vector((0, 0, 0.12 * way.length))
        twig = [foot + way * t + sag * 4 * t * (1 - t) + Vector(rng.normal(0, 0.03, 3)) * (1 if 0 < t < 1 else 0) for t in (0, 0.33, 0.67, 1)]
        plant.pad(middle, (size, size, size * (0.95 - 0.42 * share + 0.08 * rng.random())), plant.branch(twig, [0.055, 0.042, 0.03, 0.018], 2))
    joined(plant, 0.5)
    return plant


def olive(rng):
    """
    An olive: a short trunk of two or three stems that twist around each other, which part into
    kinked limbs, and an open, broken crown of small leafy pads at their ends.
    """
    plant = Plant()
    stems = 3
    for k in range(stems):
        a0 = k * 2 * math.pi / stems + rng.random() * 0.5
        points, radii = [], []
        for i in range(9):
            t = i / 8
            a = a0 + 2.2 * t
            r = 0.16 + 0.07 * math.sin(t * 7 + k) + 0.06 * t
            points.append(Vector((math.cos(a) * r, math.sin(a) * r, -0.3 + 2.3 * t)))
            radii.append((0.23 - 0.07 * t) * (1 + 0.22 * math.sin(t * 11 + k * 2)))
        stem = plant.branch(points, radii, 0)
        for j in range(2):
            az = a0 + (j - 0.5) * 1.1 + rng.normal(0, 0.2)
            lp, lr = path(points[-1], outward(az, math.radians(28 + 22 * rng.random())), 2.6 + 1.0 * rng.random(), 0.12, 0.05, 5, rng, 0.28,
                          (math.cos(az) * 0.4, math.sin(az) * 0.4, 0.2))
            limb = plant.branch(lp, lr, 1)
            for m in range(3):
                p, d = at(lp, 0.45 + 0.5 * m / 3 + 0.1 * rng.random())
                a = az + (m - 1) * 1.0 + rng.normal(0, 0.3)
                sp, sr = path(p, outward(a, math.radians(35 + 30 * rng.random())), 1.0 + 0.8 * rng.random(), 0.045, 0.018, 3, rng, 0.25, (0, 0, 0.2))
                twig = plant.branch(sp, sr, 2)
                size = 0.85 + 0.45 * rng.random()
                plant.pad(sp[-1] + Vector((0, 0, 0.1)), (size, size, 0.6 + 0.25 * rng.random()), twig)
    # A thinner pad over the middle, so the crown is broken but has no gap down its middle.
    plant.pad((0, 0, 4.4), (1.2, 1.2, 0.8), stem)
    joined(plant, 0.3, 0.2)
    for points, radii, level in plant.branches:
        for _ in range(2 - level):
            rounded(points, radii)
    return plant


def holm_oak(rng):
    """
    A holm oak: a short, stout trunk that parts into a few thick limbs, which show under the
    crown's edge, and a dense, dark dome of rounded sub-domes, one at each limb's and twig's end.
    """
    plant = Plant()
    lean = outward(rng.random() * 2 * math.pi, math.radians(4))
    points, radii = path((0, 0, -0.3), lean, 2.3, 0.5, 0.34, 4, rng, 0.06)
    trunk = plant.branch(points, radii, 0)
    top = points[-1]
    limbs = 5
    for k in range(limbs):
        az = k * 2 * math.pi / limbs + rng.random() * 0.6
        lp, lr = path(top, outward(az, math.radians(34 + 14 * rng.random())), 3.9 + 0.8 * rng.random(), 0.27, 0.08, 6, rng, 0.12, (0, 0, 0.6))
        limb = plant.branch(lp, lr, 1)
        plant.pad(lp[-1] + Vector((0, 0, 0.5)), (2.2, 2.2, 1.9), limb)
        for j in range(2):
            p, d = at(lp, 0.55 + 0.3 * j + 0.1 * rng.random())
            a = az + (j - 0.5) * 1.4 + rng.normal(0, 0.2)
            sp, sr = path(p, outward(a, math.radians(35 + 20 * rng.random())), 1.4 + 0.6 * rng.random(), 0.07, 0.03, 3, rng, 0.1)
            twig = plant.branch(sp, sr, 2)
            size = 1.7 + 0.4 * rng.random()
            plant.pad(sp[-1] + Vector((0, 0, 0.2)), (size, size, size * 0.9), twig)
    plant.pad(top + Vector((0, 0, 5.8)), (2.6, 2.6, 2.2), trunk)
    plant.pad(top + Vector((0, 0, 3.9)), (3.0, 3.0, 1.9), trunk)
    joined(plant, 0.75, 0.8)
    # A limb starts thin in the trunk's middle and swells on its way out, each at a height of its own,
    # so the limbs leave no collar and no level line in the bark.
    for line, radii, level in plant.branches:
        if level == 1:
            radii[0], radii[1] = 0.05, 0.15 + 0.05 * rng.random()
            line[1] = line[1] + Vector((0, 0, 0.4 * rng.random() - 0.22))
    # Roots of unequal strength leave the foot low on the trunk, wander a little and dive into the soil.
    turn = rng.random() * 2 * math.pi
    for k in range(5):
        az = turn + k * 2 * math.pi / 5 + rng.normal(0, 0.24)
        strong = 0.55 + 0.45 * rng.random()
        line, thick = [], []
        for t in (0, 0.2, 0.4, 0.6, 0.8, 1):
            out = 0.16 + (0.55 + 0.6 * strong) * t
            bend = az + 0.45 * (rng.random() - 0.5) * t
            line.append(Vector((math.cos(bend) * out, math.sin(bend) * out, 0.95 * strong * (1 - t) ** 3 - 0.02 - 0.24 * t)))
            thick.append(0.31 * strong * (1 - 0.72 * t ** 0.8) * (0.4 if t == 0 else 1))
        plant.branch(line, thick, 1)
    for points, radii, level in plant.branches:
        if level < 2:
            close_rings(points, radii, 0.17, 3.4)
    return plant


def cypress(rng):
    """
    A Mediterranean cypress: a short bare trunk that runs on hidden up the middle of a tall, narrow
    column of foliage. Whorls of short limbs at each height reach out to the column's outline, which
    is widest across its lower third, narrows to a point over its last quarter and swells and pinches
    a little from whorl to whorl, and loose pads fill the middle, so the spire is dense from any side.
    """
    plant = Plant()
    base, top = 0.4, 12.7
    lean = outward(rng.random() * 2 * math.pi, math.radians(1.5 + 2 * rng.random()))
    points, radii = path((0, 0, -0.3), lean, 13.0, 0.30, 0.045, 14, rng, 0.012)
    trunk = plant.branch(points, radii, 0)

    def spread(t):
        """The column's radius at a share `t` of the foliage's height, widest across its lower third."""
        return 0.74 * math.sin(min(1.0, t * 1.12 + 0.1) * math.pi) ** 0.62 * (1 - t * 0.35)

    def point(t):
        """What is left of a pad's size at a share `t` of the foliage's height, as the spire closes."""
        return 1 - 0.72 * float(smoothstep(0.7, 1.0, t))

    def axle(z):
        """The trunk's point at a height `z`."""
        return at(points, min(1.0, max(0.0, (z + 0.3) / 13.0)))[0]

    tiers = 12
    for k in range(tiers):
        t = (k + 0.5) / tiers
        z = base + (top - base) * t
        middle = axle(z)
        r = spread(t)
        limbs = 3 + (k + 1) % 2
        for j in range(limbs):
            az = j * 2 * math.pi / limbs + k * 2.39996 + rng.normal(0, 0.18)
            out = Vector((math.cos(az), math.sin(az), 0))
            # Each limb leaves at a height of its own between its whorl and the next ones, so no row of
            # foliage rings the column at one height.
            at_t = min(1.0, max(0.5 / tiers, t + 0.95 * (rng.random() - 0.5) / tiers))
            r = spread(at_t)
            foot = axle(base + (top - base) * at_t) + out * 0.05
            size = (0.44 + 0.12 * rng.random()) * point(at_t)
            # The pad's middle stands in from the outline by most of its own reach, so the cards on
            # its far side end at the column's surface and the spire keeps its measured width.
            reach = max(0.0, r - size * (0.55 + 0.15 * rng.random()))
            tip = foot + out * reach
            lift = r * (0.08 + 0.22 * rng.random())
            lp, lr = path(foot, tip - foot + Vector((0, 0, lift)), max(0.12, (tip - foot).length), 0.05, 0.016, 2, rng, 0.06, (0, 0, 0.2))
            limb = plant.branch(lp, lr, 1)
            plant.pad(lp[-1] + Vector((0, 0, 0.18)), (size, size, size * (2 + 0.7 * rng.random())), limb)
        # Loose pads inside the whorl, so the spire shows no gap between its limbs and its middle is
        # filled from every side.
        for j in range(2):
            inner_az = k * 2.39996 + 0.9 + j * 2.6
            filler = middle + Vector((math.cos(inner_az), math.sin(inner_az), 0)) * r * (0.28 + 0.12 * j) + Vector((0, 0, 0.15))
            plant.pad(filler, (0.34 * point(t), 0.34 * point(t), 0.8), trunk)
    # Slim pads that overlap, each narrower than the one below, close the spire to its point.
    for down, wide, tall in ((2.3, 0.42, 0.8), (1.9, 0.4, 0.8), (1.55, 0.36, 0.75), (1.2, 0.32, 0.7), (0.9, 0.28, 0.7), (0.6, 0.24, 0.6), (0.35, 0.2, 0.5), (0.1, 0.16, 0.45)):
        plant.pad(axle(top - down), (wide, wide, tall), trunk)
    return plant

def oleander(rng):
    """
    An oleander: many stems from one clump, from upright in the middle to nearly level at the rim,
    where they arch up. The clump leans out in three loose lobes, and some stems fall short of the
    outline or shoot over it, so the shrub has gaps and no smooth dome.
    """
    plant = Plant()
    stems = 26
    for k in range(stems):
        az = k * 2.39996 + rng.random() * 0.5
        foot = Vector((math.cos(az), math.sin(az), 0)) * 0.3 * math.sqrt(rng.random()) + Vector((0, 0, -0.15))
        tilt = math.radians(70 * (k + 0.5) / stems)
        d = outward(az, tilt)
        # The stem ends about an upright half ellipsoid that swells and shrinks around the clump.
        lobe = 0.9 + 0.17 * math.sin(3 * az + 0.8) + 0.08 * math.sin(5 * az + 2.1)
        length = lobe * (0.76 + 0.42 * rng.random()) / math.sqrt((math.sin(tilt) / 1.12) ** 2 + (math.cos(tilt) / 2.45) ** 2)
        sp, sr = path(foot, d, length, 0.028, 0.01, 2, rng, 0.05, (0, 0, 0.35 * math.sin(tilt)))
        plant.branch(sp, sr, 1)
    return plant


# ---------------------------------------------------------------------------------------------
# Parts
# ---------------------------------------------------------------------------------------------


def crown_shade(plant, p):
    """
    How deep a point of the wood lies in the crown's shade, from 0 in the open to 1. It counts the
    leaves around the point and the leaves over it, which hide the sky less the higher they hang.
    """
    deep = 0.0
    for c, r, _ in plant.pads:
        q = p - c
        around = 1 - float(smoothstep(0.7, 1.6, inside(q, r)))
        roof = 1 - float(smoothstep(0.6, 1.2, math.hypot(q.x / r.x, q.y / r.y)))
        gap = max(0.0, -q.z / r.z)
        deep = max(deep, around, roof * (1 - float(smoothstep(0.6, 3.0, gap))) if q.z < 0 else 0.0)
    return deep


def one_skin(wood, spans, lines, soft):
    """
    Draws the bark of the trunk, its limbs and its roots as one skin. Each vertex moves out to the
    smooth union of them all, so a limb swells out of the fork without a crease, and the bark's light
    turns evenly over the join. A vertex that lies inside another branch stays under that one's bark.
    A limb takes up the trunk's bark where it leaves it: its texture starts at the trunk's own place
    in the picture there, so the grain runs on from one to the other. `spans` holds each branch's
    vertices, with a trunk's before its limbs', `lines` its points, radii and level, and `soft` is the width in meters over
    which two branches melt together.
    """
    segments = []
    for k, (points, radii, _) in enumerate(lines):
        for i in range(len(points) - 1):
            segments.append((k, *points[i], *points[i + 1], radii[i], radii[i + 1]))
    segments = np.array(segments)
    owner = segments[:, 0].astype(int)
    a, ab, r0, r1 = segments[:, 1:4], segments[:, 4:7] - segments[:, 1:4], segments[:, 7], segments[:, 8]
    size = np.maximum((ab ** 2).sum(1), 1e-9)

    def apart(p):
        """Each point's distance to each branch's own bark, less than zero inside it."""
        t = np.clip(((p[:, None] - a) * ab).sum(2) / size, 0, 1)
        d = np.linalg.norm(p[:, None] - a - ab * t[..., None], axis=2) - (r0 + (r1 - r0) * t)
        return np.stack([d[:, owner == k].min(1) for k in range(len(lines))], 1)

    def skin(p):
        d = apart(p)
        least = d.min(1)
        return least - soft * np.log(np.exp(-(d - least[:, None]) / soft).sum(1))

    def slope(p):
        step = 0.012
        return np.stack([skin(p + step * e) - skin(p - step * e) for e in np.eye(3)], 1) / (2 * step)

    trunk = trunk_uv = None
    for k, (first, end) in enumerate(spans):
        p = np.array(wood.positions[first:end])
        others = apart(p)
        others[:, k] = np.inf
        # How far the vertex stands clear of every other branch, from 0 under its bark to 1.
        clear = np.clip(others.min(1) / 0.25 + 1, 0, 1)
        clear = (clear * clear * (3 - 2 * clear))[:, None]
        q = p.copy()
        for _ in range(5):
            way = slope(q)
            q -= way * (skin(q) / np.maximum((way ** 2).sum(1), 0.2))[:, None]
        normal = slope(q)
        normal /= np.maximum(np.linalg.norm(normal, axis=1), 1e-6)[:, None]
        wood.positions[first:end] = [tuple(v) for v in p + (q - p) * clear]
        wood.normals[first:end] = [tuple(v) for v in normal]
        limb = np.array(lines[k][0])
        if lines[k][2] == 0:
            trunk, trunk_uv = np.array(wood.positions[first:end]), np.array(wood.uvs[first:end])
            continue
        if limb[-1][2] < limb[0][2]:
            continue
        # The limb's vertex that comes out through the trunk's bark farthest from the trunk's middle.
        out = limb[-1] - limb[0]
        out[2] = 0
        out /= np.linalg.norm(out)
        seam = np.argmin(np.abs(others.min(1)) * 4 - (p - limb[0]) @ out)
        # The trunk's place in the picture beside that vertex, weighed from the four nearest of its own,
        # which leave out the turn's end where the picture starts again.
        near = np.argsort(np.linalg.norm(trunk - p[seam], axis=1))[:4]
        near = near[np.abs(trunk_uv[near, 0] - trunk_uv[near[0], 0]) < 0.5]
        weight = 1 / (np.linalg.norm(trunk[near] - p[seam], axis=1) + 1e-3)
        start = (trunk_uv[near] * weight[:, None]).sum(0) / weight.sum()
        uvs = np.array(wood.uvs[first:end])
        wood.uvs[first:end] = [tuple(v) for v in uvs + (start - uvs[seam])]


def round_normals(wood):
    """
    A normal for each vertex of the wood, from the faces round its place. A branch's bark closes on
    itself in two columns of vertices, one for each end of the picture, and both take one normal
    here, so the light runs over the join.
    """
    positions = np.array(wood.positions)
    _, place = np.unique(np.round(positions, 5), axis=0, return_inverse=True)
    place = place.reshape(-1)
    faces = np.array(wood.faces)
    # A face's diagonals give its normal, longer for a larger face, so small slivers count for little.
    across = np.cross(positions[faces[:, 2]] - positions[faces[:, 0]], positions[faces[:, 3]] - positions[faces[:, 1]])
    total = np.zeros((place.max() + 1, 3))
    for corner in range(4):
        np.add.at(total, place[faces[:, corner]], across)
    total /= np.maximum(np.linalg.norm(total, axis=1), 1e-9)[:, None]
    return [tuple(n) for n in total[place]]


def wood_part(spec, plant, depth, fewer, thin):
    """The wood: branches down to `depth` levels, `fewer` sides each, every `thin`-th ring kept."""
    wood = Builder()
    top = plant_top(plant)
    reach = plant_reach(plant)
    spans, lines = [], []
    for index, (points, radii, level) in enumerate(plant.branches):
        if level > depth:
            continue
        keep = list(range(0, len(points), thin))
        if keep[-1] != len(points) - 1:
            keep.append(len(points) - 1)
        pts, rad = [points[i] for i in keep], [radii[i] for i in keep]
        if len(pts) < 2:
            continue
        if thin == 1:
            # A blunt tip closes the branch's end.
            pts.append(pts[-1] + (pts[-1] - pts[-2]).normalized() * rad[-1] * 0.7)
            rad.append(rad[-1] * 0.12)
        r = max(rad)
        scan = SCANNED.get(spec['bark'])
        around = max(1, round(2 * math.pi * r / (scan[1] if scan else PAINTED_WIDTH)))
        # A scan's tile is square before its stretch, and a painted one is twice as long as it is wide.
        along = 2 * math.pi * r / around * (scan[4] if scan else 2)

        def wood_color(p, t, level=level):
            # Darker at the foot and deep in the crown.
            ground = smoothstep(-0.1, 1.6 if level == 0 else 1.2, p.z)
            shade = (0.62 + 0.38 * ground) * (0.8 if level >= 2 else 1.0)
            # The crown's leaves keep the sky's light from the limbs that they cover, so a limb darkens
            # on its way into them, as the leaves there do.
            shade *= 1 - CROWN_SHADE * crown_shade(plant, p)
            fresh = float(smoothstep(0.3, 0.62, p.z / top)) if 'fresh' in spec else 0.0
            return tuple(shade * (1 + (c - 1) * fresh) for c in spec.get('fresh', (1, 1, 1)))

        flare = None
        if level == 0 and spec['flare'] > 0:
            phase = index * 1.7
            lift = spec['flare']
            # Roots of unequal strength run down the foot into the ground. Each term repeats a whole
            # number of times round the trunk, so the bark closes on itself.
            flare = lambda z, a, phase=phase, lift=lift: 1 + lift * math.exp(-max(z, -0.3) / 0.38) * (
                0.35 + 0.65 * max(0.0, math.cos(3 * a + phase)) ** 2 * (0.7 + 0.3 * math.sin(a + phase))
            ) + 0.05 * math.sin(3 * a + phase + z * 1.7)
        sides = max(3, spec['sides'][min(level, 2)] - fewer)
        sway_of = lambda p, t, index=index: (
            0.75 * max(0.0, p.z) / top + 0.25 * math.hypot(p.x, p.y) / reach, branch_phase(index))
        first = len(wood.positions)
        tube(wood, pts, rad, sides, (around, max(along, 0.3)), wood_color, flare, sway_of)
        if 'skin' in spec and level < 2:
            spans.append((first, len(wood.positions)))
            lines.append((pts, rad, level))
    wood.normals = round_normals(wood)
    if spans:
        one_skin(wood, spans, lines, spec['skin'])
    return wood


def oleander_places(plant, rng):
    """
    The oleander's cards: leafy shoots off each stem that fill the clump, and at each tip a cyme of four flower heads that face up and out.
    Each is (point, facing, stem, flower).
    """
    places = []
    for index, (points, _, _) in enumerate(plant.branches):
        for k in range(16):
            p, d = at(points, 0.24 + 0.68 * rng.random())
            out = Vector((p.x, p.y, 0.3))
            out = out.normalized() if out.length > 1e-3 else Vector((0, 0, 1))
            aside = Vector((-out.y, out.x, 0)) * rng.normal(0, 0.24)
            places.append((p + out * 0.12 + aside, (out + Vector(rng.normal(0, 0.28, 3))).normalized(), index, False))
        # A cyme at the tip, and on every other stem a second one on a side shoot below it.
        for t, heads in ((1.0, 4), (0.8, 3 if index % 2 else 0)):
            p, d = at(points, t)
            out = Vector((p.x, p.y, 0))
            out = out.normalized() if out.length > 1e-3 else Vector((1, 0, 0))
            p = p + out * (0.0 if t == 1.0 else 0.18)
            for k in range(heads):
                offset = Vector(rng.normal(0, 0.08, 3))
                facing = (out * 0.6 + Vector((0, 0, 1)) + Vector(rng.normal(0, 0.35, 3))).normalized()
                places.append((p + offset + Vector((0, 0, 0.03)), facing, index, True))
    return places


def oleander_whorls(cards, plant, rng):
    """
    The leaves along the oleander's stems, each a narrow blade of its own: three stand around the
    stem at each joint, turned from the three below them, and each arches out and lets its tip hang.
    The joints crowd toward the stem's tip, where the young leaves stand up.
    """
    top = plant_top(plant)
    center = Vector((0, 0, top * 0.4))
    for index, (points, _, _) in enumerate(plant.branches):
        joints = 13
        for k in range(joints):
            share = k / (joints - 1)
            p, d = at(points, 0.2 + 0.79 * share ** 0.8)
            side, up = frame_of(d)
            turn = k * math.pi / 3 + rng.normal(0, 0.2)
            depth = min(1.0, math.hypot(p.x, p.y) / 0.9)
            ao = 0.45 + 0.55 * min(1.0, 0.5 * depth + 0.5 * float(smoothstep(0.0, 1.6, p.z)))
            for j in range(3):
                if rng.random() < 0.1:
                    continue
                a = turn + j * 2 * math.pi / 3 + rng.normal(0, 0.16)
                out = side * math.cos(a) + up * math.sin(a)
                open_ = 1.12 - 0.72 * share ** 2 + rng.normal(0, 0.16)
                long = (0.25 - 0.07 * share) * (0.8 + 0.4 * rng.random())
                across = d.cross(out).normalized()
                q, ids = p.copy(), []
                u0, tone = 0.5 + 0.125 * int(rng.random() * 4), ao * (0.8 + 0.4 * rng.random())
                sway = (max(0.0, p.z) / top, branch_phase(index))
                for row in range(3):
                    way = d * math.cos(open_ + 0.42 * row) + out * math.sin(open_ + 0.42 * row) - Vector((0, 0, 0.12 * row))
                    face = across.cross(way).normalized()
                    face = face if face.dot(d) > 0 else -face
                    from_middle = q - center
                    normal = (face * 0.55 + from_middle.normalized() * 0.45).normalized()
                    for u in (0, 1):
                        ids.append(cards.vertex(
                            q + across * (u - 0.5) * long * 0.27, (u0 + 0.125 * u, 0.5 * row / 2),
                            (tone * 0.95, tone, tone * 0.9), normal, sway))
                    q = q + way.normalized() * long / 2
                for row in (0, 2):
                    cards.face(ids[row], ids[row + 1], ids[row + 3], ids[row + 2])


def oleander_cards(plant, places, rng, flowers):
    """
    The oleander's leaves: single blades along its stems, shoots between them, and flower heads from the atlas's cell
    `flowers` that face up and out.
    """
    cards = Builder()
    oleander_whorls(cards, plant, rng)
    top = plant_top(plant)
    center = Vector((0, 0, top * 0.5))
    for p, n, branch, flower in places:
        if flower:
            facing = n
            along = frame_of(facing)[0]
            size = 0.25 + 0.08 * rng.random()
            cell = flowers
            base = p - along * size * 0.5
            color = (1.0, 1.0, 1.0)
            rise = 0.3
        else:
            _, d = at(plant.branches[branch][0], 0.5)
            facing = n
            along = (d + Vector((0, 0, 0.3)) - facing * d.dot(facing))
            along = along.normalized() if along.length > 1e-3 else frame_of(facing)[0]
            size = 0.38 + 0.14 * rng.random()
            cell = 0
            base = p - along * size * 0.2
            # Darker deep in the clump and near the ground.
            depth = min(1.0, Vector((p.x, p.y, 0)).length / 0.9)
            ao = 0.45 + 0.55 * min(1.0, 0.5 * depth + 0.5 * float(smoothstep(0.0, 1.6, p.z)))
            color = (ao * 0.95, ao, ao * 0.9)
            rise = 0.18
        cu, cv = (cell % 2) * 0.5, (cell // 2) * 0.5
        sway = (max(0.0, p.z) / top, branch_phase(branch))
        tent(cards, base, along, facing, size, (cu, cv, cu + 0.5, cv + 0.5), color, center, sway, rise, 0.8)
    return cards


# The species: their bark, how their cards sit, and their card budget. The engine cuts a leaf picture
# at half opacity in every map level, so each leaf needs a full body and a thin fringe: a loose brush
# of fine lines would average away, and its crossings would stay as thick rays. The cards' own shape and
# turn (card, lift, scatter, centered, cells, fold, bend, tent and tint) are as `leaf_part` says.
#   cards    cards at the full level
#   fresh    the tone that the bark of the upper trunk and the limbs takes, where old plates have shed
#   up       how much more of the cards gather where a pad's surface faces the sky
#   depth    how deep under the pads' surface the cards reach, as a share of a pad's size
#   levels   the species' own lower levels of its wood, where its branches differ from the others'
#   skin     the width in meters over which the limbs and roots melt into the trunk, as `one_skin` says
#   flare    how far the trunk's foot spreads into roots; sides are each level's sides
TREES = {
    'cypress': dict(
        grow=cypress, bark='cypress', cards=2400, card=0.72, tip=0.5, lift=0.02, scatter=0.3, slant=5, centered=0.45,
        cells=(0, 1, 2, 3), fold=0.16, bend=0.55, flare=0.2, sides=(7, 4, 3), tint=(1.0, 1.0, 1.0), brightest=1.0,
        up=0.45, depth=0.55, tent=True, shade=0.42,
        levels=(
            dict(branches=1, sides=2, thin=2, error=0.03),
            dict(branches=1, sides=4, thin=3, error=0.07),
        ),
    ),
    'stone-pine': dict(
        grow=stone_pine, bark='pine', fresh=(1.0, 0.74, 0.5), cards=2800, card=0.98, lift=0.45, scatter=0.25, centered=0.5,
        cells=(0, 1, 2, 3), fold=0.06, bend=0.55, flare=0.5, sides=(13, 8, 4), tint=(1.0, 1.0, 1.0), brightest=1.0, up=0.55,
        shade=0.28, warm=0.2,
    ),
    'olive': dict(
        grow=olive, bark='olive', cards=1400, card=0.85, lift=0.15, scatter=0.45, centered=0.3,
        cells=(0, 1, 2, 3), fold=0.12, bend=0.6, flare=0.5, skin=0.035, sides=(12, 8, 4), tint=(1.0, 1.0, 1.0), brightest=1.0, up=0.5,
        shade=0.24,
    ),
    'holm-oak': dict(
        grow=holm_oak, bark='holm', cards=3700, card=0.78, vary=0.55, brim=0.35, lift=0.1, scatter=0.5, centered=0.5,
        cells=(0, 1, 2, 3), tent=True, fold=0.2, bend=0.85, flare=0.12, skin=0.16, sides=(18, 11, 4), tint=(1.0, 1.0, 1.0), brightest=1.0,
        up=0.5, depth=0.6,
        levels=(
            dict(branches=1, sides=2, thin=2, error=0.03),
            dict(branches=1, sides=6, thin=3, error=0.07),
        ),
    ),
}
SHRUB = dict(bark='stem', sides=(4, 3, 3), flare=0.0)

# The share of its color that wood loses where the crown's leaves close around it. The rest keeps the
# bark brown, so a limb that catches the sun in a gap never looks black.
CROWN_SHADE = 0.62

# The wood's lower levels of detail, from the finest down. Each draws branches up to `branches`
# levels deep with `sides` fewer sides each (three at least) and one ring in `thin`. `error` is the
# level's surface error in meters, which the engine compares with the size of a pixel at the plant's
# distance: on a screen 1,080 pixels high at a 45 degree view, a pixel spans 0.00077 m per meter
# away, so the trees' levels switch about 40 m and 90 m away. The leaves take no levels here: the
# asset tool ranks their cards into levels, and the engine thins them with distance.
TREE_LEVELS = (
    dict(branches=1, sides=2, thin=2, error=0.03),
    dict(branches=1, sides=5, thin=3, error=0.07),
)
# The shrub's levels switch about 15 m and 35 m away, since it stands a fifth as high.
SHRUB_LEVELS = (
    dict(branches=1, sides=1, thin=2, error=0.012),
    dict(branches=1, sides=1, thin=4, error=0.027),
)


def build_tree(name, spec, bark_mat, leaf_mat, rng):
    """A tree's wood and leaves objects, the wood's lower levels, and the tree's skeleton."""
    plant = spec['grow'](rng)
    places = crown_cards(plant, rng, spec['cards'], spec['up'], spec.get('depth', 0.25))
    wood = wood_part(spec, plant, 2, 0, 1)
    leaves = leaf_part(spec, plant, places, rng)
    objects = [wood.build(f'{name}-wood', bark_mat), leaves.build(f'{name}-leaves', leaf_mat)]
    for k, level in enumerate(spec.get('levels', TREE_LEVELS), start=1):
        objects.append(wood_part(spec, plant, level['branches'], level['sides'], level['thin']).build(f'{name}-wood-{k}', bark_mat))
    return objects, plant


def build_oleander(bark_mat, leaf_mat, rng):
    """The oleander's stems and cards, the stems' lower levels, and the shrub's skeleton."""
    plant = oleander(rng)
    places = oleander_places(plant, rng)
    objects = [
        wood_part(SHRUB, plant, 2, 0, 1).build('oleander-wood', bark_mat),
        oleander_cards(plant, places, stream('oleander', 3), 2).build('oleander-leaves', leaf_mat),
        oleander_cards(plant, places, stream('oleander', 3), 3).build('oleander-pale-leaves', leaf_mat),
    ]
    for k, level in enumerate(SHRUB_LEVELS, start=1):
        objects.append(wood_part(SHRUB, plant, level['branches'], level['sides'], level['thin']).build(f'oleander-wood-{k}', bark_mat))
    return objects, plant


def bark_material(kind, rng, strength):
    color, height, rough = bark(256, 512, rng)
    return material(
        f'bark-{kind}',
        image(f'bark-{kind}-color', color),
        image(f'bark-{kind}-normal', half(normal_map(height, strength)), 'Non-Color'),
        image(f'bark-{kind}-orm', half(orm(occlusion_of(height, 12), rough)), 'Non-Color'),
    )


def stream(name, part):
    """The random stream of one part of one plant: its atlas, its bark or its shape."""
    return np.random.default_rng((SEED, part, sum(map(ord, name)), len(name)))


def main():
    out, shots = arguments('island.py')

    atlases = {
        'cypress': lambda rng: cypress_atlas(1024, rng),
        'stone-pine': lambda rng: pine_atlas(1024, rng),
        'olive': lambda rng: olive_atlas(1024, rng),
        # Small oval leaves, 3 to 5 cm long on a card, dark and waxy, many to a spray.
        'holm-oak': lambda rng: clump_atlas(1024, rng, 420, 0.05, 0.52, ([0.145, 0.225, 0.105], [0.16, 0.24, 0.115], [0.13, 0.205, 0.095]), [0.16, 0.13, 0.1], 0.5, 60),
        'oleander': lambda rng: oleander_atlas(1024, rng),
    }
    leaf_mats = {
        name: material(f'{name}-leaves', image(f'{name}-leaves', paint(stream(name, 0))), cutout=True, roughness=0.8 if name == 'holm-oak' else 0.7)
        for name, paint in atlases.items()
    }
    barks = {
        kind: bark_material(kind, stream(f'bark-{kind}', 1), strength)
        for kind, strength in (('stem', 2),)
    }
    raw = os.path.abspath(sys.argv[sys.argv.index('--raw') + 1])
    barks.update({kind: scanned_bark(kind, raw) for kind in SCANNED})

    trees, plants = [], {}
    for name, spec in TREES.items():
        objects, plant = build_tree(name, spec, barks[spec['bark']], leaf_mats[name], stream(name, 2))
        trees += objects
        plants[name] = plant
    shrubs, plants['oleander'] = build_oleander(barks['stem'], leaf_mats['oleander'], stream('oleander', 2))
    report = {}
    report.update(export(
        os.path.join(out, 'trees.glb'), trees, {f'{name}-leaves' for name in TREES},
        [level['error'] for level in TREE_LEVELS],
    ))
    report.update(export(
        os.path.join(out, 'shrubs.glb'), shrubs, {'oleander-leaves', 'oleander-pale-leaves'},
        [level['error'] for level in SHRUB_LEVELS],
    ))
    for name, triangles in sorted(report.items()):
        print(f'ISLAND {name}: {triangles} triangles')
    for name, plant in plants.items():
        print(f'ISLAND {name}: {plant_top(plant):.1f} m high, {2 * plant_reach(plant):.1f} m across')
    for file in ('trees.glb', 'shrubs.glb'):
        print(f'ISLAND {file}: {os.path.getsize(os.path.join(out, file)) / 1e6:.2f} MB')
    if shots:
        names = [*TREES, 'oleander']
        for name in names:
            parts = [bpy.data.objects[f'{name}-wood'], bpy.data.objects[f'{name}-leaves']]
            preview(parts, os.path.join(shots, f'{name}.png'), (0.9, -2.2, 0.35))
            close_up(parts, os.path.join(shots, f'{name}-close.png'))
            # A tall plant's trunk stands below its crown's close view, so a camera at a person's
            # height looks at the foot from a few meters away.
            if name == 'cypress':
                cam, _, _ = stage(parts, (0.45, 0.6, 0.85), (720, 720), 24)
                cam.data.type = 'PERSP'
                cam.data.lens = 50
                goal = Vector((0.0, 0.0, 1.1))
                cam.location = Vector((2.4, -2.4, 1.4))
                cam.rotation_euler = (goal - cam.location).to_track_quat('-Z', 'Y').to_euler()
                bpy.context.scene.render.filepath = os.path.join(shots, 'cypress-trunk.png')
                bpy.ops.render.render(write_still=True)
        lineup(names, os.path.join(shots, 'lineup.png'))


def lineup(names, path):
    """Renders the plants side by side at their true sizes, then puts them back."""
    objects, x = [], 0.0
    for name in names:
        parts = [bpy.data.objects[f'{name}-wood'], bpy.data.objects[f'{name}-leaves']]
        width = max(max(abs(v.co.x) for v in o.data.vertices) for o in parts)
        x += width
        for o in parts:
            o.location.x = x
        x += width + 1.5
        objects += parts
    bpy.context.view_layer.update()
    preview(objects, path, (0.0, -2.9, 0.2), size=(1440, 480))
    for o in objects:
        o.location.x = 0
    bpy.context.view_layer.update()


main()
