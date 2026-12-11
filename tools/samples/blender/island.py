# Builds the plants of the island showcase scene in Blender: three Mediterranean trees and a
# flowering shrub. Everything comes from this script and a fixed seed: the shapes, and every
# texture, which numpy paints. Nothing is downloaded.
#
#   blender --background --factory-startup \
#     --python tools/samples/blender/island.py -- <output folder> [--preview <folder>]
#
# `bun tools/samples/blender/island.ts <folder>` runs it and optimizes the files for the scene.
#
# It writes two binary glTF files into the output folder, and prints each part's triangles:
#   trees.glb   stone-pine, olive and holm-oak, each a wood node and a leaves node, with two lower
#               levels of detail (MSFT_lod): fewer, larger leaf cards and fewer, plainer branches
#   shrubs.glb  oleander, a wood node and a leaves node, with two lower levels the same way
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
# plant with Cycles, a lineup of all four at their true sizes, and the same lineup at the farthest
# level of detail, for a quick look without the engine.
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
    Builder, LevelAtlas, Plant, arguments, branch_phase, card_looks, cells, close_up, crown_cards, crown_middle,
    dilate, export, fbm, frame_of, half, image, leaf_cards, leaf_level, material, needle_atlas, normal_map,
    occlusion_of, orm, over, paint_leaf, paint_line, patch_cells, plant_reach, plant_top, preview, smoothstep,
    sprig_atlas, tent, tube, value_noise,
)

SEED = 20261118

# ---------------------------------------------------------------------------------------------
# Painting
# ---------------------------------------------------------------------------------------------


def clump_atlas(size, rng, leaves, length, width, tones, twig, gloss):
    """
    Four clumps of small leaves in a 2 x 2 atlas, as a dense evergreen's foliage looks from a few
    meters away: twigs that fan out from the middle of the bottom edge, and leaves set every way
    around them, thick in the middle and scattered toward a lobed edge, so a card reads as a loose
    tuft of leaves with sky between its outer ones, never as one round sheet.
    """
    cell, offsets = cells(size)
    out = np.zeros((size, size, 4), np.float32)
    mottle = fbm(size, size, 8, 8, rng, 4)
    for k, (oy, ox) in enumerate(offsets):
        tile = np.zeros((cell, cell, 4), np.float32)
        for j in range(5):
            a = math.pi / 2 + (j - 2) * 0.45 + rng.normal(0, 0.1)
            paint_line(tile, (0.5, 0.0), (0.5 + 0.35 * math.cos(a), 0.12 + 0.35 * math.sin(a)), 0.007, twig)
        lobes = rng.random(5) * 2 * math.pi
        for j in range(leaves):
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


def flower(tile, center, radius, tilt, turn, rng, px, py):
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
    pink = np.array([0.9, 0.36, 0.52]) * (0.85 + 0.25 * rng.random())
    light = 0.62 + 0.3 * np.sin(5 * twisted + 0.8) + 0.25 * np.clip(rr, 0, 1)
    over(tile, pink[None, None] * light[..., None], coverage)
    ring = np.clip((0.34 - rr) * radius * cell + 0.5, 0, 1) * np.clip((rr - 0.18) * radius * cell + 0.5, 0, 1)
    over(tile, (pink * 0.6)[None, None] * np.ones((cell, cell, 1)), ring * coverage)
    throat = np.clip((0.18 - rr) * radius * cell + 0.5, 0, 1)
    over(tile, np.array([0.98, 0.88, 0.84])[None, None] * np.ones((cell, cell, 1)), throat)


def oleander_atlas(size, rng):
    """
    The oleander: two cells of long, narrow, dark leaves in whorls along a stem, and two cells of
    its flower heads: cymes of pink five-petalled flowers that face every way a little, among a few
    leaves, with a cluster of closed buds.
    """
    out = sprig_atlas(size, rng, 22, 0.42, 0.12, ([0.16, 0.3, 0.11], [0.17, 0.32, 0.12]), 0.0, [0.28, 0.3, 0.18], 0.5, (0.25, 0.7), 0, 0.15)
    cell, offsets = cells(size)
    py, px = np.mgrid[0:cell, 0:cell].astype(np.float32) / cell
    for k, (oy, ox) in enumerate(offsets[2:]):
        tile = np.zeros((cell, cell, 4), np.float32)
        mottle = value_noise(cell, cell, 16, 16, rng)
        for j in range(7):
            a = j * 2 * math.pi / 7 + rng.random() * 0.4
            paint_leaf(tile, (0.5, 0.5), a, 0.44, 0.12, np.array([0.16, 0.3, 0.11]), 0.0, mottle, 0.5, 0.15)
        heads = []
        for j in range(11 + k):
            r = 0.27 * math.sqrt(rng.random())
            a = rng.random() * 2 * math.pi
            heads.append((0.5 + r * math.cos(a), 0.5 + r * math.sin(a)))
        # The flowers lower in the cell lie under the ones above, as a head seen from its side does.
        for cx, cy in sorted(heads, key=lambda h: -h[1]):
            flower(tile, (cx, cy), 0.1 + 0.035 * rng.random(), 0.55 * rng.random(), rng.random() * 6.3, rng, px, py)
        for j in range(7):
            r = 0.3 + 0.08 * rng.random()
            a = rng.random() * 2 * math.pi
            cx, cy = 0.5 + r * math.cos(a), 0.5 + r * math.sin(a)
            ca, sa = math.cos(a), math.sin(a)
            u = ((px - cx) * ca + (py - cy) * sa) / 0.045
            v = (-(px - cx) * sa + (py - cy) * ca) / 0.024
            bud = np.clip((1 - np.hypot(u, v)) * 0.024 * cell + 0.5, 0, 1)
            shade = (0.8 + 0.25 * np.clip(u, -1, 1))[..., None]
            over(tile, np.array([[[0.72, 0.24, 0.38]]]) * shade, bud)
        out[oy:oy + cell, ox:ox + cell] = dilate(tile)
    return out


def bark(kind, w, h, rng):
    """Bark that tiles around and along a branch: color, height, and roughness."""
    if kind == 'pine':
        # Broad orange-brown plates between dark fissures that run along the trunk.
        plates = fbm(h, w, 10, 6, rng, 4)
        ridges = 1 - np.abs(2 * fbm(h, w, 6, 10, rng, 4) - 1)
        fissure = 1 - smoothstep(0.55, 0.8, ridges)
        height = plates * 0.6 - 0.8 * fissure
        flake = fbm(h, w, 24, 16, rng, 3)
        plate = np.array([0.52, 0.27, 0.15])[None, None] * (0.75 + 0.5 * plates[..., None]) * (0.85 + 0.3 * flake[..., None])
        color = plate * (1 - fissure[..., None]) + np.array([0.17, 0.14, 0.12]) * fissure[..., None]
        rough = 0.8 + 0.15 * fissure
    elif kind == 'olive':
        # Pale grey bark with twisted furrows and patches of lichen.
        twist = np.arange(w)[None, :] / w + np.arange(h)[:, None] / h * 0.6
        ridges = 0.5 + 0.5 * np.sin(twist * np.pi * 2 * 9 + fbm(h, w, 6, 6, rng, 4) * 8)
        furrow = smoothstep(0.65, 0.95, ridges)
        mottle = fbm(h, w, 6, 4, rng, 5)
        height = 0.4 * mottle - 0.6 * furrow
        color = np.array([0.45, 0.43, 0.38])[None, None] * (0.8 + 0.35 * mottle[..., None])
        color = color * (1 - 0.55 * furrow[..., None])
        lichen = smoothstep(0.66, 0.82, fbm(h, w, 8, 6, rng, 4))
        color = color * (1 - 0.5 * lichen[..., None]) + np.array([0.62, 0.64, 0.5]) * 0.5 * lichen[..., None]
        rough = 0.82 + 0.12 * furrow
    elif kind == 'holm':
        # Dark bark broken into small square scales.
        across = 0.5 + 0.5 * np.sin(np.arange(w)[None, :] / w * np.pi * 2 * 14 + fbm(h, w, 8, 8, rng, 3) * 4)
        along = 0.5 + 0.5 * np.sin(np.arange(h)[:, None] / h * np.pi * 2 * 26 + fbm(h, w, 8, 8, rng, 3) * 4)
        cracks = np.maximum(smoothstep(0.82, 0.97, across), smoothstep(0.86, 0.98, along))
        mottle = fbm(h, w, 6, 4, rng, 4)
        height = 0.3 * mottle - 0.7 * cracks
        color = np.array([0.26, 0.22, 0.19])[None, None] * (0.8 + 0.35 * mottle[..., None]) * (1 - 0.6 * cracks[..., None])
        rough = 0.85 + 0.1 * cracks
    elif kind == 'cypress':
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


def stone_pine(rng):
    """
    A stone pine: a tall bare trunk with a slight lean, forking high into a few limbs that spread
    out and up, and a flat, wide umbrella of needle pads at their ends. A few dead stubs stay on the
    trunk below the crown, as on a pine that shed its lower branches.
    """
    plant = Plant()
    lean = outward(rng.random() * 2 * math.pi, math.radians(4 + 4 * rng.random()))
    points, radii = path((0, 0, -0.3), lean, 9.6, 0.36, 0.22, 10, rng, 0.04)
    trunk = plant.branch(points, radii, 0)
    fork = points[-1]
    for k in range(3):
        p, d = at(points, 0.35 + 0.35 * rng.random())
        stub = outward(rng.random() * 6.3, math.radians(70 + 15 * rng.random()))
        plant.branch(*path(p, stub, 0.5 + 0.4 * rng.random(), 0.05, 0.03, 2, rng, 0.05), 2)
    limbs = 5
    for k in range(limbs):
        az = k * 2 * math.pi / limbs + rng.random() * 0.7
        start = fork + Vector((0, 0, -0.6 * rng.random()))
        lp, lr = path(start, outward(az, math.radians(38 + 14 * rng.random())), 3.3 + 0.8 * rng.random(), 0.17, 0.08, 6, rng, 0.06,
                      (math.cos(az) * 0.9, math.sin(az) * 0.9, -0.2))
        limb = plant.branch(lp, lr, 1)
        plant.pad(lp[-1] + Vector((0, 0, 0.45)), (1.7, 1.7, 0.75), limb)
        for j in range(3):
            p, d = at(lp, 0.55 + 0.4 * j / 3 + 0.1 * rng.random())
            a = az + (j - 1) * 0.9 + rng.normal(0, 0.25)
            sp, sr = path(p, outward(a, math.radians(70 + 12 * rng.random())), 1.2 + 0.8 * rng.random(), 0.06, 0.025, 3, rng, 0.08, (0, 0, 0.25))
            twig = plant.branch(sp, sr, 2)
            plant.pad(sp[-1] + Vector((0, 0, 0.3)), (1.6 + 0.5 * rng.random(), 1.6 + 0.5 * rng.random(), 0.6 + 0.15 * rng.random()), twig)
    # The crown's middle fills too, over the fork, so the umbrella shows no hole from above.
    plant.pad(fork + Vector((0, 0, 1.6)), (2.0, 2.0, 0.8), trunk)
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
    return plant


def holm_oak(rng):
    """
    A holm oak: a short, stout trunk that parts into a few thick limbs, which show under the
    crown's edge, and a dense, dark dome of rounded sub-domes, one at each limb's and twig's end.
    """
    plant = Plant()
    lean = outward(rng.random() * 2 * math.pi, math.radians(4))
    points, radii = path((0, 0, -0.3), lean, 2.3, 0.5, 0.36, 4, rng, 0.06)
    trunk = plant.branch(points, radii, 0)
    top = points[-1]
    limbs = 5
    for k in range(limbs):
        az = k * 2 * math.pi / limbs + rng.random() * 0.6
        lp, lr = path(top, outward(az, math.radians(34 + 14 * rng.random())), 3.9 + 0.8 * rng.random(), 0.24, 0.08, 6, rng, 0.12, (0, 0, 0.6))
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
    return plant


def cypress(rng):
    """
    A Mediterranean cypress: a short bare trunk that runs on hidden up the middle of a tall, narrow
    column of foliage. Whorls of short limbs at each height reach out to the column's outline, which
    is widest across its lower third, closes toward the tip and swells and pinches a little from
    whorl to whorl, and loose pads fill the middle, so the spire is dense from any side.
    """
    plant = Plant()
    base, top = 0.4, 12.7
    lean = outward(rng.random() * 2 * math.pi, math.radians(1.5 + 2 * rng.random()))
    points, radii = path((0, 0, -0.3), lean, 13.0, 0.30, 0.045, 14, rng, 0.012)
    trunk = plant.branch(points, radii, 0)

    def spread(t):
        """The column's radius at a share `t` of the foliage's height, widest across its lower third."""
        return 1.45 * math.sin(min(1.0, t * 1.12 + 0.1) * math.pi) ** 0.62 * (1 - t * 0.35)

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
            size = 0.66 + 0.2 * rng.random()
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
            plant.pad(filler, (0.5, 0.5, 0.75), trunk)
    plant.pad(axle(top) + Vector((0, 0, 0.1)), (0.5, 0.5, 0.6), trunk)
    return plant

def oleander(rng):
    """
    An oleander: many stems from one clump, from upright in the middle to nearly level at the rim,
    where they arch up, each as long as reaches the shrub's rounded outline, about as wide as it is
    high.
    """
    plant = Plant()
    stems = 16
    for k in range(stems):
        az = k * 2.39996 + rng.random() * 0.5
        foot = Vector((math.cos(az), math.sin(az), 0)) * 0.18 * math.sqrt(rng.random()) + Vector((0, 0, -0.15))
        tilt = math.radians(70 * (k + 0.5) / stems)
        d = outward(az, tilt)
        # The stem ends on an upright half ellipsoid about two meters across and two meters high.
        length = (0.92 + 0.12 * rng.random()) / math.sqrt((math.sin(tilt) / 1.1) ** 2 + (math.cos(tilt) / 2.25) ** 2)
        sp, sr = path(foot, d, length, 0.028, 0.01, 2, rng, 0.05, (0, 0, 0.35 * math.sin(tilt)))
        plant.branch(sp, sr, 1)
    return plant


# ---------------------------------------------------------------------------------------------
# Parts
# ---------------------------------------------------------------------------------------------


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
        r = rad[0]
        around = max(1, round(2 * math.pi * r / 0.6))
        along = 2 * math.pi * r / around * 2

        def wood_color(p, t, level=level):
            # Darker at the foot and deep in the crown.
            ground = smoothstep(0.0, 1.2, p.z)
            shade = (0.62 + 0.38 * ground) * (0.8 if level >= 2 else 1.0)
            return (shade, shade, shade)

        flare = None
        if level == 0 and spec['flare'] > 0:
            phase = index * 1.7
            lift = spec['flare']
            flare = lambda z, a, phase=phase, lift=lift: 1 + lift * math.exp(-max(z, 0) / 0.45) * (
                0.4 + 0.6 * max(0.0, math.cos(4 * a + phase)) ** 2
            )
        sides = max(3, spec['sides'][min(level, 2)] - fewer)
        sway_of = lambda p, t, index=index: (
            0.75 * max(0.0, p.z) / top + 0.25 * math.hypot(p.x, p.y) / reach, branch_phase(index))
        tube(wood, pts, rad, sides, (around, max(along, 0.3)), wood_color, flare, sway_of)
    wood.normals = [None] * len(wood.positions)
    return wood


def oleander_places(plant, rng):
    """
    The oleander's cards: leaf whorls from low on each stem to its tip, more on short side shoots
    that fill the clump, and at each tip a cyme of three flower heads that face up and out.
    Each is (point, facing, stem, flower).
    """
    places = []
    for index, (points, _, _) in enumerate(plant.branches):
        for k in range(11):
            p, d = at(points, 0.03 + 0.94 * k / 11)
            n = Vector((p.x, p.y, 0)) + Vector(rng.normal(0, 0.6, 3))
            n = (n - d * n.dot(d))
            n = n.normalized() if n.length > 1e-3 else frame_of(d)[0]
            places.append((p, n, index, False))
        for k in range(5):
            p, d = at(points, 0.2 + 0.6 * rng.random())
            out = Vector((p.x, p.y, 0.3))
            out = out.normalized() if out.length > 1e-3 else Vector((0, 0, 1))
            places.append((p + out * 0.15, (out + Vector(rng.normal(0, 0.3, 3))).normalized(), index, False))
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


# How far the oleander's cards bend their normals away from the clump's middle.
OLEANDER_BEND = 0.5


def oleander_middle(plant):
    """The middle of the oleander's clump, which its cards' normals bend away from."""
    return Vector((0, 0, plant_top(plant) * 0.5))


def oleander_looks(plant, places, rng):
    """
    The look of each of the oleander's cards, as `card_looks` gives a tree's: leaves that run along
    their stems, and flower heads that face up and out, each of its own kind.
    """
    top = plant_top(plant)
    looks = []
    for p, n, branch, flower in places:
        if flower:
            facing = n
            along = frame_of(facing)[0]
            size = 0.36 + 0.08 * rng.random()
            cell = 2 + int(rng.random() * 2)
            back, color, rise = 0.5, (1.0, 1.0, 1.0), 0.3
        else:
            _, d = at(plant.branches[branch][0], 0.5)
            facing = n
            along = (d + Vector((0, 0, 0.3)) - facing * d.dot(facing))
            along = along.normalized() if along.length > 1e-3 else frame_of(facing)[0]
            size = 0.42 + 0.12 * rng.random()
            cell = int(rng.random() * 2)
            back = 0.2
            # Darker deep in the clump and near the ground.
            depth = min(1.0, Vector((p.x, p.y, 0)).length / 0.7)
            ao = 0.45 + 0.55 * min(1.0, 0.5 * depth + 0.5 * float(smoothstep(0.0, 1.6, p.z)))
            color = (ao * 0.95, ao, ao * 0.9)
            rise = 0.18
        looks.append(dict(
            place=p, facing=facing, along=along, size=size, cell=cell, color=color, rise=rise, back=back,
            sway=(max(0.0, p.z) / top, branch_phase(branch)), middle=p + along * size * (0.5 - back),
            kind=1 if flower else 0,
        ))
    return looks


def oleander_cards(plant, looks, cell_rect):
    """The oleander's cards that `oleander_looks` describes."""
    cards = Builder()
    center = oleander_middle(plant)
    for look in looks:
        size = look['size']
        base = look['place'] - look['along'] * size * look['back']
        tent(cards, base, look['along'], look['facing'], size, cell_rect(look['cell']), look['color'], center,
             look['sway'], look['rise'], OLEANDER_BEND)
    return cards


# The species: their bark, how their cards sit, and their card budget. The cards' own shape and
# turn (card, lift, scatter, centered, cells, fold, bend, tent and tint) are as `leaf_part` says.
#   cards    cards at the full level
#   up       how much more of the cards gather where a pad's surface faces the sky
#   depth    how deep under the pads' surface the cards reach, as a share of a pad's size
#   levels   the species' own lower levels, where it keeps a share of its cards unlike the others'
#   flare    how far the trunk's foot spreads into roots; sides are each level's sides
TREES = {
    'cypress': dict(
        grow=cypress, bark='cypress', cards=2400, card=0.85, lift=0.1, scatter=0.35, centered=0.45,
        cells=(0, 1, 2, 3), fold=0.16, bend=0.55, flare=0.2, sides=(7, 4, 3), tint=(1.0, 1.0, 1.0),
        up=0.45, depth=0.55, tent=True, shade=0.55,
        levels=(
            dict(every=1.5, branches=1, sides=2, thin=2, error=0.03),
            dict(every=4, branches=1, sides=4, thin=3, error=0.07),
        ),
    ),
    'stone-pine': dict(
        grow=stone_pine, bark='pine', cards=700, card=1.5, lift=0.45, scatter=0.25, centered=0.5,
        cells=(0, 1, 2, 3), fold=0.06, bend=0.55, flare=0.45, sides=(8, 5, 3), tint=(1.0, 1.0, 1.0), up=0.85,
    ),
    'olive': dict(
        grow=olive, bark='olive', cards=520, card=0.85, lift=0.15, scatter=0.45, centered=0.3,
        cells=(0, 1, 2, 3), fold=0.12, bend=0.6, flare=0.35, sides=(7, 5, 3), tint=(1.0, 1.0, 1.0), up=0.5,
    ),
    'holm-oak': dict(
        grow=holm_oak, bark='holm', cards=1800, card=1.0, lift=0.1, scatter=0.4, centered=0.5,
        cells=(0, 1, 2, 3), tent=True, fold=0.2, bend=0.55, flare=0.35, sides=(9, 6, 3), tint=(1.0, 1.0, 1.0),
        up=0.5, depth=0.6,
        levels=(
            dict(every=2, branches=1, sides=2, thin=2, error=0.03),
            dict(every=8, branches=1, sides=6, thin=3, error=0.07),
        ),
    ),
}
SHRUB = dict(bark='stem', sides=(4, 3, 3), flare=0.0)

# The lower levels of detail, from the finest down. Each draws one flat card of two triangles for
# each patch of about `every` of the full plant's cards, on a cell that holds such a patch with its
# leaves at their own size, so the crown keeps its leaves, its outline and its shade (`leaf_level`).
# A full card has four triangles, so a level with `every` at 2 keeps the full plant's leaf triangles
# and one with 5 a fifth of them. It draws branches up to `branches` levels deep with `sides` fewer
# sides each (three at least) and one ring in `thin`. `error` is the level's
# surface error in meters, which the engine compares with the size of a pixel at the plant's
# distance: on a screen 1,080 pixels high at a 45 degree view, a pixel spans 0.00077 m per meter
# away, so the trees' levels switch about 40 m and 90 m away.
TREE_LEVELS = (
    dict(every=1.5, branches=1, sides=2, thin=2, error=0.03),
    dict(every=5, branches=1, sides=5, thin=3, error=0.07),
)
# The shrub's levels switch about 15 m and 35 m away, since it stands a fifth as high.
SHRUB_LEVELS = (
    dict(every=1, branches=1, sides=1, thin=2, error=0.012),
    dict(every=2.5, branches=1, sides=1, thin=4, error=0.027),
)


def build_tree(name, spec, bark_mat, leaf_mat, atlas, rng):
    """A tree's wood and leaves objects, their lower levels, and the triangles of each part."""
    plant = spec['grow'](rng)
    places = crown_cards(plant, rng, spec['cards'], spec['up'], spec.get('depth', 0.25))
    looks = card_looks(spec, plant, places, rng)
    wood = wood_part(spec, plant, 2, 0, 1)
    leaves = leaf_cards(spec, plant, looks, 1.0, atlas.full)
    objects = [wood.build(f'{name}-wood', bark_mat), leaves.build(f'{name}-leaves', leaf_mat)]
    for k, level in enumerate(spec.get('levels', TREE_LEVELS), start=1):
        # Each level draws with a random stream of its own, so it leaves the other models as they were.
        own = np.random.default_rng((SEED, k, sum(map(ord, name))))
        cards = leaf_level(looks, level['every'], lambda kind, r, k=k: atlas.patch(k, kind, r),
                           crown_middle(plant), spec['bend'], own)
        objects += [
            wood_part(spec, plant, level['branches'], level['sides'], level['thin']).build(f'{name}-wood-{k}', bark_mat),
            cards.build(f'{name}-leaves-{k}', leaf_mat),
        ]
    return objects, plant


def build_oleander(bark_mat, leaf_mat, atlas, rng):
    """The oleander's stems and cards, and their lower levels."""
    plant = oleander(rng)
    places = oleander_places(plant, rng)
    looks = oleander_looks(plant, places, rng)
    objects = [
        wood_part(SHRUB, plant, 2, 0, 1).build('oleander-wood', bark_mat),
        oleander_cards(plant, looks, atlas.full).build('oleander-leaves', leaf_mat),
    ]
    for k, level in enumerate(SHRUB_LEVELS, start=1):
        own = np.random.default_rng((SEED, k, 7))
        # The leaves and the flower heads each fall into patches of their own kind, so the shrub
        # keeps its color far away.
        cards = leaf_level(looks, level['every'], lambda kind, r, k=k: atlas.patch(k, kind, r),
                           oleander_middle(plant), OLEANDER_BEND, own)
        objects += [
            wood_part(SHRUB, plant, 1, level['sides'], level['thin']).build(f'oleander-wood-{k}', bark_mat),
            cards.build(f'oleander-leaves-{k}', leaf_mat),
        ]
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
        'cypress': lambda rng: clump_atlas(1024, rng, 760, 0.045, 0.55, ([0.18, 0.33, 0.14], [0.21, 0.37, 0.17], [0.15, 0.3, 0.13]), [0.2, 0.17, 0.12], 0.45),
        'stone-pine': lambda rng: needle_atlas(1024, rng),
        'olive': lambda rng: sprig_atlas(1024, rng, 90, 0.13, 0.15, ([0.36, 0.4, 0.28], [0.32, 0.37, 0.25]), 0.3, [0.36, 0.33, 0.28], 0.6, (0.35, 0.9), 4),
        # Small oval leaves, 2 to 4 cm on a card, dark and waxy, many to a spray.
        'holm-oak': lambda rng: clump_atlas(1024, rng, 620, 0.05, 0.55, ([0.19, 0.29, 0.14], [0.21, 0.31, 0.15], [0.17, 0.26, 0.12]), [0.22, 0.18, 0.14], 0.5),
        'oleander': lambda rng: oleander_atlas(1024, rng),
    }
    # Each leaf atlas holds the full plant's cells, and beside them its lower levels' cells, painted
    # from the full cells: the oleander's leaves and its flowers apart, so each keeps its own.
    level_atlases = {}
    for name, paint in atlases.items():
        full = paint(stream(name, 0))
        if name == 'oleander':
            groups, levels, variants = ((0, 1), (2, 3)), SHRUB_LEVELS, 4
        else:
            groups, levels, variants = (tuple(TREES[name]['cells']),), TREES[name].get('levels', TREE_LEVELS), 8
        painted = patch_cells(full, groups, [(level['every'], variants) for level in levels],
                              stream(name, 3), full.shape[0] // 4)
        level_atlases[name] = LevelAtlas(full, painted)
    leaf_mats = {
        name: material(f'{name}-leaves', image(f'{name}-leaves', atlas.texels), cutout=True, roughness=0.62 if name == 'holm-oak' else 0.7)
        for name, atlas in level_atlases.items()
    }
    barks = {
        kind: bark_material(kind, stream(f'bark-{kind}', 1), strength)
        for kind, strength in (('pine', 8), ('olive', 6), ('holm', 5), ('cypress', 6), ('stem', 2))
    }

    trees, plants = [], {}
    for name, spec in TREES.items():
        objects, plant = build_tree(name, spec, barks[spec['bark']], leaf_mats[name], level_atlases[name], stream(name, 2))
        trees += objects
        plants[name] = plant
    shrubs, plants['oleander'] = build_oleander(barks['stem'], leaf_mats['oleander'], level_atlases['oleander'], stream('oleander', 2))
    report = {}
    report.update(export(
        os.path.join(out, 'trees.glb'), trees, {f'{name}-leaves' for name in TREES},
        [level['error'] for level in TREE_LEVELS],
    ))
    report.update(export(
        os.path.join(out, 'shrubs.glb'), shrubs, {'oleander-leaves'},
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
        lineup(names, '', os.path.join(shots, 'lineup.png'))
        lineup(names, '-2', os.path.join(shots, 'lineup-far.png'), (480, 160))


def lineup(names, level, path, size=(1440, 480)):
    """Renders the plants side by side at their true sizes, then puts them back."""
    objects, x = [], 0.0
    for name in names:
        parts = [bpy.data.objects[f'{name}-wood{level}'], bpy.data.objects[f'{name}-leaves{level}']]
        width = max(max(abs(v.co.x) for v in o.data.vertices) for o in parts)
        x += width
        for o in parts:
            o.location.x = x
        x += width + 1.5
        objects += parts
    bpy.context.view_layer.update()
    preview(objects, path, (0.0, -2.9, 0.2), size=size)
    for o in objects:
        o.location.x = 0
    bpy.context.view_layer.update()


main()
