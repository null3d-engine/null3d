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
    paint_leaf, paint_line, plant_reach, plant_top, preview, smoothstep, sprig_atlas, stage, tent, tube, value_noise,
)

SEED = 20261118

# ---------------------------------------------------------------------------------------------
# Painting
# ---------------------------------------------------------------------------------------------


def paint_sprigs(tile, rng, sprigs, leaves, length, width, tone, twig, mottle, gloss):
    """
    Paints a card's sprays from its back to its front: thin twigs that part from places near the
    card's middle and end at unequal reaches, each with `leaves` separate leaves in turn along its
    sides. Sky shows between them, and the ends make a ragged outline. Each leaf has its own tone,
    and the front sprays stand brighter than those behind them.
    """
    turn = rng.random() * 2 * math.pi
    for place, k in enumerate(rng.permutation(sprigs)):
        a = turn + k * 2.39996
        inner = 0.16 * math.sqrt(rng.random())
        foot = np.array([0.5 + inner * math.cos(a), 0.5 + inner * math.sin(a)])
        heading = a + rng.normal(0, 0.35)
        # No leaf may cross the cell's edge, where it would end at a straight cut.
        reach = 0.47 - length - inner - 0.24 * rng.random() ** 1.5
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
            paint_leaf(tile, tuple(q), angle, long, width, tone * lit * hue, 0.0, mottle, 0.85, gloss * rng.random())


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
    One leafy shoot up a cell: whorls of narrow leaves stand off the stem, long at the
    foot and short at the tip, with sky between them. Each leaf has a tone of its own and a pale
    midrib, so a card reads as many leaves and never as one broad one.
    """
    whorls = 7
    paint_line(tile, (0.5, 0.0), (0.5, 0.8), 0.012, [0.28, 0.3, 0.18])
    for j in range(whorls):
        t = j / (whorls - 1)
        reach = 0.4 - 0.16 * t
        for k, side in enumerate((-1, 1, 0) if j % 2 else (1, -1, 0)):
            foot = (0.5, 0.04 + 0.7 * t + 0.05 * rng.random())
            # The third leaf of a whorl stands toward the viewer, so it shows short.
            lean = side * (0.86 - 0.42 * t + rng.normal(0, 0.16)) + (0 if side else rng.normal(0, 0.35))
            long = reach * (0.85 + 0.3 * rng.random()) * (1 if side else 0.7)
            angle = math.pi / 2 + lean
            tone = np.array([0.17, 0.285, 0.125]) * (0.62 + 0.75 * rng.random())
            paint_leaf(tile, foot, angle, long, 0.125, tone, 0.0, mottle, 0.5, 0.25)
            for a, b in ((0.05, 0.45), (0.45, 0.85)):
                ends = [(foot[0] + math.cos(angle) * long * u, foot[1] + math.sin(angle) * long * u) for u in (a, b)]
                paint_line(tile, *ends, 0.0035 if a < 0.4 else 0.0022, [min(1.0, c * 1.9 + 0.05) for c in tone])


def oleander_atlas(size, rng):
    """
    The oleander: two cells of long, narrow, dark leaves in whorls along a stem, and two cells of
    its flower heads, one pink and one pale: cymes of five-petalled flowers that face every way a
    little, among a few leaves, with a cluster of closed buds.
    """
    cell, offsets = cells(size)
    out = np.zeros((size, size, 4), np.float32)
    py, px = np.mgrid[0:cell, 0:cell].astype(np.float32) / cell
    for oy, ox in offsets[:2]:
        tile = np.zeros((cell, cell, 4), np.float32)
        oleander_shoot(tile, rng, value_noise(cell, cell, 16, 16, rng))
        out[oy:oy + cell, ox:ox + cell] = dilate(tile)
    for (oy, ox), petals, closed in zip(offsets[2:], ([0.9, 0.36, 0.52], [0.93, 0.87, 0.84]), ([0.72, 0.24, 0.38], [0.78, 0.66, 0.6])):
        tile = np.zeros((cell, cell, 4), np.float32)
        mottle = value_noise(cell, cell, 16, 16, rng)
        for j in range(7):
            a = j * 2 * math.pi / 7 + rng.random() * 0.4
            paint_leaf(tile, (0.5, 0.5), a, 0.44, 0.12, np.array([0.16, 0.3, 0.11]), 0.0, mottle, 0.5, 0.15)
        heads = []
        for j in range(12):
            r = 0.27 * math.sqrt(rng.random())
            a = rng.random() * 2 * math.pi
            heads.append((0.5 + r * math.cos(a), 0.5 + r * math.sin(a)))
        # The flowers lower in the cell lie under the ones above, as a head seen from its side does.
        for cx, cy in sorted(heads, key=lambda h: -h[1]):
            flower(tile, (cx, cy), 0.1 + 0.035 * rng.random(), 0.55 * rng.random(), rng.random() * 6.3, rng, px, py, petals)
        for j in range(7):
            r = 0.3 + 0.08 * rng.random()
            a = rng.random() * 2 * math.pi
            cx, cy = 0.5 + r * math.cos(a), 0.5 + r * math.sin(a)
            ca, sa = math.cos(a), math.sin(a)
            u = ((px - cx) * ca + (py - cy) * sa) / 0.045
            v = (-(px - cx) * sa + (py - cy) * ca) / 0.024
            bud = np.clip((1 - np.hypot(u, v)) * 0.024 * cell + 0.5, 0, 1)
            shade = (0.8 + 0.25 * np.clip(u, -1, 1))[..., None]
            over(tile, np.array([[closed]]) * shade, bud)
        out[oy:oy + cell, ox:ox + cell] = dilate(tile)
    return out


def bark(kind, w, h, rng):
    """Bark that tiles around and along a branch: color, height, and roughness."""
    if kind == 'cypress':
        # Grey-brown bark in long fibrous shreds, parted by furrows that run up the trunk.
        fibre = fbm(h, w, 3, 18, rng, 4)
        ridges = 0.5 + 0.5 * np.sin(np.arange(w)[None, :] / w * np.pi * 2 * 15 + fbm(h, w, 7, 5, rng, 3) * 11)
        furrow = smoothstep(0.6, 0.9, ridges)
        height = 0.5 * fibre - 0.7 * furrow
        color = np.array([0.33, 0.28, 0.22])[None, None] * (0.78 + 0.42 * fibre[..., None]) * (1 - 0.5 * furrow[..., None])
        rough = 0.85 + 0.1 * furrow
    else:
        # The oleander's smooth grey-green stems.
        mottle = fbm(h, w, 6, 4, rng, 4)
        height = 0.15 * mottle
        color = np.array([0.36, 0.37, 0.29])[None, None] * (0.85 + 0.3 * mottle[..., None])
        rough = 0.7 + 0.1 * mottle
    return color, height, rough


# ---------------------------------------------------------------------------------------------
# Skeletons and crowns
# ---------------------------------------------------------------------------------------------


# Each scanned bark: its Poly Haven name, the width of bark that one tile shows in meters, how much of
# its own hue it keeps, and the linear tint that brings it to its species.
SCANNED = {
    'pine': ('pine_bark', 1.5, 0.42, (1.24, 1.12, 1.0)),
    'olive': ('bark_brown_01', 0.8, 0.25, (0.95, 0.93, 0.86)),
    'holm': ('bark_willow_02', 1.4, 0.6, (1.0, 0.96, 0.9)),
}
# The width of bark that one tile of a painted bark shows, in meters.
PAINTED_WIDTH = 0.6


def scanned_bark(kind, raw):
    """A species' bark from its scan: color, normals, and occlusion with roughness."""
    scan, _, hue, tint = SCANNED[kind]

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


def pine_atlas(size, rng):
    """
    A stone pine's needles: three sprays, each of many small tufts at their own depth of tone with sky
    between them, and the twig end of `needle_atlas`. Seen from afar a spray breaks up into its tufts,
    so a crown keeps a fine grain instead of the outline of one large star.
    """
    out = needle_atlas(size, rng)
    cell, offsets = cells(size)
    for oy, ox in offsets[:3]:
        tile = np.zeros((cell, cell, 4), np.float32)
        for k in range(13):
            # The tufts spread evenly over a disk with a ragged rim, the back ones darkest.
            a, r = k * 2.4 + rng.normal(0, 0.25), 0.34 * math.sqrt((k + 0.5) / 13) * (0.85 + 0.35 * rng.random())
            cx, cy = 0.5 + math.cos(a) * r, 0.5 + math.sin(a) * r
            tone = np.array((0.2, 0.33, 0.15)) * (0.62 + 0.6 * rng.random())
            for _ in range(44):
                a = rng.random() * 2 * math.pi
                reach = 0.05 + 0.085 * rng.random()
                end = [min(0.98, max(0.02, c + d * reach)) for c, d in ((cx, math.cos(a)), (cy, math.sin(a)))]
                paint_line(tile, (cx, cy), end, 0.0042, tone * (0.8 + 0.4 * rng.random()))
        out[oy:oy + cell, ox:ox + cell] = tile
    return out


def stone_pine(rng):
    """
    A stone pine: a tall bare trunk with a slight lean, forking high into a few limbs that spread
    out and up, each to a tier of its own, and a wide umbrella of flat needle pads at their ends and
    along their twigs, with sky between the tiers. A few dead stubs stay on the
    trunk below the crown, as on a pine that shed its lower branches.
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
    # How far each limb's tier stands over the crown's middle height, from the lowest at -1 to the
    # highest at 1. Neighbors differ, so the outline breaks from every side.
    tiers = (0.2, -1.0, 0.9, -0.4, 0.6, -0.7, 1.0)
    limbs = len(tiers)
    for k, tier in enumerate(tiers):
        az = k * 2 * math.pi / limbs + rng.random() * 0.7
        # The limb leaves the leaning trunk's own middle, so no part of it stands out of the bark below.
        start = at(points, 1 - (0.5 * rng.random() - 1.0 * min(tier, 0)) / 9.9)[0]
        lp, lr = path(start, outward(az, math.radians(48 - 22 * tier + 8 * rng.random())), 3.6 + 1.0 * rng.random(), 0.13, 0.04, 6, rng, 0.1,
                      (math.cos(az) * 0.9, math.sin(az) * 0.9, -0.2))
        limb = plant.branch(lp, lr, 1)
        plant.pad(lp[-1] + Vector((0, 0, 0.35)), (1.5, 1.5, 0.55), limb)
        for j in range(5):
            p, d = at(lp, 0.45 + 0.5 * j / 5 + 0.1 * rng.random())
            a = az + (-1 if j % 2 else 1) * (0.5 + 0.7 * rng.random())
            sp, sr = path(p, outward(a, math.radians(70 + 12 * rng.random())), 1.0 + 0.9 * rng.random(), 0.05, 0.018, 3, rng, 0.12, (0, 0, 0.25))
            twig = plant.branch(sp, sr, 2)
            plant.pad(sp[-1] + Vector((0, 0, 0.2)), (1.15 + 0.5 * rng.random(), 1.15 + 0.5 * rng.random(), 0.42 + 0.2 * rng.random()), twig)
    # The crown's middle fills too, over the fork, so the umbrella shows no hole from above.
    plant.pad(fork + Vector((0, 0, 3.2)), (1.7, 1.7, 0.6), trunk)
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
    joined(plant, 0.16)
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
    joined(plant, 0.6, 0.8)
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
        return 1.45 * math.sin(min(1.0, t * 1.12 + 0.1) * math.pi) ** 0.62 * (1 - t * 0.35)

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
            foot = middle + out * 0.05
            size = (0.66 + 0.2 * rng.random()) * point(t)
            # The pad's middle stands in from the outline by most of its own reach, so the cards on
            # its far side end at the column's surface and the spire keeps its measured width.
            reach = max(0.0, r - size * (0.55 + 0.15 * rng.random()))
            tip = foot + out * reach
            lift = r * (0.08 + 0.22 * rng.random())
            lp, lr = path(foot, tip - foot + Vector((0, 0, lift)), max(0.12, (tip - foot).length), 0.05, 0.016, 2, rng, 0.06, (0, 0, 0.2))
            limb = plant.branch(lp, lr, 1)
            plant.pad(lp[-1] + Vector((0, 0, 0.18)), (size, size, size * (1.25 + 0.3 * rng.random())), limb)
        # Loose pads inside the whorl, so the spire shows no gap between its limbs and its middle is
        # filled from every side.
        for j in range(2):
            inner_az = k * 2.39996 + 0.9 + j * 2.6
            filler = middle + Vector((math.cos(inner_az), math.sin(inner_az), 0)) * r * (0.28 + 0.12 * j) + Vector((0, 0, 0.15))
            plant.pad(filler, (0.5 * point(t), 0.5 * point(t), 0.75), trunk)
    # A slim pad under a slimmer one closes the spire to its point.
    plant.pad(axle(top - 0.65), (0.4, 0.4, 0.95), trunk)
    plant.pad(axle(top - 0.05), (0.2, 0.2, 0.42), trunk)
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


def wood_part(spec, plant, depth, fewer, thin):
    """The wood: branches down to `depth` levels, `fewer` sides each, every `thin`-th ring kept."""
    wood = Builder()
    top = plant_top(plant)
    reach = plant_reach(plant)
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
        r = rad[0]
        scan = SCANNED.get(spec['bark'])
        around = max(1, round(2 * math.pi * r / (scan[1] if scan else PAINTED_WIDTH)))
        # A scan's tile is square, and a painted one is twice as long as it is wide.
        along = 2 * math.pi * r / around * (1 if scan else 2)

        def wood_color(p, t, level=level):
            # Darker at the foot and deep in the crown.
            ground = smoothstep(-0.1, 1.6 if level == 0 else 1.2, p.z)
            shade = (0.62 + 0.38 * ground) * (0.8 if level >= 2 else 1.0)
            # The crown's leaves keep the sky's light from the limbs that they cover, so a limb darkens
            # on its way into them, as the leaves there do.
            shade *= 1 - CROWN_SHADE * crown_shade(plant, p)
            return (shade, shade, shade)

        flare = None
        if level == 0 and spec['flare'] > 0:
            phase = index * 1.7
            lift = spec['flare']
            # Roots of unequal strength run down the foot into the ground.
            flare = lambda z, a, phase=phase, lift=lift: 1 + lift * math.exp(-max(z, -0.3) / 0.38) * (
                0.35 + 0.65 * max(0.0, math.cos(2.5 * a + phase)) ** 2 * (0.7 + 0.3 * math.sin(a + phase))
            ) + 0.05 * math.sin(3 * a + phase + z * 1.7)
        sides = max(3, spec['sides'][min(level, 2)] - fewer)
        sway_of = lambda p, t, index=index: (
            0.75 * max(0.0, p.z) / top + 0.25 * math.hypot(p.x, p.y) / reach, branch_phase(index))
        tube(wood, pts, rad, sides, (around, max(along, 0.3)), wood_color, flare, sway_of)
    wood.normals = [None] * len(wood.positions)
    return wood


def oleander_places(plant, rng):
    """
    The oleander's cards: leaf whorls from over each stem's bare foot to its tip, more on short side shoots
    that fill the clump, and at each tip a cyme of three flower heads that face up and out.
    Each is (point, facing, stem, flower).
    """
    places = []
    for index, (points, _, _) in enumerate(plant.branches):
        for k in range(11):
            p, d = at(points, 0.17 + 0.8 * k / 11)
            n = Vector((p.x, p.y, 0)).normalized() + Vector(rng.normal(0, 0.3, 3))
            n = (n - d * n.dot(d))
            n = n.normalized() if n.length > 1e-3 else frame_of(d)[0]
            places.append((p, n, index, False))
        for k in range(16):
            p, d = at(points, 0.24 + 0.68 * rng.random())
            out = Vector((p.x, p.y, 0.3))
            out = out.normalized() if out.length > 1e-3 else Vector((0, 0, 1))
            aside = Vector((-out.y, out.x, 0)) * rng.normal(0, 0.24)
            places.append((p + out * 0.12 + aside, (out + Vector(rng.normal(0, 0.28, 3))).normalized(), index, False))
        # A cyme at the tip, and on every other stem a second one on a side shoot below it.
        for t, heads in ((1.0, 3), (0.78, 2 if index % 2 else 0)):
            p, d = at(points, t)
            out = Vector((p.x, p.y, 0))
            out = out.normalized() if out.length > 1e-3 else Vector((1, 0, 0))
            p = p + out * (0.0 if t == 1.0 else 0.18)
            for k in range(heads):
                offset = Vector(rng.normal(0, 0.08, 3))
                facing = (out * 0.6 + Vector((0, 0, 1)) + Vector(rng.normal(0, 0.35, 3))).normalized()
                places.append((p + offset + Vector((0, 0, 0.03)), facing, index, True))
    return places


def oleander_cards(plant, places, rng, flowers):
    """
    The oleander's cards: leaves that run along their stems, and flower heads from the atlas's cell
    `flowers` that face up and out.
    """
    cards = Builder()
    top = plant_top(plant)
    center = Vector((0, 0, top * 0.5))
    for p, n, branch, flower in places:
        if flower:
            facing = n
            along = frame_of(facing)[0]
            size = 0.36 + 0.08 * rng.random()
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
            cell = int(rng.random() * 2)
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


# The species: their bark, how their cards sit, and their card budget. The cards' own shape and
# turn (card, lift, scatter, centered, cells, fold, bend, tent and tint) are as `leaf_part` says.
#   cards    cards at the full level
#   up       how much more of the cards gather where a pad's surface faces the sky
#   depth    how deep under the pads' surface the cards reach, as a share of a pad's size
#   levels   the species' own lower levels of its wood, where its branches differ from the others'
#   flare    how far the trunk's foot spreads into roots; sides are each level's sides
TREES = {
    'cypress': dict(
        grow=cypress, bark='cypress', cards=2400, card=0.85, tip=0.6, lift=0.1, scatter=0.35, centered=0.45,
        cells=(0, 1, 2, 3), fold=0.16, bend=0.55, flare=0.2, sides=(7, 4, 3), tint=(1.0, 1.0, 1.0), brightest=1.0,
        up=0.45, depth=0.55, tent=True, shade=0.55,
        levels=(
            dict(branches=1, sides=2, thin=2, error=0.03),
            dict(branches=1, sides=4, thin=3, error=0.07),
        ),
    ),
    'stone-pine': dict(
        grow=stone_pine, bark='pine', cards=2600, card=0.85, lift=0.45, scatter=0.25, centered=0.5,
        cells=(0, 1, 2, 3), fold=0.06, bend=0.55, flare=0.5, sides=(13, 8, 4), tint=(1.0, 1.0, 1.0), brightest=1.0, up=0.85,
    ),
    'olive': dict(
        grow=olive, bark='olive', cards=900, card=0.95, lift=0.15, scatter=0.45, centered=0.3,
        cells=(0, 1, 2, 3), fold=0.12, bend=0.6, flare=0.5, sides=(10, 7, 4), tint=(1.0, 1.0, 1.0), brightest=1.0, up=0.5,
    ),
    'holm-oak': dict(
        grow=holm_oak, bark='holm', cards=4400, card=0.78, vary=0.4, brim=0.35, lift=0.1, scatter=0.4, centered=0.5,
        cells=(0, 1, 2, 3), tent=True, fold=0.2, bend=0.85, flare=0.75, sides=(15, 9, 4), tint=(1.0, 1.0, 1.0), brightest=1.0,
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
    color, height, rough = bark(kind, 256, 512, rng)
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
        # Fine dark scale-leaves in dense, lobed tufts, so a card reads as a solid mass of foliage
        # with the sky showing only between the tufts' outer leaves. A cypress stands as a vertical
        # column, so its cards catch less of the sun than a broad crown's do; the green is set bright
        # enough that the crown reads green against turf in the engine instead of black.
        'cypress': lambda rng: clump_atlas(1024, rng, 760, 0.045, 0.55, ([0.25, 0.31, 0.185], [0.29, 0.355, 0.22], [0.21, 0.285, 0.17]), [0.2, 0.17, 0.12], 0.45),
        'stone-pine': lambda rng: pine_atlas(1024, rng),
        'olive': lambda rng: sprig_atlas(1024, rng, 170, 0.13, 0.17, ([0.35, 0.41, 0.27], [0.3, 0.37, 0.23]), 0.3, [0.36, 0.33, 0.28], 0.6, (0.35, 0.9), 4),
        # Small oval leaves, 2 to 4 cm on a card, dark and waxy, many to a spray.
        'holm-oak': lambda rng: clump_atlas(1024, rng, 273, 0.062, 0.5, ([0.19, 0.29, 0.14], [0.21, 0.31, 0.15], [0.17, 0.26, 0.12]), [0.16, 0.13, 0.1], 0.2, 21),
        'oleander': lambda rng: oleander_atlas(1024, rng),
    }
    leaf_mats = {
        name: material(f'{name}-leaves', image(f'{name}-leaves', paint(stream(name, 0))), cutout=True, roughness=0.8 if name == 'holm-oak' else 0.7)
        for name, paint in atlases.items()
    }
    barks = {
        kind: bark_material(kind, stream(f'bark-{kind}', 1), strength)
        for kind, strength in (('cypress', 6), ('stem', 2))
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
