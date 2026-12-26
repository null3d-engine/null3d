# Builds the organic models of the Creek showcase scene in Blender: three broadleaf trees, four
# plants for the banks, a rocky cave mouth and two sculpted pines. A fixed seed gives the shapes and
# every texture, which numpy paints, except the pines' trunks and limbs: those are raw Tripo3D
# models, kept in the sample-assets repository, which this script finishes. Nothing is downloaded.
#
#   blender --background --factory-startup \
#     --python tools/samples/blender/creek.py -- <output folder> [--models <a,b>] [--raw <folder>] \
#     [--preview <folder>]
#
# `--raw` names the folder of raw models, which the pines need, and the script checks each one's
# hash. `--models` names the files to build, of trees, plants, cave and pines; the first three are
# always built, as one random stream runs through them. `bun tools/samples/blender/creek.ts
# <folder>` runs it, with the raw models from the pinned sample content, and optimizes the files for
# the scene.
#
# It writes four binary glTF files into the output folder, and prints each model's triangles:
#   trees.glb   oak, beech and birch, each a wood node and a leaves node; the wood has lower levels
#               of detail (MSFT_lod) of fewer, plainer branches
#   plants.glb  fern, hosta, shrub and flowers, one node each
#   cave.glb    cave, one node
#   pines.glb   the tall, the low and the narrow pine, each a wood node, a leaves node of needle
#               cards and a bodies node of the pads' solid needle mat; the wood has lower levels cut
#               to fewer triangles, and the bodies lower levels of fewer sides and rows
#   garden.glb  the garden's ground plants, each a body node with lower levels and, on a mound or a
#               conifer, a tufts node
#   maples.glb  the maple, a wood node with lower levels and a leaves node
# The leaves, needles and tufts are written full. The asset tool's leaf-card step ranks their cards
# into levels, which the engine thins with distance.
# Leaves, fronds, needles and plant leaves are cards whose texture's alpha cuts their outline, so
# their materials are masked and double sided. The wood, the plants and the rock carry ambient
# occlusion and tints in their vertex colors, which glTF multiplies into the base color. The trees,
# pines and plants carry their sway in their second texture coordinates, as `common.py` says; the
# cave stands still. --preview also renders each model with Cycles, for a quick look without the
# engine.
#
# Blender's axes: z is up, and a model's front faces -y, which glTF's export turns into +z.

import hashlib
import heapq
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector, noise
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

# The shared module loads from beside this script, and leaves no bytecode cache in the repository.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    PIXEL_PER_METER, Builder, Plant, arguments, blend_up, branch_phase, cells, close_up, crown_cards,
    dilate, export, fbm, frame_of, half, image, inside, leaf_color, leaf_mask, leaf_part, level_error, link,
    material, needle_atlas, normal_map, occlusion_of, orm, over, paint_leaf, paint_line, plant_reach, plant_top,
    preview, rock_texture, smoothstep, sprig_atlas, stage, strip, tent, tube, value_noise, window,
)

SEED = 20261011

# ---------------------------------------------------------------------------------------------
# Textures
# ---------------------------------------------------------------------------------------------

def leaf_atlas(size, rng):
    """
    Four dense sprays of small broad leaves on branching twigs, in the cells of a 2 x 2 atlas. Each twig
    runs up its cell from the middle of its bottom edge, so a card's base sits on its branch, and
    side twigs carry leaves out from it, so a spray reads as many leaves, not one sheet. Every leaf
    stays inside its cell, so no card shows a straight edge.
    """
    tones = ([0.30, 0.46, 0.13], [0.36, 0.50, 0.14], [0.27, 0.42, 0.15], [0.40, 0.52, 0.17])
    return sprig_atlas(size, rng, 84, 0.14, 0.38, tones, 0.0, [0.30, 0.24, 0.16], 0.72, (0.5, 1.5), 7)


def bark(kind, w, h, rng):
    """Bark that tiles around and along a branch: color, height, and roughness."""
    if kind == 'oak':
        ridges = fbm(h, w, 6, 10, rng, 5)
        ridges = 1 - np.abs(2 * ridges - 1)
        plates = smoothstep(0.35, 0.75, ridges) + 0.25 * fbm(h, w, 32, 16, rng, 3)
        height = plates
        lichen = smoothstep(0.62, 0.8, fbm(h, w, 6, 4, rng, 4))
        base = np.array([0.29, 0.24, 0.19])[None, None] * (0.55 + 0.6 * plates[..., None])
        color = base * (1 - 0.6 * lichen[..., None]) + np.array([0.46, 0.50, 0.38]) * 0.6 * lichen[..., None]
        rough = 0.85 + 0.12 * (1 - plates)
    elif kind == 'beech':
        mottle = fbm(h, w, 6, 4, rng, 5)
        rings = 0.5 + 0.5 * np.sin(np.arange(h)[:, None] / h * np.pi * 2 * 22 + mottle * 5)
        height = 0.15 * mottle + 0.04 * rings
        color = np.array([0.50, 0.50, 0.47])[None, None] * (0.8 + 0.35 * mottle[..., None])
        color = color * (1 - 0.06 * rings[..., None])
        rough = 0.62 + 0.15 * mottle
    else:
        mottle = fbm(h, w, 6, 4, rng, 5)
        dashes = value_noise(h, w, 96, 6, rng)
        lenticels = smoothstep(0.78, 0.86, dashes) * smoothstep(0.4, 0.6, value_noise(h, w, 96, 24, rng))
        patches = smoothstep(0.66, 0.78, fbm(h, w, 8, 6, rng, 4))
        dark = np.clip(lenticels + patches, 0, 1)
        height = 0.2 * mottle - 0.6 * dark
        white = np.array([0.86, 0.85, 0.80])[None, None] * (0.85 + 0.2 * mottle[..., None])
        color = white * (1 - dark[..., None]) + np.array([0.14, 0.13, 0.12]) * dark[..., None]
        rough = 0.55 + 0.35 * dark
    return color, height, rough


def fern_frond(w, h, rng):
    """A fern frond up the image: a stem with pairs of lobed leaflets that shorten toward both ends."""
    py, px = np.mgrid[0:h, 0:w].astype(np.float32)
    py, px = py / h, (px / w - 0.5) * (w / h)
    out = np.zeros((h, w, 4), np.float32)
    half = 0.5 * w / h
    stem = np.abs(px) - 0.004 * (1.2 - py)
    over(out, np.array([0.32, 0.42, 0.16]), np.clip(-stem * h + 0.5, 0, 1) * (py < 0.97))
    pairs = 26
    for k in range(pairs):
        v = 0.06 + 0.9 * k / pairs
        reach = half * 0.95 * math.sin(math.pi * min(1, (v - 0.02) / 0.98)) ** 0.7
        for side in (-1, 1):
            angle = math.pi / 2 - side * (1.05 - 0.25 * v)
            coverage, s, t = leaf_mask(px, py, (0, v), angle, reach * 1.05 + 1e-3, 0.17, 0.0, h)
            lobes = 1 - 0.35 * smoothstep(0.6, 1.0, np.abs(np.sin(s * np.pi * 7)))
            coverage = coverage * (np.abs(t) < lobes)
            shade = 0.9 + 0.15 * s - 0.08 * np.abs(t) + 0.05 * (1 - v)
            color = np.array([0.29, 0.48, 0.15])[None, None] * shade[..., None]
            over(out, color, coverage)
    return dilate(out)


def broad_leaf(size, rng):
    """A hosta's leaf up the image: heart shaped, with curved veins that meet at its tip, and a stalk."""
    py, px = np.mgrid[0:size, 0:size].astype(np.float32) / size
    out = np.zeros((size, size, 4), np.float32)
    stalk = np.abs(px - 0.5) - 0.018
    over(out, np.array([0.40, 0.50, 0.20]), np.clip(-stalk * size + 0.5, 0, 1) * (py < 0.2))
    s = (py - 0.12) / 0.86
    half = 0.44 * np.maximum(np.sin(np.pi * np.clip(s, 0, 1) ** 0.62), 0) ** 0.75 + 0.05 * np.exp(-((s - 0.05) / 0.08) ** 2)
    t = (px - 0.5) / np.maximum(half, 1e-4)
    coverage = np.clip((half - np.abs(px - 0.5)) * size * 1.6 + 0.5, 0, 1) * (s > 0) * (s < 1)
    veins = smoothstep(0.8, 1.0, np.abs(np.cos(np.abs(t) * np.pi * 4.5)))
    midrib = np.exp(-((px - 0.5) / 0.012) ** 2)
    mottle = fbm(size, size, 8, 8, rng, 4)
    shade = 0.9 - 0.12 * veins + 0.15 * midrib - 0.06 * smoothstep(0.7, 1.0, np.abs(t)) + 0.12 * (mottle - 0.5)
    # A pale rim of the body's own hue, which no gold tint turns orange.
    rim = smoothstep(0.86, 0.98, np.abs(t))
    color = np.array([0.24, 0.41, 0.17])[None, None] * shade[..., None]
    color = color * (1 - rim[..., None]) + np.array([0.3, 0.46, 0.19]) * rim[..., None]
    over(out, color, coverage)
    return dilate(out)


def flower_atlas(size, rng):
    """
    Wildflowers in a 2 x 2 atlas: a daisy, a buttercup and a cornflower, each seen from above, and a
    cell of green with a broad lobed basal leaf on its left and a stem stripe on its right.
    """
    cell = size // 2
    out = np.zeros((size, size, 4), np.float32)
    py, px = np.mgrid[0:cell, 0:cell].astype(np.float32) / cell
    dx, dy = px - 0.5, py - 0.5
    r = np.hypot(dx, dy) / 0.46
    theta = np.arctan2(dy, dx)
    mottle = value_noise(cell, cell, 16, 16, rng)
    kinds = [
        # Petals, their reach, their width, their color, the disc's size and color, notched tips.
        (16, 1.0, 0.11, [0.95, 0.94, 0.88], 0.26, [0.95, 0.72, 0.1], 0.0),
        (5, 0.9, 0.55, [0.98, 0.8, 0.08], 0.2, [0.75, 0.6, 0.1], 0.0),
        (10, 0.95, 0.3, [0.22, 0.38, 0.92], 0.18, [0.2, 0.15, 0.45], 0.25),
    ]
    for k, (petals, reach, width, color, disc, center, notch) in enumerate(kinds):
        tile = np.zeros((cell, cell, 4), np.float32)
        nearest = np.abs(((theta * petals / (2 * np.pi)) + 0.5) % 1 - 0.5) * 2 * np.pi / petals
        along = np.clip(r / reach, 0, 1)
        half = width * np.maximum(np.sin(np.pi * along ** 0.8), 0) ** 0.6
        tip = 1 - notch * np.maximum(np.cos(nearest * petals * 3), 0) * smoothstep(0.7, 1.0, along)
        coverage = np.clip((half - nearest * r) * cell / 2 + 0.5, 0, 1) * (r < reach * tip)
        shade = 0.8 + 0.25 * along + 0.1 * (mottle - 0.5)
        over(tile, np.array(color)[None, None] * shade[..., None], coverage)
        disc_cover = np.clip((disc - r) * cell / 2 + 0.5, 0, 1)
        over(tile, np.array(center)[None, None] * (0.75 + 0.4 * mottle[..., None]), disc_cover)
        oy, ox = (k // 2) * cell, (k % 2) * cell
        out[oy:oy + cell, ox:ox + cell] = tile
    # The green cell: a broad leaf with lobed edges up its left part, widest toward its tip as an
    # oxeye daisy's basal leaf is, and a stem stripe at its right edge.
    tile = np.zeros((cell, cell, 4), np.float32)
    coverage, s, t = leaf_mask(px, py, (0.36, 0.02), math.pi / 2, 0.95, 0.3, 0.12, cell / 2, 0.85)
    over(tile, leaf_color(s, t, np.array([0.2, 0.38, 0.1]), mottle), coverage)
    stem = np.clip((0.04 - np.abs(px - 0.82)) * cell / 2 + 0.5, 0, 1)
    over(tile, np.array([0.24, 0.4, 0.12])[None, None] * (0.8 + 0.3 * py[..., None]), stem)
    out[cell:, cell:] = tile
    return dilate(out)


# ---------------------------------------------------------------------------------------------
# Trees
# ---------------------------------------------------------------------------------------------

# Each tree's shape. `cards` are the leaf sprays on each twig of the outermost branches, `card` is a
# spray's size in meters, and `inner` adds sprays along the branches one level in, which fill the
# crown's depth and shade darker, as a full crown's inside does. `fill` adds sprays where the crown's
# rounded outline has a hole between its limbs.
TREES = {
    'oak': dict(
        height=7.2, radius=0.3, flare=0.7, crown=0.34, children=(7, 5, 4), angles=(62, 48, 42),
        ratio=(0.6, 0.55, 0.5), tropism=(0.12, 0.08, 0.0), wobble=0.22, cards=46, card=0.48, inner=24, fill=900,
        tint=(0.86, 0.95, 0.82), bark='oak', sides=(12, 7, 5, 3),
    ),
    'beech': dict(
        height=8.6, radius=0.24, flare=0.45, crown=0.3, children=(8, 5, 4), angles=(44, 40, 36),
        ratio=(0.5, 0.55, 0.5), tropism=(0.25, 0.15, 0.05), wobble=0.14, cards=46, card=0.45, inner=24, fill=250,
        tint=(1.0, 1.0, 0.88), bark='beech', sides=(10, 6, 4, 3),
    ),
    'birch': dict(
        height=7.8, radius=0.14, flare=0.3, crown=0.32, children=(9, 4, 3), angles=(48, 52, 58),
        ratio=(0.46, 0.6, 0.55), tropism=(0.1, -0.12, -0.28), wobble=0.18, cards=32, card=0.31,
        tint=(1.08, 1.06, 0.72), bark='birch', sides=(9, 5, 4, 3),
    ),
}


# The wood's lower levels of detail, from the finest down. Each draws branches up to `branches`
# levels deep with `sides` fewer sides each (three at least). `error` is the level's surface error
# in meters, which the engine compares with the size of a pixel at the tree's distance: on a screen
# 1,080 pixels high, at the scene's 45 degree view, a pixel spans 0.00077 m per meter away, so these
# switch about 50 m and 100 m away. The leaves take no levels here: the asset tool ranks their
# cards into levels, and the engine thins them with distance.
TREE_LEVELS = (
    dict(branches=2, sides=2, error=0.038),
    dict(branches=1, sides=4, error=0.077),
)


# The sway that a branch's own reach adds at its tip, over the height share, by its depth in the
# tree: a twig swings more than the bough it grows from. A leaf card at the crown's rim adds its own.
BRANCH_FREEDOM = 0.25
LEAF_FREEDOM = 0.2


def tree_top(branches):
    """The height of a tree's highest branch point, which its sway weights are shares of."""
    return max(p.z for points, _, _ in branches for p in points)


def grow_tree(spec, rng):
    """The branches of a tree, as (points, radii, level), and its leaf cards' places and branches."""
    branches, cards = [], []

    def path(start, direction, length, r0, r1, level):
        steps = max(3, int(length / (0.45 if level < 2 else 0.35)))
        points, radii = [start.copy()], [r0]
        d = direction.normalized()
        bias = Vector((0, 0, spec['tropism'][min(level, 2)]))
        for i in range(1, steps + 1):
            jitter = Vector(rng.normal(0, spec['wobble'], 3))
            d = (d + bias * 0.35 + jitter * 0.35).normalized()
            points.append(points[-1] + d * (length / steps))
            radii.append(r0 + (r1 - r0) * (i / steps) ** 0.8)
        return points, radii

    def at(points, radii, t):
        """The point, direction and radius at a share `t` of a path's length."""
        f = t * (len(points) - 1)
        i = min(int(f), len(points) - 2)
        k = f - i
        p = points[i].lerp(points[i + 1], k)
        return p, (points[i + 1] - points[i]).normalized(), radii[i] + (radii[i + 1] - radii[i]) * k

    def grow(start, direction, length, radius, level):
        points, radii = path(start, direction, length, radius, radius * (0.45 if level else 0.35), level)
        branches.append((points, radii, level))
        last = len(spec['children'])
        if level == last:
            for _ in range(spec['cards']):
                p, d, _ = at(points, radii, 0.25 + 0.75 * rng.random())
                cards.append((p, d, len(branches) - 1))
            return
        if level == last - 1:
            p, d, _ = at(points, radii, 1.0)
            cards.append((p, d, len(branches) - 1))
            for _ in range(spec.get('inner', 0)):
                p, d, _ = at(points, radii, 0.3 + 0.7 * rng.random())
                cards.append((p, d, len(branches) - 1))
        n = spec['children'][level]
        first = spec['crown'] if level == 0 else 0.25
        for k in range(n):
            t = first + (0.97 - first) * (k + 0.3 + 0.4 * rng.random()) / n
            p, d, r = at(points, radii, t)
            side, up = frame_of(d)
            az = k * 2.39996 + rng.random() * 0.6
            across = side * math.cos(az) + up * math.sin(az)
            tilt = math.radians(spec['angles'][level] * (0.8 + 0.4 * rng.random()))
            child = (d * math.cos(tilt) + across * math.sin(tilt)).normalized()
            reach = length * spec['ratio'][level] * (1.15 - 0.55 * t if level == 0 else 1.0 - 0.3 * t)
            grow(p - d * r * 0.5, child, reach, max(r * 0.62, 0.012), level + 1)

    grow(Vector((0, 0, -0.35)), Vector((0, 0, 1)), spec['height'] + 0.35, spec['radius'], 0)
    return branches, cards


def fill_crown(spec, branches, cards, rng):
    """
    Sprays for the holes in a crown: points in the outer part of the ellipsoid that the crown's
    sprays span, each kept only where no spray lies within a spray's reach, and hung from the
    branch of the nearest spray, facing out of the crown. A park tree's crown then reads as one
    rounded mass, not as tufts on separate limbs.
    """
    wanted = spec.get('fill', 0)
    if not wanted:
        return []
    places = np.array([tuple(p) for p, _, _ in cards])
    middle = places.mean(axis=0)
    reach = np.percentile(np.abs(places - middle), 95, axis=0) * 1.05
    tree = KDTree(len(cards))
    for k, (p, _, _) in enumerate(cards):
        tree.insert(p, k)
    tree.balance()
    gap = spec['card'] * 1.1
    # The filled places by grid cell of the gap's size, so a new place checks only its neighbors.
    taken = {}
    added = []
    tries = 0
    while len(added) < wanted and tries < wanted * 30:
        tries += 1
        n = Vector(rng.normal(0, 1, 3)).normalized()
        shell = 0.55 + 0.45 * rng.random() ** 0.5
        p = Vector(middle) + Vector((n.x * reach[0], n.y * reach[1], n.z * reach[2])) * shell
        if p.z < 1.8:
            continue
        _, nearest, distance = tree.find(p)
        if distance < gap:
            continue
        cell = tuple(int(math.floor(c / gap)) for c in p)
        near = (
            q for dx in (-1, 0, 1) for dy in (-1, 0, 1) for dz in (-1, 0, 1)
            for q in taken.get((cell[0] + dx, cell[1] + dy, cell[2] + dz), ())
        )
        if any((q - p).length < gap for q in near):
            continue
        taken.setdefault(cell, []).append(p)
        added.append((p, (n + Vector((0, 0, 0.5))).normalized(), cards[nearest][2]))
    return added


def tree_wood(spec, branches, rng, depth=None, fewer=0):
    """The wood of a tree: its branches down to `depth` levels, with `fewer` sides each."""
    wood = Builder()
    top = tree_top(branches)
    for index, (points, radii, level) in enumerate(branches):
        if depth is not None and level > depth:
            continue
        r = radii[0]
        around = max(1, round(2 * math.pi * r / 0.9))
        along = 2 * math.pi * r / around * 2

        def wood_color(p, t, level=level):
            # Darker and mossier near the ground, and darker deep in the crown.
            ground = smoothstep(0.0, 1.4, p.z)
            moss = (1 - ground) * 0.5
            shade = (0.6 + 0.4 * ground) * (0.85 if level >= 2 else 1.0)
            return tuple(shade * ((1 - moss) + moss * m) for m in (0.55, 0.75, 0.35))

        flare = None
        if level == 0:
            phase = rng.random() * 6.3
            lift = spec['flare']
            flare = lambda z, a, phase=phase, lift=lift: 1 + lift * math.exp(-max(z, 0) / 0.4) * (
                0.45 + 0.55 * max(0.0, math.cos(5 * a + phase)) ** 2
            )
        sides = max(3, spec['sides'][min(level, 3)] - fewer)
        # The trunk bends from its foot, and each branch swings a little more toward its tip.
        sway_of = lambda p, t, level=level, index=index: (
            max(0.0, p.z) / top + BRANCH_FREEDOM * min(level, 3) / 3 * t, branch_phase(index))
        tube(wood, points, radii, sides, (around, max(along, 0.3)), wood_color, flare, sway_of)
    # One normal per vertex from the shape.
    wood.normals = [None] * len(wood.positions)
    return wood


def tree_leaves(spec, cards, top, rng):
    """The leaf cards of a tree, under a crown `top` meters high."""
    # The crown's middle and size, which shade the cards: darker inside and underneath.
    places = np.array([tuple(p) for p, _, _ in cards])
    center = Vector(places.mean(axis=0))
    extent = Vector(np.maximum(np.percentile(np.abs(places - places.mean(axis=0)), 92, axis=0), 0.5))
    leaves = Builder()
    tint = Vector(spec['tint'])
    for p, d, branch in cards:
        out = Vector(((p - center).x / extent.x, (p - center).y / extent.y, (p - center).z / extent.z))
        depth = min(out.length, 1.3)
        outward = out.normalized() if out.length > 1e-3 else Vector((0, 0, 1))
        facing = (outward + Vector(rng.normal(0, 0.45, 3)) + Vector((0, 0, 0.35))).normalized()
        along = (d - facing * d.dot(facing))
        along = along.normalized() if along.length > 1e-3 else frame_of(facing)[0]
        across = along.cross(facing)
        size = spec['card'] * (0.8 + 0.4 * rng.random())
        cell = int(rng.random() * 4)
        cu, cv = (cell % 2) * 0.5, (cell // 2) * 0.5
        base = p - along * size * 0.08
        ao = 0.42 + 0.58 * float(smoothstep(0.15, 1.0, depth))
        ao *= 0.72 + 0.28 * float(smoothstep(-0.9, 0.5, out.z))
        hue = 0.92 + 0.16 * rng.random()
        color = tuple(ao * hue * c for c in tint)
        # A card swings with its twig, and the cards at the crown's rim swing the most.
        sway = (max(0.0, p.z) / top + LEAF_FREEDOM * min(depth, 1.0), branch_phase(branch))
        tent(leaves, base, along, facing, size, (cu, cv, cu + 0.5, cv + 0.5), color, center, sway, 0.18)
    return leaves


def build_tree(name, spec, bark_mat, leaf_mat, rng):
    """The tree's wood and leaves objects, the wood's lower levels, and the full tree's triangles.

    The leaves' normals bend away from the crown's middle, so the crown shades as one soft mass.
    Each lower level draws with a random stream of its own, so the levels leave the full tree,
    and every model built after it, as they were.
    """
    branches, cards = grow_tree(spec, rng)
    cards = cards + fill_crown(spec, branches, cards, rng)
    top = tree_top(branches)
    wood = tree_wood(spec, branches, rng)
    leaves = tree_leaves(spec, cards, top, rng)
    parts = [wood.build(f'{name}-wood', bark_mat), leaves.build(f'{name}-leaves', leaf_mat)]
    levels = []
    for k, level in enumerate(TREE_LEVELS, start=1):
        own = np.random.default_rng((SEED, k, len(name), sum(map(ord, name))))
        levels.append(tree_wood(spec, branches, own, level['branches'], level['sides']).build(f'{name}-wood-{k}', bark_mat))
    return parts, levels, wood.triangles(), leaves.triangles()


# ---------------------------------------------------------------------------------------------
# Plants
# ---------------------------------------------------------------------------------------------


def build_fern(mat, rng, steps=8, every=1):
    """
    A fern: arching fronds around a crown, each a folded strip with the frond texture, in `steps`
    rows from its foot to its tip. A lower level keeps every `every`th frond; it draws the same
    random values for every frond, so its fronds lie where the full fern's do.
    """
    b = Builder()
    fronds = 13
    for k in range(fronds):
        az = k * 2.39996 + rng.random() * 0.4
        length = 0.65 + 0.4 * rng.random()
        rise = math.radians(38 + 24 * rng.random())
        heading = Vector((math.cos(az), math.sin(az), 0))
        side = Vector((-math.sin(az), math.cos(az), 0))
        twist = (rng.random() - 0.5) * 0.4
        points, widths, sides = [], [], []
        p = Vector((0, 0, 0.02))
        d = (heading * math.cos(rise) + Vector((0, 0, math.sin(rise)))).normalized()
        for i in range(steps + 1):
            t = i / steps
            points.append(p.copy())
            widths.append(length * 0.3)
            sides.append((side * math.cos(twist * t) + Vector((0, 0, math.sin(twist * t)))).normalized())
            d = (d + Vector((0, 0, -0.6)) * (length / steps) * (0.6 + t)).normalized()
            p = p + d * (length / steps)
        shade = 0.85 + 0.25 * rng.random()
        if k % every:
            continue
        strip(
            b, points, widths, sides, 0.12, lambda t, s=shade: (s * (0.7 + 0.3 * t),) * 3, (0, 0, 1, 1), 1,
            lambda t, k=k: (t, branch_phase(k)),
        )
    return b


def build_hosta(mat, rng, rows=7, cols=5):
    """
    A hosta: broad leaves on stalks around a crown, each leaf a cupped grid with the leaf texture,
    `rows` along it and `cols` across. A lower level has fewer rows and columns on the same leaves.
    """
    b = Builder()
    leaves = 10
    for k in range(leaves):
        az = k * 2.39996 + rng.random() * 0.5
        heading = Vector((math.cos(az), math.sin(az), 0))
        side = Vector((-math.sin(az), math.cos(az), 0))
        stalk = 0.18 + 0.2 * rng.random()
        lift = math.radians(48 + 22 * rng.random())
        top = heading * stalk * math.cos(lift) + Vector((0, 0, stalk * math.sin(lift)))
        # The stalk: a thin strip that samples the stalk at the foot of the leaf texture.
        stalk_pts = [Vector((0, 0, 0)).lerp(top, t) + Vector((0, 0, 0.04 * math.sin(math.pi * t))) for t in (0, 0.5, 1)]
        strip(
            b, stalk_pts, [0.03] * 3, [side] * 3, 0.0, lambda t: (0.8 + 0.2 * t,) * 3, (0.47, 0.0, 0.53, 0.1), 0,
            lambda t, k=k: (0.5 * t, branch_phase(k)),
        )
        # The blade: rows along the leaf, columns across, cupped across and drooping toward its tip.
        size = 0.36 + 0.16 * rng.random()
        tilt = math.radians(10 + 25 * rng.random())
        along0 = (heading * math.cos(tilt) + Vector((0, 0, math.sin(tilt)))).normalized()
        up = along0.cross(side).normalized()
        if up.z < 0:
            up = -up
        grid = []
        for i in range(rows):
            s = i / (rows - 1)
            row = []
            for j in range(cols):
                u = j / (cols - 1)
                x = (u - 0.5) * size
                droop = -0.35 * size * s * s
                cup = 0.5 * x * x / size * 1.6
                q = top - along0 * size * 0.12 + along0 * s * size + side * x + up * (cup + droop)
                n = (up - side * (x / size) * 0.8 + along0 * 0.6 * s).normalized()
                ao = 0.78 + 0.22 * s
                row.append(b.vertex(q, (u, 0.12 + 0.86 * s), (ao, ao, ao), blend_up(n, 0.3), (0.5 + 0.5 * s, branch_phase(k))))
            grid.append(row)
        for a, c in zip(grid, grid[1:]):
            for j in range(cols - 1):
                b.face(a[j], c[j], c[j + 1], a[j + 1])
    return b


def build_shrub(mat, rng):
    """A small leafy shrub: twigs from the ground, each with leaf cards of the trees' atlas."""
    b = Builder()
    twigs = 9
    center = Vector((0, 0, 0.55))
    for k in range(twigs):
        az = k * 2.39996 + rng.random() * 0.5
        heading = Vector((math.cos(az), math.sin(az), 0))
        rise = math.radians(50 + 30 * rng.random())
        length = 0.7 + 0.4 * rng.random()
        d = (heading * math.cos(rise) + Vector((0, 0, math.sin(rise)))).normalized()
        tip = d * length
        side = frame_of(d)[0]
        # The twig: a thin strip that samples the twig at the foot of an atlas cell.
        strip(
            b, [Vector((0, 0, 0)), tip * 0.5, tip], [0.025] * 3, [side] * 3, 0.0, lambda t: (0.6,) * 3, (0.24, 0.0, 0.26, 0.06), 0,
            lambda t, k=k: (t, branch_phase(k)),
        )
        for c in range(12):
            p = tip * (0.3 + 0.7 * rng.random())
            out = (p - center).normalized()
            facing = (out + Vector(rng.normal(0, 0.4, 3)) + Vector((0, 0, 0.4))).normalized()
            along = (d - facing * d.dot(facing)).normalized()
            size = 0.24 + 0.1 * rng.random()
            cell = int(rng.random() * 4)
            cu, cv = (cell % 2) * 0.5, (cell // 2) * 0.5
            depth = (p - center).length / 0.8
            ao = 0.5 + 0.5 * min(1.0, depth)
            sway = (p.length / length, branch_phase(k))
            tent(b, p, along, facing, size, (cu, cv, cu + 0.5, cv + 0.5), (ao * 0.9, ao, ao * 0.85), center, sway, 0.18)
    return b


def build_flowers(mat, rng):
    """
    A clump of wildflowers that reads as a low flowering mound: a rosette of broad lobed leaves
    flat on the ground, a ring of leaves standing among the stems, and short stems that lean out
    from the middle and carry the heads low over the leaves. Daisies are cups whose ray petals rise
    from a raised yellow disc, buttercups are small deep cups, and cornflowers are tufts of two
    crossed cups. A few buds stand among them. One atlas gives all of them.
    """
    b = Builder()
    leaf = (0.515, 0.5, 0.845, 0.98)
    stem_strip = (0.89, 0.5, 0.93, 1.0)
    # The rosette: broad leaves that rise from the middle and fall to the ground, and the leaves
    # that stand among the stems.
    for k in range(24):
        az = k * 2.39996 + rng.random() * 0.4
        heading = Vector((math.cos(az), math.sin(az), 0))
        side = Vector((-math.sin(az), math.cos(az), 0))
        standing = k >= 12
        length = (0.17 if standing else 0.18) + 0.09 * rng.random()
        rise = math.radians((68 if standing else 25) + 14 * rng.random())
        points = []
        p = Vector((0, 0, 0.005))
        d = (heading * math.cos(rise) + Vector((0, 0, math.sin(rise)))).normalized()
        for i in range(4):
            points.append(p.copy())
            d = (d + Vector((0, 0, -0.45)) * (0.15 if standing else 0.3)).normalized()
            p = p + d * (length / 3)
        width = length * 0.6
        shade = 0.75 + 0.2 * rng.random()
        strip(
            b, points, [width * 0.35, width * 0.85, width, width * 0.8], [side] * 4, 0.12,
            lambda t, s=shade: (s * (0.5 + 0.5 * t),) * 3, leaf, 1,
            lambda t, k=k: (0.5 * t, branch_phase(k)),
        )
    # The heads: stems that lean out from the middle, so the blooms spread over the mound.
    heads = 15
    for k in range(heads):
        pick = rng.random()
        species = 0 if pick < 0.5 else (1 if pick < 0.78 else 2)
        az = k * 2.39996 + rng.random() * 0.6
        out = Vector((math.cos(az), math.sin(az), 0))
        foot = out * 0.05 * math.sqrt(rng.random())
        height = 0.14 + 0.13 * rng.random()
        lean = (Vector((0, 0, 1)) + out * (0.25 + 0.45 * rng.random())).normalized()
        top = foot + lean * height
        side = frame_of(lean)[0]
        stem = [foot.lerp(top, t) + Vector((0, 0, 0.02 * math.sin(math.pi * t))) for t in (0, 0.5, 1)]
        strip(
            b, stem, [0.006] * 3, [side] * 3, 0.0, lambda t: (0.5 + 0.5 * t,) * 3, stem_strip, 0,
            lambda t, k=k: (t, branch_phase(k + 20)),
        )
        facing = (Vector((0, 0, 1)) + out * 0.5 + Vector(rng.normal(0, 0.15, 3))).normalized()
        across, ahead = frame_of(facing)
        cu, cv = (species % 2) * 0.5, (species // 2) * 0.5
        cell = (cu, cv, cu + 0.5, cv + 0.5)
        sway = (1.0, branch_phase(k + 20))
        if species == 0:
            # A daisy: a shallow cup of ray petals, and its disc raised in the middle.
            size = 0.05 + 0.012 * rng.random()
            tent(b, top - ahead * size * 0.5, ahead, facing, size, cell, (1, 1, 1), top - facing * size, sway, -0.16, 0.3)
            disc = size * 0.32
            tent(b, top + facing * size * 0.02 - ahead * disc * 0.5, ahead, facing, disc,
                 (cu + 0.19, cv + 0.19, cu + 0.31, cv + 0.31), (1, 1, 1), top - facing * size, sway, 0.45, 0.3)
        elif species == 1:
            # A buttercup: a small deep cup.
            size = 0.035 + 0.01 * rng.random()
            tent(b, top - ahead * size * 0.5, ahead, facing, size, cell, (1, 1, 1), top - facing * size, sway, -0.35, 0.3)
        else:
            # A cornflower: a tuft of two cups crossed and tipped apart.
            size = 0.04 + 0.01 * rng.random()
            for tip in (-1, 1):
                tilted = (facing + across * tip * 0.6).normalized()
                along = tilted.cross(across).normalized()
                tent(b, top - along * size * 0.5, along, tilted, size, cell, (1, 1, 1), top - facing * size, sway, -0.25, 0.3)
    # A few buds: small closed heads among the blooms, green going to the petals' color.
    for k in range(5):
        az = rng.random() * 2 * math.pi
        out = Vector((math.cos(az), math.sin(az), 0))
        top = out * (0.04 + 0.08 * rng.random()) + Vector((0, 0, 0.12 + 0.1 * rng.random()))
        facing = (Vector((0, 0, 1)) + out * 0.4).normalized()
        across, ahead = frame_of(facing)
        size = 0.018
        cu, cv = (k % 2) * 0.5, 0.0
        tent(b, top - ahead * size * 0.5, ahead, facing, size, (cu + 0.2, cv + 0.2, cu + 0.3, cv + 0.3), (0.75, 0.85, 0.6), top - facing * size, (1.0, branch_phase(k + 40)), 0.5, 0.3)
        strip(
            b, [top - Vector((0, 0, 0.1)), top - Vector((0, 0, 0.05)), top], [0.005] * 3, [frame_of(facing)[0]] * 3, 0.0,
            lambda t: (0.5 + 0.5 * t,) * 3, stem_strip, 0, lambda t, k=k: (t, branch_phase(k + 40)),
        )
    return b


# ---------------------------------------------------------------------------------------------
# The cave mouth
# ---------------------------------------------------------------------------------------------

CAVE_SIZE = (8.4, 6.6, 4.8)
CAVE_TRIANGLES = 7000


def metaball_mesh(name, ellipsoids, resolution):
    """A mesh of ellipsoids that melt into each other, each given as its middle and its semi-axes."""
    balls = bpy.data.metaballs.new(name)
    balls.resolution = resolution
    balls.render_resolution = resolution
    balls.threshold = 0.6
    for co, size in ellipsoids:
        e = balls.elements.new(type='ELLIPSOID')
        e.co = co
        e.radius = 1.6
        e.size_x, e.size_y, e.size_z = (s / 1.6 for s in size)
    holder = link(bpy.data.objects.new(name, balls))
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(holder.evaluated_get(depsgraph))
    bpy.data.objects.remove(holder)
    bpy.data.metaballs.remove(balls)
    return mesh


def build_cave(mat, rng):
    """
    A rocky outcrop with a cave that opens toward -y: metaballs for the masses, less a tunnel of
    metaballs, then noise for ledges, plates and facets, a cut at the ground, and a decimate. Its
    vertex colors hold the occlusion of the tunnel and its hollows, and moss where the rock faces up.
    """
    masses = [
        ((0.0, 0.4, 1.0), (3.2, 2.6, 2.3)),
        ((-2.9, 0.7, 0.6), (1.9, 1.9, 1.6)),
        ((3.0, 0.1, 0.7), (2.0, 2.0, 1.8)),
        ((0.6, 0.9, 2.7), (2.4, 2.0, 1.2)),
        ((-0.4, -1.5, 2.3), (1.9, 1.1, 1.0)),
        ((1.9, -1.4, 0.5), (1.1, 1.0, 1.1)),
        ((-2.2, -1.2, 0.3), (1.0, 0.9, 0.9)),
        ((0.2, 2.6, 0.9), (2.4, 1.4, 1.6)),
    ]
    # Metaballs shrink to about 0.57 of their semi-axes where they stand alone, so the tunnel's
    # chain is larger than the hole it leaves.
    # It runs deep, and bends to the right at its back, so no light reaches its end.
    tunnel = [
        ((-0.4, -4.2, 0.6), (3.0, 1.6, 3.0)),
        ((-0.35, -2.9, 0.6), (3.0, 1.6, 3.0)),
        ((-0.25, -1.6, 0.55), (2.7, 1.6, 2.8)),
        ((-0.05, -0.3, 0.5), (2.3, 1.5, 2.4)),
        ((0.35, 0.9, 0.45), (1.9, 1.3, 2.0)),
        ((0.9, 1.8, 0.4), (1.5, 1.1, 1.6)),
    ]
    bulk = [(co, tuple(1.35 * x for x in size)) for co, size in masses]
    solid = link(bpy.data.objects.new('cave', metaball_mesh('cave-masses', bulk, 0.16)))
    cutter = link(bpy.data.objects.new('cave-tunnel', metaball_mesh('cave-tunnel', tunnel, 0.16)))
    carve = solid.modifiers.new('tunnel', 'BOOLEAN')
    carve.operation = 'DIFFERENCE'
    carve.solver = 'EXACT'
    carve.object = cutter
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(solid.evaluated_get(depsgraph))
    bpy.data.meshes.remove(cutter.data)
    old = solid.data
    bpy.data.objects.remove(solid)
    bpy.data.meshes.remove(old)

    # Ledges and facets: soft noise, ridges, and layers that run level as in bedded rock.
    noise.seed_set(SEED % 1000)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.normal_update()
    for v in bm.verts:
        p = v.co
        broad = noise.fractal(p * 0.35, 0.6, 2.0, 4)
        ridge = 1 - abs(noise.noise(p * 0.9 + Vector((7, 3, 1))))
        layers = math.sin(p.z * 4.2 + 1.8 * noise.noise(p * 0.5)) * 0.5 + 0.5
        # Plates: cells of noise whose edges sink into cracks, so the rock breaks into blocks.
        cells = noise.voronoi(p * 0.55, distance_metric='DISTANCE')[0]
        plates = float(smoothstep(0.0, 0.18, cells[1] - cells[0]))
        shift = 0.42 * broad + 0.16 * ridge ** 3 + 0.12 * smoothstep(0.55, 0.95, layers) + 0.22 * plates
        # Centered on the metaballs' surface, and gentler in the tunnel, which it would close.
        inside = 1.0 if abs(p.x + 0.2) < 2.0 and p.z < 2.4 and p.y > -3.4 else 0.0
        v.co = p + v.normal * (shift - 0.35) * (1 - 0.65 * inside)
    # The cut at the ground: the model's foot sinks into the land.
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, -0.5), plane_no=(0, 0, 1), clear_inner=True)
    bm.to_mesh(mesh)
    bm.free()

    # Size it to the cave's box, then decimate it to the triangle budget.
    co = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    low, high = co.min(axis=0), co.max(axis=0)
    scale = np.array(CAVE_SIZE) / (high - low)
    middle = (low + high) / 2
    co = (co - [middle[0], middle[1], low[2]]) * scale + [0, 0, -0.5]
    mesh.vertices.foreach_set('co', co.ravel())
    obj = link(bpy.data.objects.new('cave', mesh))
    triangles = sum(len(p.vertices) - 2 for p in mesh.polygons)
    decimate = obj.modifiers.new('decimate', 'DECIMATE')
    decimate.ratio = min(1.0, CAVE_TRIANGLES / triangles)
    decimate.use_collapse_triangulate = True
    depsgraph = bpy.context.evaluated_depsgraph_get()
    low_mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph))
    obj.modifiers.clear()
    obj.data = low_mesh
    bpy.data.meshes.remove(mesh)
    mesh = low_mesh
    mesh.name = 'cave'

    # Boulders and fallen rocks around the mouth: noisy squashed spheres, sunk into the ground.
    bm = bmesh.new()
    bm.from_mesh(mesh)
    boulders = [
        ((-2.3, -3.2, -0.1), 0.95, 0.7), ((-3.3, -2.6, -0.2), 0.7, 0.8), ((1.6, -3.3, -0.15), 0.85, 0.65),
        ((2.6, -3.0, -0.2), 0.6, 0.75), ((-1.4, -4.1, -0.2), 0.45, 0.6), ((0.9, -4.3, -0.2), 0.38, 0.55),
        ((-0.2, -3.9, -0.25), 0.3, 0.5), ((3.5, -1.8, -0.2), 0.75, 0.8),
    ]
    for k, (at, size, squash) in enumerate(boulders):
        made = bmesh.ops.create_icosphere(bm, subdivisions=3, radius=size)
        for v in made['verts']:
            d = v.co.normalized()
            bump = 1 + 0.22 * noise.fractal(d * 1.7 + Vector((k * 3.1, k, 0)), 0.6, 2.0, 3)
            cells = noise.voronoi(d * 2.2 + Vector((k, 0, 0)), distance_metric='DISTANCE')[0]
            flat = 0.9 + 0.1 * float(smoothstep(0.0, 0.25, cells[1] - cells[0]))
            v.co = Vector((d.x * 1.15, d.y, d.z * squash)) * size * bump * flat + Vector(at)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, -0.5), plane_no=(0, 0, 1), clear_inner=True)
    bm.to_mesh(mesh)
    bm.free()

    # Box-projected UVs, 2.5 meters to a tile, from each face's main axis.
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.normal_update()
    uv = bm.loops.layers.uv.new('UVMap')
    for f in bm.faces:
        n = f.normal
        axis = max(range(3), key=lambda i: abs(n[i]))
        for loop in f.loops:
            p = loop.vert.co
            a, b = [(p.y, p.z), (p.x, p.z), (p.x, p.y)][axis]
            loop[uv].uv = ((a + 0.37 * axis) / 2.5, (b + 0.61 * axis) / 2.5)
    bm.to_mesh(mesh)
    tree = BVHTree.FromBMesh(bm)
    # Occlusion by rays over each vertex's hemisphere: dark in the tunnel and the cracks.
    dirs = []
    for k in range(24):
        z = (k + 0.5) / 24
        a = k * 2.39996
        r = math.sqrt(1 - z * z)
        dirs.append(Vector((r * math.cos(a), r * math.sin(a), z)))
    colors = np.ones((len(bm.verts), 4), np.float32)
    bm.verts.ensure_lookup_table()
    for v in bm.verts:
        n = v.normal
        rot = n.to_track_quat('Z', 'Y')
        hits = 0.0
        for d in dirs:
            ray = rot @ d
            hit = tree.ray_cast(v.co + n * 0.03, ray, 5.0)
            if hit[0] is not None:
                hits += 1 - hit[3] / 5.0
        ao = max(0.02, 1 - 1.5 * hits / len(dirs)) ** 1.3
        p = v.co
        # Moss on the faces that look up, in patches, thickest over the mouth and on the boulders'
        # crowns, and none deep in the tunnel.
        patch = noise.noise(p * 0.8) + 0.5 * noise.noise(p * 2.7)
        moss = float(smoothstep(0.15, 0.7, n.z + 0.4 * patch)) * float(smoothstep(-0.3, 0.6, p.z))
        moss *= float(smoothstep(0.15, 0.5, ao))
        damp = 0.7 + 0.3 * float(smoothstep(-0.5, 0.6, p.z))
        stone = np.array([1.0, 0.98, 0.95]) * damp
        green = np.array([0.36, 0.52, 0.16]) * (0.85 + 0.3 * float(smoothstep(-1, 1, patch)))
        colors[v.index, :3] = ao * (stone * (1 - moss) + green * moss)
    bm.free()
    attr = mesh.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    attr.data.foreach_set('color', colors.ravel())
    mesh.color_attributes.active_color = attr
    mesh.shade_smooth()
    mesh.materials.clear()
    mesh.materials.append(mat)
    return obj, sum(len(p.vertices) - 2 for p in mesh.polygons)


# ---------------------------------------------------------------------------------------------
# Sculpted pines
# ---------------------------------------------------------------------------------------------

# The garden's cloud-pruned pines. Each one's trunk and limbs are a raw Tripo3D model, which this
# script finishes: it stands the model at its height with its foot at the middle, drops its loose
# pieces, gives it bark from the model's own maps, and finds its limbs and their ends. The crown is
# a layer of pads of needles for each tier of limbs, along the limbs to their ends: each pad is a
# body of dense needles with needle cards on it, as `pad_bodies`, `crown_cards` and `leaf_part`
# lay them. The bare twig ends outside the layers are cut away.
#   raw      the raw model's file, under the folder of raw models, and sha256 its hash, which the
#            build checks, so a rebuild reads the very file the pine was made from
#   turn     degrees about the vertical axis that turn the model's front toward -y
#   height   the wood's height in meters; sink is how far its foot sits under the ground
#   fan      how `trained` trains the crown flat: the distance from the trunk it leaves alone, the
#            most it lets a limb reach to the front or back past that, and the shares of the reach
#            to the sides it keeps past that, each from the lowest tier to the top; climb, when
#            given, trains the limbs under the crown up into it; wire, when given, levels each
#            tier's limbs at its layer within that many meters of where they leave; rigid is the
#            reach over which the wood moves as one, so a limb keeps its round section
#   wood     the wood's triangles at the full level, then at each lower one
#   limit    the largest surface error a lower level may have, as a share of the height, which
#            `level_error` measures for each level of the wood and of the bodies
#   bark     the bark's mean color in the concept, which the wood's vertex colors bring it to
#   plate    the width of the bark's plates, in meters
#   sway     how far the finished tree winds to its side and to its front, in meters, as `wound` says
#   bare     the share of the wood's height that carries no pad
#   stub     the shortest limb, as a share of the wood's height, that carries a pad; twig is the
#            length of bare wood at a limb's end, as such a share, that `trim_twigs` cuts where no
#            pad grown by snug (2 when not given) in its squared measure holds it, and keep
#            the distance from the trunk's axis within which it looks for the trunk itself, which
#            it never cuts; prune cuts any wood
#            past the pads, as a crown is pruned to its outline, and wood under a pad's outer rim
#            more than drop meters below its underside; girth is how far from the wood that bears a
#            pad the cut keeps wood, at least a limb's width; sag, when given, is how far in meters
#            a pad's limb may dip below where it leaves the trunk and below the pad before the pad
#            counts as a tuft on a hook, which goes
#   gap      the height, as a share of the wood's height, over which the limbs of one tier leave
#   pad      a pad's radius across, in meters, from the lowest tier to the top; taper is how much
#            narrower the pad at a limb's end is, and spacing the gap between pads along a limb as
#            a share of a pad's radius; vary is how much each pad's width and thickness vary at
#            random; crest, when given, tops the trunk with a dome of clumps as wide as its first
#            share of the crown's width, sitting its second share of the height above the layer
#            below and as tall as its third share of its half width; spread, when given, is
#            the farthest from the trunk's foot a pad sits; span,
#            when given with wire, the shares of the height between which the layers lie
#   inner    the share of a limb's reach, from the trunk, that carries no pad
#   slope    the steepest rise over run of the wood that carries pads along it; flatten is how
#            far each pad moves toward its tier's layer, at the level percentile of the heights of
#            the tier's limb ends
#   flat     a pad's width over its thickness; floor, when given, keeps every pad's underside
#            above that share of the height, deep is the most a pad reaches to the front or back,
#            from the lowest tier to the top, and hold how far, in pad thicknesses, a pad may leave
#            its own wood for its layer
#   rise     how far a pad's middle sits above its layer, in meters; droop, when given, how far a
#            layer falls for each meter out from where its limbs leave, and stagger how far each
#            pad moves up or down at random
#   cards    needle cards at the full level; up and depth place them as `crown_cards` says, and
#            card, lift, scatter, centered, upright, cells, fold, bend, tint and shade shape them as
#            `leaf_part` says
#   body     the size of each pad's body against the pad, thin how much flatter it is, and so how
#            much lower it lies under the needles; bodies gives its sides around and its
#            rows up at the full level and each lower one, and below those the triangles that all
#            the bodies together are cut to, underside how much darker its underside
#            is, and core its light against the cards', low where it should read as the shade between
#            the leaves and not as a surface of its own
# The tall trunk, which the wide pine and the narrow one are both finished from.
TALL_TRUNK = dict(
    raw='pine-tall/model.glb', sha256='907b52ee4e6bed5b47760243d8f4e917b194c23a962bda28531d47cbc7884cd6',
    turn=-90, height=7.5, sink=0.08, limit=0.06, bark=(0.27, 0.205, 0.165), plate=0.12, sway=(0.34, 0.12),
)
PINES = {
    'pine-tall': dict(
        TALL_TRUNK, wood=(14000, 6500, 4500, 1500, 500),
        fan=(0.3, (3.6, 3.0, 2.4), (0.65, 1.65, 2.0, 1.75, 1.5)), wire=0.6, span=(0.42, 0.86), rigid=0.3, climb=(0.25, 0.6, 0.4, 0.0), bare=0.38, stub=0.12, twig=0.12, snug=1.0, tubes=True,
        keep=0.45, girth=0.08, drop=0.5, sag=0.2, prune=True, gap=0.11, pad=(0.75, 0.95, 0.75), vary=0.45, crest=(0.32, 0.0, 0.33),
        taper=0.6, spacing=1.5, slope=1.5, flatten=0.9, hold=0.9, level=50, floor=0.3, deep=(1.4,), flat=3.2, rise=0.1, droop=0.1, stagger=0.1,
        inner=0.1,
        body=0.66, thin=0.6, core=0.28, bodies=((10, 5), (6, 3), (5, 2), 480, 160), underside=0.3,
        cards=2100, up=0.5, depth=0.45, card=0.5, lift=0.3, scatter=0.25, centered=0.25, upright=0.7, cells=(0, 1, 2),
        fold=0.06, bend=0.55, tint=(0.585, 0.823, 0.518), shade=0.5,
    ),
    'pine-low': dict(
        raw='pine-low/model.glb', sha256='0220c9fd94322434bc66b47af260208f4e9ad72e964db39c67ef41973101569f',
        turn=-90, height=3.4, sink=0.15, wood=(8000, 3000, 1000, 350, 120), limit=0.06, bark=(0.26, 0.195, 0.155), plate=0.085, sway=(0.12, 0.05),
        fan=(0.3, (0.8,), (0.50,)), rigid=0.25, climb=(0.3, 0.3, 1.5, 0.35), bare=0.3, stub=0.12, twig=0.25, keep=0.3, girth=0.12, drop=0.08, sag=0.3, prune=True,
        gap=0.055, pad=(0.5, 0.38), taper=0.7, spacing=1.6, slope=2.0, flatten=0.8, hold=1.0, level=70,
        floor=0.3, spread=2.0, deep=(0.5,), flat=2.6, rise=0.1, droop=0.3, stagger=0.06, inner=0.0,
        body=0.62, thin=0.6, core=0.28, bodies=((10, 5), (6, 3), (5, 2), 480, 160), underside=0.3,
        cards=2000, up=0.5, depth=0.45, card=0.4, lift=0.3, scatter=0.25, centered=0.25, upright=0.7, cells=(0, 1, 2),
        fold=0.08, bend=0.55, tint=(0.43, 0.55, 0.35), shade=0.5,
    ),
    # The concept's top pine: the tall trunk with its limbs kept short, broad from its rounded top
    # down, about four fifths as wide as it is tall.
    'pine-narrow': dict(
        TALL_TRUNK, height=7.1, wood=(12000, 4500, 1500, 500),
        fan=(0.3, (1.4, 1.2, 1.0), (0.55, 1.0, 1.55, 1.55, 1.55)), wire=0.5, span=(0.4, 0.82), rigid=0.3, climb=(0.25, 0.6, 0.4, 0.0), bare=0.38, stub=0.12, twig=0.16, snug=1.0,
        keep=0.45, girth=0.1, drop=0.4, sag=0.3, prune=True, cap=False, gap=0.085, pad=(0.5, 0.75, 0.62), vary=0.45, crest=(0.6, 0.0, 0.45),
        taper=0.4, spacing=1.8, slope=2.5, flatten=0.5, hold=0.9, level=50, floor=0.37, deep=(0.8,), flat=3.1, rise=0.1, droop=0.12, stagger=0.1,
        inner=0.1,
        body=0.66, thin=0.6, core=0.28, bodies=((10, 5), (6, 3), (5, 2), 560), underside=0.3,
        cards=1600, up=0.5, depth=0.45, card=0.5, lift=0.3, scatter=0.25, centered=0.25, upright=0.7, cells=(0, 1, 2),
        fold=0.06, bend=0.55, tint=(0.657, 0.740, 0.622), shade=0.5,
    ),
}

# The needles' colors: a dark blue-green, which the low pine's tint makes a little yellower.
NEEDLE_TONES = ((0.38, 0.46, 0.37), (0.41, 0.49, 0.36))
NEEDLE_TWIG = (0.25, 0.2, 0.15)


def pine_atlas(size, rng, tones):
    """
    A pine's needles in two tones: three cells of a branched twig from the middle of the bottom
    edge, with an upward fan of a few long, stiff needles at each twig's end, dark at the twig and
    lighter at the tips. The needles are few and stand well apart, so the sky still shows between them
    where a card covers a few dozen pixels, and a fan never closes into a leaf. The last cell is the
    opaque mat of short needles that the pads' bodies wear, as `needle_atlas` paints it.
    """
    cell, offsets = cells(size)
    out = needle_atlas(size, rng, tones, NEEDLE_TWIG, mat=True)
    for oy, ox in offsets[:3]:
        tile = np.zeros((cell, cell, 4), np.float32)
        fans = [((0.5, 0.4), 0.0, 9, 0.56), ((0.3, 0.1), 0.65, 7, 0.5), ((0.7, 0.12), -0.65, 7, 0.5)]
        for (x, y), turn, count, reach in fans:
            x, y, turn = x + rng.normal(0, 0.03), y + rng.normal(0, 0.02), turn + rng.normal(0, 0.1)
            paint_line(tile, (0.5, 0.0), (x, y), 0.009, NEEDLE_TWIG)
            tuft = 0.85 + 0.3 * rng.random()
            for j in range(count):
                a = math.pi / 2 + turn + 1.2 * (2 * (j + 0.35 + 0.3 * rng.random()) / count - 1)
                long = reach * (0.75 + 0.25 * rng.random())
                at = [(x + math.cos(a) * long * t, y + math.sin(a) * long * t) for t in (0.0, 0.3, 1.0)]
                at = [(min(0.98, max(0.02, u)), min(0.98, max(0.02, v))) for u, v in at]
                tone = np.array(tones[j % 2]) * tuft * (0.85 + 0.3 * rng.random())
                paint_line(tile, at[0], at[1], 0.006, tone * 0.75)
                paint_line(tile, at[1], at[2], 0.0125, tone * 1.1)
        out[oy:oy + cell, ox:ox + cell] = tile
    return dilate(out)


def texel_places(obj, size):
    """The point of the object's surface, in meters, at each texel of a map of `size` texels, and which texels hold one."""
    mesh = obj.data
    mesh.calc_loop_triangles()
    corners = np.empty(len(mesh.loop_triangles) * 3, np.int32)
    mesh.loop_triangles.foreach_get('loops', corners)
    vertices = np.empty(len(mesh.loops), np.int32)
    mesh.loops.foreach_get('vertex_index', vertices)
    uv = np.empty(len(mesh.loops) * 2, np.float32)
    mesh.uv_layers[0].data.foreach_get('uv', uv)
    corners = corners.reshape(-1, 3)
    at = uv.reshape(-1, 2)[corners] * size
    co = positions(mesh)[vertices][corners]
    a, b = at[:, 1] - at[:, 0], at[:, 2] - at[:, 0]
    area = 0.5 * np.abs(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0])
    which = np.repeat(np.arange(len(corners)), np.minimum(np.ceil(area * 5).astype(int) + 3, 20000))
    r = np.random.default_rng(SEED).random((len(which), 2))
    r = np.where(r.sum(axis=1, keepdims=True) > 1, 1 - r, r)
    share = np.stack([1 - r.sum(axis=1), r[:, 0], r[:, 1]], axis=1)[..., None]
    texel = np.clip((at[which] * share).sum(axis=1).astype(int), 0, size - 1)
    places = np.zeros((size, size, 3))
    held = np.zeros((size, size), bool)
    places[texel[:, 1], texel[:, 0]] = (co[which] * share).sum(axis=1)
    held[texel[:, 1], texel[:, 0]] = True
    return places, held


def plated(obj, maps, size, plate):
    """
    Lays an old pine's bark over a raw trunk's maps: long plates about `plate` meters across, each a
    little lighter or darker than the next, with dark, deep cracks between them. The plates lie on the
    trunk itself, so no seam of the texture cuts one.
    """
    def shrink(texels):
        while texels.shape[0] > size:
            texels = half(texels)
        return texels.copy()

    places, held = texel_places(obj, size)
    p = places / np.array([plate, plate, 2.2 * plate])
    p += 0.35 * np.sin(p[..., [1, 2, 0]] * 1.7 + np.array([0.3, 1.1, 2.0]))
    # Slower waves pull the plates to uneven sizes, so they never read as a pattern.
    p += 0.8 * np.sin(p[..., [2, 0, 1]] * 0.55 + np.array([1.9, 0.4, 2.7]))
    weather = 0.5 + 0.25 * np.sin(places[..., 2] * 2.3 + 1.7 * np.sin(places[..., 0] * 5)) + 0.25 * np.sin(places[..., 1] * 7 + places[..., 2])
    base = np.floor(p).astype(np.int64)
    nearest, second = np.full(p.shape[:2], 9.0), np.full(p.shape[:2], 9.0)
    tone = np.zeros(p.shape[:2])
    for step in np.ndindex(3, 3, 3):
        c = base + np.array(step) - 1
        seed = (c[..., 0] * 73856093 ^ c[..., 1] * 19349663 ^ c[..., 2] * 83492791) & 0x7FFFFFFF
        jitter = np.stack([(seed * k % 1009) / 1009 for k in (1, 7, 31)], axis=-1)
        d = np.linalg.norm(c + jitter - p, axis=-1)
        closer = d < nearest
        second = np.where(closer, nearest, np.minimum(second, d))
        tone = np.where(closer, (seed * 53 % 997) / 997, tone)
        nearest = np.minimum(nearest, d)
    rise = smoothstep(0.02, 0.3, second - nearest)
    rise = np.where(held, rise, 1.0)
    color = shrink(maps['Base Color'])
    warm = np.stack([0.97 + 0.08 * tone, np.full_like(tone, 0.96), 0.97 - 0.05 * tone], axis=-1)
    color[..., :3] *= (0.3 + 0.7 * rise)[..., None] * np.where(held[..., None], warm * (0.55 + 0.3 * tone + 0.4 * weather)[..., None], 1.0)
    out = {**maps, 'Base Color': color}
    if maps['Normal'] is not None:
        raw = shrink(maps['Normal'])
        cracks = normal_map(rise, 5)[..., :3] * 2 - 1
        slopes = raw[..., :3] * 2 - 1
        slopes[..., :2] += cracks[..., :2] / np.maximum(cracks[..., 2:3], 0.2)
        raw[..., :3] = slopes / np.linalg.norm(slopes, axis=-1, keepdims=True) * 0.5 + 0.5
        out['Normal'] = raw
    if maps['Roughness'] is not None:
        out['Roughness'] = shrink(maps['Roughness'])
    return out


def import_raw(path, name, height, turn, sink=0.0, gap=0.03):
    """
    Imports a raw model as one object: every part's transform baked into its vertices, the parts
    joined, doubled vertices merged, and each loose part that stands more than `gap` meters clear
    of the rest dropped. The object is turned by `turn` degrees about the vertical axis, scaled to
    `height` meters and moved so its foot stands at the origin, `sink` meters into the ground. It
    returns the object, with no material, and the texels of its material's color, normal and
    roughness maps.

    The importer reuses a node group of the name that `occlusion_output` gives, and needs sockets
    that group lacks, so the group steps aside while the import runs. The imported materials and
    their group then go, so the export meets only this script's own.
    """
    group_name = 'glTF Material Output'
    own = bpy.data.node_groups.get(group_name)
    if own is not None:
        own.name = f'{group_name} (own)'
    materials, groups = set(bpy.data.materials), set(bpy.data.node_groups)
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    added = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in added if o.type == 'MESH']
    if not meshes:
        raise SystemExit(f'{path} holds no mesh')
    worlds = [(o, o.matrix_world.copy()) for o in meshes]
    for o, world in worlds:
        if o.data.users > 1:
            o.data = o.data.copy()
        o.data.transform(world)
    for o, _ in worlds:
        o.parent = None
        o.matrix_world = Matrix.Identity(4)
    for o in added:
        if o.type != 'MESH':
            bpy.data.objects.remove(o)
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = obj.data.name = name
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    drop_loose(bm, gap)
    bm.to_mesh(obj.data)
    bm.free()
    mesh = obj.data
    mesh.transform(Matrix.Rotation(math.radians(turn), 4, 'Z'))
    co = positions(mesh)
    low, high = co.min(axis=0), co.max(axis=0)
    # The foot is the middle of the lowest few centimeters of the trunk.
    foot = co[co[:, 2] < low[2] + 0.02 * (high[2] - low[2])].mean(axis=0)
    mesh.transform(Matrix.Translation((0, 0, -sink)) @ Matrix.Scale(height / float(high[2] - low[2]), 4) @ Matrix.Translation((-foot[0], -foot[1], -low[2])))
    mesh.update()
    bsdf = next(n for n in obj.material_slots[0].material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    maps = {key: texels_behind(bsdf.inputs[key]) for key in ('Base Color', 'Normal', 'Roughness')}
    mesh.materials.clear()
    for mat in set(bpy.data.materials) - materials:
        bpy.data.materials.remove(mat)
    for group in set(bpy.data.node_groups) - groups:
        bpy.data.node_groups.remove(group)
    if own is not None:
        own.name = group_name
    return obj, maps


def drop_loose(bm, gap, smallest=0):
    """
    Deletes each loose part of a mesh that stands more than `gap` clear of its largest part, as a
    generated model can leave a piece of wood floating beside the trunk, and each part of fewer than
    `smallest` vertices wherever it stands. A larger part that touches the rest stays.
    """
    bm.verts.ensure_lookup_table()
    seen, parts = set(), []
    for v in bm.verts:
        if v.index in seen:
            continue
        seen.add(v.index)
        part, stack = [], [v]
        while stack:
            x = stack.pop()
            part.append(x)
            for e in x.link_edges:
                o = e.other_vert(x)
                if o.index not in seen:
                    seen.add(o.index)
                    stack.append(o)
        parts.append(part)
    parts.sort(key=len, reverse=True)
    tree = KDTree(len(parts[0]))
    for v in parts[0]:
        tree.insert(v.co, v.index)
    tree.balance()
    loose = [v for part in parts[1:] if len(part) < smallest or min(tree.find(v.co)[2] for v in part) > gap for v in part]
    bmesh.ops.delete(bm, geom=loose, context='VERTS')


def positions(mesh):
    co = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get('co', co)
    return co.reshape(-1, 3).astype(np.float64)


def texels_behind(socket):
    """The texels of the image that feeds a material's socket, through any nodes between them."""
    node = socket.links[0].from_node if socket.links else None
    while node is not None and node.type != 'TEX_IMAGE':
        linked = [i for i in node.inputs if i.links]
        node = linked[0].links[0].from_node if linked else None
    if node is None:
        return None
    w, h = node.image.size
    return np.array(node.image.pixels[:], np.float32).reshape(h, w, -1)


def raw_bark(maps, name, size):
    """
    The bark of a raw model, from its own maps, each shrunk to `size` texels: its color, its
    normal map, and its roughness packed with full occlusion and no metal, as `orm` packs them.
    """

    color, normal, rough = maps['Base Color'], maps['Normal'], maps['Roughness']
    # The texels outside the model's UV islands are black; each map spreads its islands' texels
    # into them, so a seam that the cut to fewer triangles moves never samples black.
    used = (color[..., :3].sum(axis=2) > 0.03).astype(np.float32)[..., None]

    def shrink(texels):
        if texels.shape[:2] == used.shape[:2]:
            texels = dilate(np.concatenate([texels[..., :3], used], axis=2))
        while max(texels.shape[:2]) > size:
            texels = half(texels)
        return texels

    if rough is not None:
        rough = shrink(rough)[..., 1]
    return material(
        f'bark-{name}',
        image(f'bark-{name}-color', shrink(color)[..., :3]),
        image(f'bark-{name}-normal', shrink(normal)[..., :3], 'Non-Color') if normal is not None else None,
        image(f'bark-{name}-orm', orm(np.ones(rough.shape), rough), 'Non-Color') if rough is not None else None,
    )


def limb_ends(co, edges, cell, radius):
    """
    The ends of a tree's limbs, and each vertex's limb, from the distance along the wood from its
    foot: the wood's vertices fall into cells of `cell` meters, each cell links to the 26 around
    it and to the cells that the mesh's edges join it to, and the distance runs through the links
    from the cells at the foot. A part of the wood that no link reaches links to the nearest cell
    that one does, the nearest part first. A limb's end is a cell farther along the wood than every
    cell within `radius` of it.

    It returns the ends' cells, each vertex's cell, the cells' middles, their distances, the cell
    that each cell's shortest path comes from, the end each cell leads to, and each cell's links.
    """
    keys = np.floor(co / cell).astype(np.int64)
    cells_of, inverse = np.unique(keys, axis=0, return_inverse=True)
    inverse = inverse.ravel()
    count = len(cells_of)
    middles = np.zeros((count, 3))
    np.add.at(middles, inverse, co)
    middles /= np.bincount(inverse, minlength=count)[:, None]
    index = {tuple(k): i for i, k in enumerate(cells_of.tolist())}
    steps = [(dx, dy, dz) for dx in (-1, 0, 1) for dy in (-1, 0, 1) for dz in (-1, 0, 1) if (dx, dy, dz) != (0, 0, 0)]
    around = []
    for k in cells_of.tolist():
        near = [index.get((k[0] + dx, k[1] + dy, k[2] + dz)) for dx, dy, dz in steps]
        around.append({n for n in near if n is not None})
    for a, b in inverse[edges]:
        if a != b:
            around[a].add(int(b))
            around[b].add(int(a))
    distance = np.full(count, np.inf)
    parent = np.full(count, -1)
    heap = []
    floor = middles[:, 2].min()
    for i in np.where(middles[:, 2] < floor + 2 * cell)[0]:
        distance[i] = 0.0
        heap.append((0.0, int(i)))
    heapq.heapify(heap)

    def run():
        while heap:
            d, i = heapq.heappop(heap)
            if d > distance[i]:
                continue
            for n in around[i]:
                step = d + float(np.linalg.norm(middles[n] - middles[i]))
                if step < distance[n]:
                    distance[n] = step
                    parent[n] = i
                    heapq.heappush(heap, (step, n))

    run()
    while not np.isfinite(distance).all():
        reached = np.where(np.isfinite(distance))[0]
        tree = KDTree(len(reached))
        for i in reached:
            tree.insert(middles[i], int(i))
        tree.balance()
        gap, i, near = min((d, int(i), n) for i in np.where(~np.isfinite(distance))[0] for _, n, d in [tree.find(middles[i])])
        distance[i] = distance[near] + gap
        parent[i] = near
        heapq.heappush(heap, (distance[i], i))
        run()
    # Ends: first the cells farther than every cell they link to, then those that are farthest
    # within the radius, the farthest first, each the only end within the radius.
    tree = KDTree(count)
    for i in range(count):
        tree.insert(middles[i], i)
    tree.balance()
    ends = []
    for i in np.argsort(-distance):
        if any(distance[n] > distance[i] for n in around[i]):
            continue
        if any(distance[n] > distance[i] for _, n, _ in tree.find_range(middles[i], radius)):
            continue
        if all((middles[i] - middles[e]) @ (middles[i] - middles[e]) > radius * radius for e in ends):
            ends.append(int(i))
    # The end each cell leads to: the farthest cell past it on the paths that run through it.
    farthest = np.arange(count)
    for i in np.argsort(-distance):
        p = parent[i]
        if p >= 0 and distance[farthest[i]] > distance[farthest[p]]:
            farthest[p] = farthest[i]
    tree = KDTree(len(ends))
    for k, e in enumerate(ends):
        tree.insert(middles[e], k)
    tree.balance()
    limb = np.array([tree.find(middles[farthest[i]])[1] for i in range(count)])
    return ends, inverse, middles, distance, parent, limb, around


def limb_starts(ends, distance, limb):
    """The cell where each limb leaves its parent: its cell nearest the foot along the wood."""
    starts = []
    for k in range(len(ends)):
        cells_k = np.where(limb == k)[0]
        starts.append(int(cells_k[np.argmin(distance[cells_k])]) if len(cells_k) else ends[k])
    return starts


def limb_phases(ends, starts, distance, parent, limb):
    """
    Each cell's phase: 0 at the foot, and along each limb from its parent's phase where it leaves
    its parent to its own at its end, so neighboring vertices never flutter apart. Limb k's own
    phase is that of branch k + 1, which its pad carries too.
    """
    phase = np.zeros(len(distance))
    for k in sorted(range(len(ends)), key=lambda k: distance[starts[k]]):
        cells_k = np.where(limb == k)[0]
        start = starts[k]
        before = phase[parent[start]] if parent[start] >= 0 else 0.0
        span = max(distance[ends[k]] - distance[start], 1e-3)
        ramp = np.clip((distance[cells_k] - distance[start]) / span, 0, 1)
        phase[cells_k] = before + (branch_phase(k + 1) - before) * ramp
    return phase


def root_path(cell, parent):
    """The cells from the foot to a cell, along the wood."""
    path = []
    while cell >= 0:
        path.append(int(cell))
        cell = parent[cell]
    return path[::-1]


def runs_level(p, q, slope):
    """True where the wood from `p` to `q` rises no steeper than `slope`, as rise over run."""
    return abs(p[2] - q[2]) < slope * math.hypot(p[0] - q[0], p[1] - q[1])


def profile(values, share):
    """A value that runs through `values` evenly from a share of 0 to a share of 1."""
    return np.interp(share, np.linspace(0.0, 1.0, len(values)), values)


def pine_tiers(spec, ends, starts, middles, distance, parent):
    """
    The pine's tiers of limbs and the height of each tier's layer. A limb leaves the trunk where
    the wood from the foot to its end first runs no steeper than `slope`, above the bare trunk, and
    its tier is the height where it leaves: the limbs that leave within `gap` above the lowest of a
    tier share it. A limb shorter than `stub` is a stub or a twig and has no tier. Each tier is a
    list of (the height where a limb leaves, the limb, its cells from there to its end). A tier's
    layer lies at the `level` percentile of the heights of its limbs' ends; with `wire`, the layers
    are spread evenly from the lowest to the highest, or between the shares of the height that
    `span` gives, so the gaps between them are even.
    """
    height = spec['height']
    low = spec['bare'] * height
    kept = [
        k for k, e in enumerate(ends)
        if middles[e][2] > low and distance[e] - distance[starts[k]] > spec['stub'] * height
    ]
    limbs = []
    for k in kept:
        path = root_path(ends[k], parent)
        points = middles[path]
        along = distance[path]
        leave = len(path) - 2
        for j in range(len(path) - 1):
            if points[j][2] < 0.9 * low:
                continue
            q = points[min(int(np.searchsorted(along, along[j] + spec['spacing'] * spec['pad'][-1])), len(path) - 1)]
            if runs_level(points[j], q, spec['slope']):
                leave = j
                break
        limbs.append((points[leave][2], k, path[leave:]))
    limbs.sort()
    tiers = []
    for limb_entry in limbs:
        if tiers and limb_entry[0] - tiers[-1][0][0] < spec['gap'] * height:
            tiers[-1].append(limb_entry)
        else:
            tiers.append([limb_entry])
    levels = [float(np.percentile([middles[ends[k]][2] for _, k, _ in tier], spec['level'])) for tier in tiers]
    if 'wire' in spec and len(levels) > 1:
        low_level, high_level = (np.array(spec['span']) * height) if 'span' in spec else (min(levels), max(levels))
        levels = list(np.linspace(low_level, high_level, len(levels)))
    return tiers, levels


def wired(middles, tiers, levels, distance, limb, spec):
    """
    How far each cell of the wood rises or falls as a gardener wires a pruned pine's limbs: past
    the point where a limb leaves, its middle line eases to its tier's layer within `wire` meters
    out, and the layer falls by `droop` meters for each meter farther out, so a layer droops toward
    its ends. Each cell moves as the middle line does at its distance along the wood, so the limb
    keeps its section.
    """
    rise = np.zeros(len(middles))
    for tier, level in zip(tiers, levels):
        for _, k, cells in tier:
            along = distance[cells]
            mine = np.where((limb == k) & (distance >= along[0]))[0]
            line = np.interp(distance[mine], along, middles[cells, 2])
            out = np.hypot(*(middles[mine, :2] - middles[cells[0], :2]).T)
            rise[mine] = (level - spec.get('droop', 0.0) * out - line) * smoothstep(0.0, spec['wire'], out)
    return rise


def pine_pads(spec, tiers, levels, ends, middles, distance, axis, rng):
    """
    The pine's crown: a layer of pads for each tier of limbs. Along the wood from `inner` of the
    way out to each limb's end, a pad sits wherever the wood runs no steeper than `slope`, every
    `spacing` of a pad's width, and one at the end, so each layer breaks into clumps. `flatten`
    moves each pad toward its tier's layer by no more than `hold` times its thickness, so a tier
    reads as one plate across the trunk that still carries every limb, and the limbs show bare in
    the gaps between the plates. A `floor`, as a share of the height, keeps every pad's underside
    above it, and no pad sits farther than `spread`, when given, from the trunk's foot. A pad's
    width runs through `pad` and the most it reaches to the front or the back through `deep`, from
    the lowest tier to the top; it narrows by `taper` toward the limb's end, so a layer thins to a
    tip, and its width and its thickness each vary at random by up to `vary` of themselves, so a
    layer reads as clumps of several sizes. With `crest`, a dome of five clumps tops the trunk:
    as wide as the first share of the crown's width, highest in the middle, with its underside
    the second share of the height above the layer below, so it sits on that layer, and as tall
    as the third share of its half width. It returns
    the crown and the cell of wood that bears each pad.
    """
    height = spec['height']
    low = spec['bare'] * height
    plant = Plant()
    bearers = []
    high = max(middles[ends[k]][2] for tier in tiers for _, k, _ in tier)
    slope, foot = axis
    vary = spec.get('vary', 0.0)
    starts = []
    for tier, level_z in zip(tiers, levels):
        starts.append(len(plant.pads))
        share = (level_z - low) / max(high - low, 1e-3)
        across = float(profile(spec['pad'], share))
        deep = float(profile(spec['deep'], share))
        for _, k, cells in tier:
            points = middles[cells]
            # How far out along its limb each point lies, from 0 where the limb leaves to 1 at its farthest.
            out = np.hypot(points[:, 0] - points[0, 0], points[:, 1] - points[0, 1])
            out = out / max(out.max(), 1e-3)
            along = distance[cells] - distance[cells[0]]
            mark = along[-1]
            first = True
            while mark >= 0:
                j = min(int(np.searchsorted(along, mark)), len(points) - 1)
                p = points[j]
                q = points[int(np.searchsorted(along, max(mark - spec['spacing'] * across, 0)))]
                level = runs_level(p, q, spec['slope'])
                size = across * (1 - spec['taper'] * out[j]) * (1 + vary * (2 * rng.random() - 1))
                thick = size / spec['flat'] * (1 + vary * (2 * rng.random() - 1))
                # The pad moves toward its layer, which droops as the wood does, but never so far that
                # it lets go of its own wood; then it moves up or down by up to `stagger`, so one
                # layer's clumps sit at different heights.
                target = level_z - spec.get('droop', 0.0) * math.hypot(*(p[:2] - points[0, :2]))
                shift = float(np.clip((target - p[2]) * spec['flatten'], -spec['hold'] * thick, spec['hold'] * thick))
                z = p[2] + shift + spec['rise'] + spec.get('stagger', 0.0) * (2 * rng.random() - 1)
                # A crown with a floor keeps every pad's underside above it, so its lower edge is level.
                if 'floor' in spec:
                    z = max(z, spec['floor'] * height + thick)
                # Limbs that share a stretch of wood share its pads: a pad within a little more
                # than a pad's width at the same height takes the place, so clumps keep sky between
                # them.
                taken = any(
                    math.hypot(c.x - p[0], c.y - p[1]) < 1.25 * size and abs(c.z - z) < r.z
                    for c, r, _ in plant.pads
                )
                inward = math.hypot(*(p[:2] - foot)) <= spec.get('spread', math.inf)
                if (first or (level and p[2] > low and out[j] >= spec['inner'])) and inward and not taken:
                    plant.pad((p[0], p[1], z), (size, min(size, deep), thick), k + 1)
                    bearers.append(int(cells[j]))
                first = False
                mark -= spec['spacing'] * across
    top_pads = len(plant.pads) - starts[-1]
    crest = 0
    if 'crest' in spec and len(tiers) > 1:
        left = min(c.x - r.x for c, r, _ in plant.pads)
        right = max(c.x + r.x for c, r, _ in plant.pads)
        share, gap, rise = spec['crest']
        radius = share * (right - left) / 2
        size = 0.45 * radius
        # The dome's underside sits just above the layer below the top tier, so the top reads as
        # one rounded clump on the crown, not a disc held up on bare wood. Each clump is borne by
        # the top tier's wood nearest it.
        below = plant.pads[starts[-2]:starts[-1]]
        base = max((c.z + r.z for c, r, _ in below), default=levels[-2] + spec['rise']) + gap * height
        # The dome rises by the crest's third share of its half width.
        half = rise * radius
        x, y = base * slope + foot
        wood = np.array([c for _, _, cells in tiers[-1] for c in cells])
        for across, up in ((-0.7, 0.55), (-0.35, 0.8), (0.0, 1.0), (0.35, 0.8), (0.7, 0.55)):
            middle = np.array((x + across * radius, y, base + up * half))
            plant.pad(tuple(middle), (size, min(size, spec['deep'][-1]), up * half), tiers[-1][0][1] + 1)
            bearers.append(int(wood[np.argmin(np.linalg.norm(middles[wood] - middle, axis=1))]))
            crest += 1
    return plant, bearers, crest, top_pads


def held(points, pads, grow):
    """True where a point lies inside one of the pads, each grown `grow` times in its squared measure."""
    inside_any = np.zeros(len(points), bool)
    for c, r, _ in pads:
        inside_any |= (((points - np.array(c)) / np.array(r)) ** 2).sum(axis=1) < grow
    return inside_any


def roomy(pads):
    """
    The pads, each at least a third as thick as it is wide, for finding the wood that belongs to
    one: a flat pad rests on its limb, so the limb's end lies just under it and not inside it.
    """
    return [(c, Vector((r.x, r.y, max(r.z, 0.33 * min(r.x, r.y)))), n) for c, r, n in pads]


def cap_trunk(plant, spec, middles, limb, axis):
    """
    Hides the trunk's top end in a pad, as a pruned pine's leader ends inside its top layer, when
    no pad holds it yet: the top cell within `keep` of the trunk's axis carries a pad as wide as
    the top tier's. With `cap` false the raw trunk is instead cut into the dome's lower third, so
    no cap pad hides its torn tip. It returns that cell, or None when no pad is needed.
    """
    if not spec.get('cap', True):
        return None
    slope, foot = axis
    trunk = np.where(np.hypot(*(middles[:, :2] - (middles[:, 2:3] * slope + foot)).T) < spec['keep'])[0]
    top = trunk[np.argmax(middles[trunk, 2])]
    if held(middles[top:top + 1], plant.pads, 1.0)[0]:
        return None
    size = spec['pad'][-1]
    plant.pad(tuple(middles[top]), (size, min(size, spec['deep'][-1]), size / spec['flat']), int(limb[top]) + 1)
    return int(top)


def trunk_cells(middles, axis, keep, cell):
    """
    True for the cells of the trunk itself. In each band of height, the cells within `keep` of the
    trunk's axis give the trunk's own middle, their median place across, and its radius, their
    median distance from that middle; a cell within one and a half of that radius is the trunk's.
    The axis is a straight line, and the trunk bends away from it, so its middle is found anew in
    each band.
    """
    slope, foot = axis
    z = middles[:, 2]
    near = np.hypot(*(middles[:, :2] - (middles[:, 2:3] * slope + foot)).T) < keep
    trunk = np.zeros(len(middles), bool)
    band = 4 * cell
    for low in np.arange(z.min(), z.max(), band):
        inside = (z >= low) & (z < low + band)
        candidates = middles[inside & near, :2]
        if len(candidates) < 4:
            continue
        middle = np.median(candidates, axis=0)
        radius = float(np.median(np.hypot(*(candidates - middle).T)))
        trunk |= inside & (np.hypot(*(middles[:, :2] - middle).T) < 1.5 * radius)
    return trunk


def hooked(plant, bearers, spec, middles, parent, trunk):
    """
    True for each pad whose own limb hangs on a hook: from where it leaves the trunk, the limb dips
    more than `sag` below both that point and the pad's underside before it turns up to the pad, as
    a limb that hangs under the crown and ends in a tuft does.
    """
    out = []
    for (c, r, _), b in zip(plant.pads, bearers):
        path = [i for i in root_path(b, parent) if not trunk[i]]
        lowest = min((middles[i][2] for i in path), default=math.inf)
        out.append(bool(path) and lowest < min(middles[path[0]][2], c.z - r.z) - spec['sag'])
    return out


def trim_twigs(obj, plant, bearers, spec, ends, inverse, middles, distance, parent, around, cell, axis, protect=0):
    """
    Prunes the wood to the crown, cell by cell of the wood, so each cut runs across a limb and
    leaves no torn piece:
    - the wood that bears the pads is the path from the foot to each pad's own cell, and a cell
      stays only where such wood lies within `girth` of it, as far along from the foot or
      farther: so each limb ends at its last pad, and a limb that bears none goes back to the
      wood it leaves, even where it reaches into another limb's pads;
    - a bare twig, the last `twig` of the wood's height before a limb's end, goes where no pad
      grown by `snug` in its squared measure (2 when not given) holds it, above the bare trunk;
    - with `prune`, any wood that reaches out past the pads goes, and so does wood under a pad's
      outer rim that hangs more than `drop` below its underside;
    - with `sag`, a pad on a limb that hangs on a hook goes, as `hooked` finds it, and its limb
      with it when it bears no other pad;
    - nothing else of the trunk itself, as `trunk_cells` finds it, or in the lowest tenth of the
      height is cut, so the trunk and its foot never show a hole, and a limb cut back to the trunk
      leaves no stub;
    - all wood above the middle of the highest pad goes, so the trunk's top ends inside a pad; under
      a domed top, all wood above the dome's lower third goes, so the raw trunk's torn top goes;
    - wood that the cuts part from the foot goes, whatever its size.
    Each cut end is closed, and a pad left with no wood in or near it goes, unless it rests on a
    pad that keeps its wood.
    """
    height = spec['height']
    trunk = trunk_cells(middles, axis, spec['keep'], cell)
    if 'sag' in spec:
        keep = [not h for h in hooked(plant, bearers, spec, middles, parent, trunk)]
        # The top tier's clumps and the dome's sit above the wood that bears them by design, so
        # they are not hooks; a tuft dropped there would take the top of the crown with it.
        for k in range(max(0, len(keep) - protect), len(keep)):
            keep[k] = True
        plant.pads = [pad for pad, k in zip(plant.pads, keep) if k]
        bearers = [b for b, k in zip(bearers, keep) if k]
    tips = KDTree(len(middles))
    count = 0
    for e in ends:
        for c in root_path(e, parent):
            if distance[e] - distance[c] < spec['twig'] * height:
                tips.insert(middles[c], c)
                count += 1
    tips.balance()
    near = np.array([count > 0 and tips.find(m)[2] < 1.5 * cell for m in middles])
    z = middles[:, 2]
    clear = ~trunk & (z > 0.1 * height)
    bearing = sorted({c for b in bearers for c in root_path(b, parent)})
    tree = KDTree(len(bearing))
    for i in bearing:
        tree.insert(middles[i], i)
    tree.balance()
    borne = np.array([
        any(distance[n] >= distance[i] - cell for _, n, _ in tree.find_range(middles[i], spec['girth']))
        for i in range(len(middles))
    ])
    # Wood above the middle of the highest pad goes, the trunk's top too, so the trunk ends
    # inside its top pad; under a domed top only the trunk's own torn top goes, cut into the dome's
    # lower third, so the wood that bears the dome's clumps stays.
    c, r, _ = max(plant.pads, key=lambda pad: pad[0].z)
    gone = (z > c.z - (2 / 3 * r.z if 'crest' in spec else 0.0)) | (clear & (
        ~borne | (~held(middles, roomy(plant.pads), spec.get('snug', 2.0)) & (z > spec['bare'] * height) & near)
    ))
    if spec.get('prune'):
        # The crown is pruned to its outline: no wood reaches out past its pads, nor hangs far
        # below the rim of the pad over it.
        under = np.zeros(len(middles), bool)
        for c, r, _ in plant.pads:
            across = ((middles[:, 0] - c.x) / r.x) ** 2 + ((middles[:, 1] - c.y) / r.y) ** 2
            under |= (across < 1.3) & ~((across > 0.5) & (z < c.z - r.z - spec.get('drop', math.inf)))
        gone |= ~under & clear & (z > spec['climb'][0] * height)
    # Only wood that still joins the foot through the cells that stay is kept.
    joined = (z < z.min() + 2 * cell) & ~gone
    stack = list(np.where(joined)[0])
    while stack:
        i = stack.pop()
        for n in around[i]:
            if not joined[n] and not gone[n]:
                joined[n] = True
                stack.append(n)
    cut = ~joined[inverse]
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.verts.ensure_lookup_table()
    open_before = {e.index for e in bm.edges if e.is_boundary}
    bmesh.ops.delete(bm, geom=[bm.verts[i] for i in np.where(cut)[0]], context='VERTS')
    # A piece of the mesh that the cuts part from the trunk goes too, and so does a small scrap.
    drop_loose(bm, 0.03, 400)
    close_cuts(bm, open_before)
    bm.to_mesh(mesh)
    bm.free()
    # A pad whose wood was all cut would float, so it goes too, unless it rests on a pad that
    # keeps its wood, as the side clumps of the top's dome rest on its middle.
    co = positions(mesh)
    borne = [held(co, [pad], 2.0).any() for pad in roomy(plant.pads)]
    plant.pads = [
        pad for pad, own in zip(plant.pads, borne)
        if own or any(kept and held(np.array([pad[0]]), [other], 4.0)[0] for other, kept in zip(plant.pads, borne))
    ]
    return int(cut.sum())


def close_cuts(bm, open_before):
    """
    Closes each hole that a cut opened in the wood with a fan of faces, so no cut limb shows an
    open tube. The new corners take the texture and sway coordinates of their vertices' other
    corners, so a closed end sways with its limb.
    """
    bm.edges.ensure_lookup_table()
    edges = [e for e in bm.edges if e.is_boundary and e.index not in open_before]
    made = set(bmesh.ops.holes_fill(bm, edges=edges, sides=64)['faces'])
    layers = list(bm.loops.layers.uv.values())
    for face in made:
        for loop in face.loops:
            other = next((o for o in loop.vert.link_loops if o.face not in made), None)
            if other is not None:
                for layer in layers:
                    loop[layer].uv = other[layer].uv


def pad_bodies(builder, plant, spec, around, rings):
    """
    The body of each pad: a closed ellipsoid of the needle mat, `body` times the pad's size, under
    its cards, so the gaps between the cards read as dense needles and the crown never shows black
    or sky through a pad. Its underside is up to `underside` darker, as a layer's shade is. It shades and sways as the cards on it do, and a face hidden inside an
    earlier pad's body is left out, so the bodies' union stays closed.
    """
    top, reach = plant_top(plant), plant_reach(plant)
    center = Vector(np.array([tuple(c) for c, _, _ in plant.pads]).mean(axis=0))
    shade = spec.get('shade', 0.35)
    thin = spec.get('thin', 1.0)
    bodies = [(c - Vector((0, 0, 0.35 * (1 - thin) * r.z)), Vector((r.x * spec['body'], r.y * spec['body'], r.z * spec['body'] * thin)))
              for c, r, _ in plant.pads]
    for index, ((c, r), (_, _, branch)) in enumerate(zip(bodies, plant.pads)):
        rows = []
        for i in range(rings + 1):
            t = i / rings
            lift, spread = -math.cos(math.pi * t), math.sin(math.pi * t)
            row = []
            for j in range(around + 1):
                a = 2 * math.pi * j / around
                n = Vector((spread * math.cos(a), spread * math.sin(a), lift))
                # Lumps break the outline, so the body never reads as a smooth ball between the needles.
                rough = 1 + 0.3 * noise.noise(Vector((n.x * 2.3 + index * 5.1, n.y * 2.3, n.z * 2.3)))
                p = c + Vector((n.x * r.x, n.y * r.y, n.z * r.z)) * rough
                normal = Vector((n.x / r.x, n.y / r.y, n.z / r.z)).normalized()
                out = p - center
                out = out.normalized() if out.length > 1e-4 else normal
                rim = min(1.0, (p - center).length / max(reach, 1e-3))
                ao = shade + (1 - shade) * float(smoothstep(-0.7, 0.7, 0.8 * normal.z + 0.5 * rim - 0.1))
                # A layer is lighter on top and darker underneath, which is half of why it reads as a layer.
                ao *= 1 - spec['underside'] * float(smoothstep(0.0, -0.8, normal.z))
                color = tuple(ao * spec.get('core', 0.85) * k for k in spec['tint'])
                sway = (0.75 * max(0.0, p.z) / top + 0.35 * math.hypot(p.x, p.y) / reach, branch_phase(branch))
                uv = (0.52 + 0.46 * j / around, 0.52 + 0.46 * t)
                row.append((builder.vertex(p, uv, color, (normal + out * spec['bend']).normalized(), sway), p))
            rows.append(row)
        hidden = lambda p, index=index: any(inside(p - o, s) < 0.95 for o, s in bodies[:index])
        for lower, upper in zip(rows, rows[1:]):
            for j in range(around):
                quad = (lower[j], lower[j + 1], upper[j + 1], upper[j])
                if not all(hidden(p) for _, p in quad):
                    builder.face(*(k for k, _ in quad))


def linear(srgb):
    """Colors as a texture stores them, in sRGB, made linear."""
    srgb = np.asarray(srgb, np.float64)
    return np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)


def pine_wood(obj, plant, inverse, phase, shade):
    """
    The wood's vertex colors and sway: darker at the foot and under the pads, times `shade`, and
    the sway as the island's wood carries it, with each vertex's phase from its limb.
    """
    mesh = obj.data
    co = positions(mesh)
    top, reach = plant_top(plant), plant_reach(plant)
    ground = smoothstep(0.0, 1.0, co[:, 2])
    under = np.zeros(len(co))
    for c, r, _ in plant.pads:
        inside_across = ((co[:, 0] - c.x) / r.x) ** 2 + ((co[:, 1] - c.y) / r.y) ** 2
        under = np.maximum(under, (inside_across < 1) * (co[:, 2] < c.z) * smoothstep(1.0, 0.3, inside_across))
    light = (0.55 + 0.45 * ground) * (1 - 0.35 * under)
    colors = np.ones((len(co), 4), np.float32)
    colors[:, :3] = light[:, None] * shade[None]
    attr = mesh.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    attr.data.foreach_set('color', colors.ravel())
    mesh.color_attributes.active_color = attr
    weight = np.clip(0.75 * np.maximum(co[:, 2], 0) / top + 0.25 * np.hypot(co[:, 0], co[:, 1]) / reach, 0, 1)
    vertex_sway = np.stack([weight, phase[inverse] % 1.0], axis=1).astype(np.float32)
    loops = np.empty(len(mesh.loops), np.int32)
    mesh.loops.foreach_get('vertex_index', loops)
    uv = mesh.uv_layers[0]
    uv.name = 'UVMap'
    for extra in list(mesh.uv_layers)[1:]:
        mesh.uv_layers.remove(extra)
    sway = mesh.uv_layers.new(name='Sway')
    sway.data.foreach_set('uv', vertex_sway[loops].ravel())
    mesh.uv_layers.active = mesh.uv_layers['UVMap']


# The triangles below which a cut mesh keeps the pieces that the cut parts from it.
LOOSE_TRIANGLES = 1000


def decimated(obj, triangles, name, keep_pieces=0):
    """
    A copy of the object cut to about `triangles` triangles, which keeps its UVs, within 0 to 1, and
    its colors. A cut can part a thin piece of wood from its limb, so only the largest piece, the
    tree, stays. A cut to fewer than `LOOSE_TRIANGLES` parts whole limbs from the trunk, and such a
    level covers a few pixels, where no gap shows, so it keeps every piece.
    """
    if triangles < LOOSE_TRIANGLES:
        keep_pieces = 1
    copy = link(bpy.data.objects.new(name, obj.data.copy()))
    have = sum(len(p.vertices) - 2 for p in copy.data.polygons)
    if have > triangles:
        cut = copy.modifiers.new('decimate', 'DECIMATE')
        cut.ratio = triangles / have
        cut.use_collapse_triangulate = True
        depsgraph = bpy.context.evaluated_depsgraph_get()
        mesh = bpy.data.meshes.new_from_object(copy.evaluated_get(depsgraph))
        copy.modifiers.clear()
        old = copy.data
        copy.data = mesh
        bpy.data.meshes.remove(old)
    bm = bmesh.new()
    bm.from_mesh(copy.data)
    keep_largest_piece(bm, keep_pieces)
    bm.to_mesh(copy.data)
    bm.free()
    # A collapse can carry a texture coordinate just past the edge of its map. The asset tool stores
    # a mesh's coordinates in 16 bits only when all of them lie from 0 to 1, so every level keeps
    # them there, and the levels of one part are stored alike.
    for layer in copy.data.uv_layers:
        uv = np.empty(len(layer.data) * 2, np.float32)
        layer.data.foreach_get('uv', uv)
        layer.data.foreach_set('uv', np.clip(uv, 0.0, 1.0))
    copy.data.name = name
    return copy


def keep_largest_piece(bm, min_faces=0):
    """
    Deletes every piece of a mesh but the largest, where a piece is the faces joined through their
    corners: an edge with no face, or a face of no area, joins nothing that the exported file
    shows. Pieces of at least `min_faces` faces stay, so a rebuilt limb that starts as its own
    island is not mistaken for debris. Edges and vertices that no face uses go too.
    """
    bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges[:])
    bm.faces.ensure_lookup_table()
    seen, pieces = set(), []
    for face in bm.faces:
        if face.index in seen:
            continue
        seen.add(face.index)
        stack, piece = [face], []
        while stack:
            f = stack.pop()
            piece.append(f)
            for v in f.verts:
                for g in v.link_faces:
                    if g.index not in seen:
                        seen.add(g.index)
                        stack.append(g)
        pieces.append(piece)
    pieces.sort(key=len, reverse=True)
    drop = [piece for piece in pieces[1:] if len(piece) < min_faces]
    bmesh.ops.delete(bm, geom=[f for piece in drop for f in piece], context='FACES_ONLY')
    bmesh.ops.delete(bm, geom=[e for e in bm.edges if not e.link_faces], context='EDGES')
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')


def trunk_axis(co, spec):
    """
    The trunk's axis: a line through the middles of the trunk's slices under the crown, as the
    slope and the foot of x and y against the height.
    """
    low = spec['bare'] * spec['height']
    heights = np.linspace(0.3, 0.9 * low, 8)
    middles = np.array([co[np.abs(co[:, 2] - z) < 0.1][:, :2].mean(axis=0) for z in heights])
    return np.polyfit(heights, middles, 1)


def trained(points, spec, axis):
    """
    Where `train_flat` moves points, as a gardener trains a pruned pine's tiers into fans. Above
    the bare trunk, a point's distance from the trunk's axis past `fan[0]` eases toward at most a
    reach to the front or the back that runs through `fan[1]`, in meters, from the lowest tier to
    the top, and its reach to the sides grows by a share that runs through `fan[2]`, so the crown
    can be deepest at its foot and widest in its middle. Limbs that spread under a crown's
    `floor` are trained up into it: past `climb[1]` meters from the trunk, above `climb[0]` of the
    height, a point rises by `climb[2]` for each meter farther out, up to `climb[3]` meters above
    the floor, so the limbs end inside the crown. The flat face
    looks to the front, -y here and +z in the exported file, which the scene turns toward its main
    view.
    """
    slope, foot = axis
    out = points.copy()
    height, low = spec['height'], spec['bare'] * spec['height']
    centre = points[:, 2:3] * slope + foot
    start, reaches, sides = spec['fan']
    share = np.clip((points[:, 2] - low) / max(height - low, 1e-3), 0, 1)
    reach = profile(reaches, share)
    side = profile(sides, share)
    offset = points[:, :2] - centre
    far = np.abs(offset) > start
    eased = offset.copy()
    eased[:, 0] = np.where(far[:, 0], np.sign(offset[:, 0]) * (start + (np.abs(offset[:, 0]) - start) * side), offset[:, 0])
    eased[:, 1] = np.where(far[:, 1], np.sign(offset[:, 1]) * (start + reach * np.tanh((np.abs(offset[:, 1]) - start) / reach)), offset[:, 1])
    blend = smoothstep(0.85 * low, low, points[:, 2])[:, None]
    out[:, :2] = centre + offset + (eased - offset) * blend
    if 'climb' in spec:
        above, beyond, rate, over = spec['climb']
        far_out = np.maximum(np.hypot(*(out[:, :2] - centre).T) - beyond, 0)
        rise = rate * far_out * smoothstep(above * height, (above + 0.05) * height, points[:, 2])
        out[:, 2] = np.minimum(points[:, 2] + rise, np.maximum(points[:, 2], spec['floor'] * height + over))
    return out


def train_flat(mesh, middles, inverse, target, rigid):
    """
    Moves the wood's cells toward their `target` places without crushing a limb: each cell moves by
    the mean of the moves of the cells within `rigid` meters of it, more than a limb's width, so a
    limb moves as a whole and keeps its round section. It returns the cells' new middles.
    """
    move = target - middles
    tree = KDTree(len(middles))
    for i, m in enumerate(middles):
        tree.insert(m, i)
    tree.balance()
    smooth = np.array([move[[n for _, n, _ in tree.find_range(m, rigid)]].mean(axis=0) for m in middles])
    co = positions(mesh) + smooth[inverse]
    mesh.vertices.foreach_set('co', co.astype(np.float32).ravel())
    mesh.update()
    return middles + smooth


def round_limbs(obj, plant, tiers, middles, axis, phase, shade, name):
    """
    Replaces the wood beyond the trunk with round tubes along each tier's limbs, so the raw
    model's thin twigs, which Tripo3D fused into flat webs, do not show as plates. The trunk and
    the limb bases keep the raw bark; the tubes carry the same bark shade, the crown's shading and
    the sway, so the crown's pads sit on round branches.
    """
    mesh = obj.data
    slope, foot = axis
    co = positions(mesh)
    # The trunk and the thick limb bases near its axis keep the raw bark; the thin webs beyond go.
    delta = co[:, :2] - (co[:, 2:3] * slope + foot)
    across = np.hypot(delta[:, 0], delta[:, 1])
    keep = across < 0.55
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.verts[i] for i in np.where(~keep)[0]], context='VERTS')
    bm.to_mesh(mesh)
    bm.free()
    top, reach = plant_top(plant), plant_reach(plant)

    def color_of(p, share):
        under = 0.0
        for c, r, _ in plant.pads:
            inside = ((p.x - c.x) / r.x) ** 2 + ((p.y - c.y) / r.y) ** 2
            under = max(under, (inside < 1) * (p.z < c.z) * smoothstep(1.0, 0.3, inside))
        light = (0.55 + 0.45 * smoothstep(0.0, 1.0, p.z)) * (1 - 0.35 * under)
        return tuple(float(light * c) for c in shade)

    pads = roomy(plant.pads)

    def pads_near(p):
        """The pads that hold a point, each as (how far out in the pad it lies, the pad's middle)."""
        out = ((((p.x - c.x) / r.x) ** 2 + ((p.y - c.y) / r.y) ** 2 + ((p.z - c.z) / r.z) ** 2, c) for c, r, _ in pads)
        return [near for near in out if near[0] < 1]

    builder = Builder()
    for tier in tiers:
        for _, _, cells in tier:
            if len(cells) < 3:
                continue
            step = max(1, len(cells) // 9)
            pick = list(cells[::step])
            if pick[-1] != cells[-1]:
                pick.append(cells[-1])
            points = [Vector(tuple(middles[c])) for c in pick]

            # The limb ends in the last pad that it passes through at the pad's own height, and turns up
            # into that pad's heart, so no bare end shows. A limb that meets no pad is left out.
            homes = [min(pads_near(p), default=None, key=lambda near: near[0]) for p in points]
            last = max((i for i, home in enumerate(homes) if home), default=-1)
            if last < 2:
                continue
            heart = homes[last][1]
            points = points[:last + 1]
            points[-1] = points[-1].lerp(heart, 0.5)
            points[-1].z = heart.z
            # A limb rises or runs level to its pad: it keeps close to the line between its ends, and
            # its corners round off, so no thin wood hangs in a hook under the crown.
            for i in range(1, len(points) - 1):
                level = points[0].lerp(points[-1], i / (len(points) - 1))
                points[i] = Vector((points[i].x, points[i].y, max(points[i].z, level.z - 0.04)))
            for _ in range(4):
                points = [points[0]] + [(a + 2 * b + c) / 4 for a, b, c in zip(points, points[1:], points[2:])] + [points[-1]]
            radii = [0.055 * (1 - 0.55 * (i / max(len(points) - 1, 1))) for i in range(len(points))]

            def sway_of(p, share, cells=cells, pick=pick):
                weight = min(1.0, max(0.0, 0.75 * max(p.z, 0.0) / top + 0.25 * math.hypot(p.x, p.y) / reach))
                k = min(int(share * (len(cells) - 1)), len(cells) - 1)
                return (weight, float(phase[cells[k]]))

            tube(builder, points, radii, 5, (3.0, 1.2), color_of, sway_of=sway_of)
    if not builder.faces:
        return
    limbs = builder.build(f'{name}-round-limbs', mesh.materials[0])
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    limbs.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.join()


def wound(meshes, plant, spec):
    """
    Winds the finished tree about its upright line, as wind and age bend an old pine: it leans one way
    low down, comes back past the middle and ends over its foot. Every part moves sideways by its height
    alone, so each limb still ends in its own pad.
    """
    side, front = spec['sway']
    turn = 2 * math.pi / (0.92 * spec['height'])

    def aside(z):
        z = np.maximum(z, 0.0)
        return side * np.sin(turn * z), front * np.sin(1.4 * turn * z)

    for mesh in meshes:
        co = positions(mesh)
        dx, dy = aside(co[:, 2])
        co[:, 0] += dx
        co[:, 1] += dy
        mesh.vertices.foreach_set('co', co.astype(np.float32).ravel())
        mesh.update()
    for c, _, _ in plant.pads:
        dx, dy = aside(c.z)
        c.x += float(dx)
        c.y += float(dy)


def build_pine(name, spec, raw, leaf_mat, rng):
    """
    The pine's wood and pad bodies objects at each level and its needle cards object, its pads, its
    number of limb ends and of tiers, how many vertices of bare twig it cut, and the measured errors
    of the wood's and the bodies' levels. The bodies are a mesh of their own, so the needle mesh
    holds only cards, which the engine thins with distance.
    """
    path = os.path.join(raw, spec['raw'])
    with open(path, 'rb') as f:
        found = hashlib.sha256(f.read()).hexdigest()
    if found != spec['sha256']:
        raise SystemExit(f"{path} is not the raw trunk that {name} is built from: its SHA-256 is {found}, not {spec['sha256']}")
    wood, maps = import_raw(path, f'{name}-raw', spec['height'], spec['turn'], spec['sink'])
    maps = plated(wood, maps, 512, spec['plate'])
    wood.data.materials.append(raw_bark(maps, name, 512))
    # The vertex colors bring the bark's mean color to the concept's.
    shade = linear(spec['bark']) / np.maximum(linear(maps['Base Color'][..., :3].reshape(-1, 3).mean(axis=0)), 1e-3)
    co = positions(wood.data)
    edges = np.empty(len(wood.data.edges) * 2, np.int32)
    wood.data.edges.foreach_get('vertices', edges)
    cell = spec['height'] / 120
    # The limbs and their tiers are found on the wood as it grew, then the crown is trained.
    ends, inverse, middles, distance, parent, limb, around = limb_ends(co, edges.reshape(-1, 2), cell, spec['height'] / 25)
    axis = trunk_axis(co, spec)
    starts = limb_starts(ends, distance, limb)
    tiers, levels = pine_tiers(spec, ends, starts, middles, distance, parent)
    target = trained(middles, spec, axis)
    if 'wire' in spec:
        target[:, 2] += wired(target, tiers, levels, distance, limb, spec)
    middles = train_flat(wood.data, middles, inverse, target, spec['rigid'])
    plant, bearers, crest, top_pads = pine_pads(spec, tiers, levels, ends, middles, distance, axis, np.random.default_rng((SEED, 53, sum(map(ord, name)))))
    top = cap_trunk(plant, spec, middles, limb, axis)
    if top is not None:
        bearers.append(top)
    phase = limb_phases(ends, starts, distance, parent, limb)
    pine_wood(wood, plant, inverse, phase, shade)
    cut = trim_twigs(wood, plant, bearers, spec, ends, inverse, middles, distance, parent, around, cell, axis, crest + top_pads)
    if spec.get('tubes'):
        round_limbs(wood, plant, tiers, middles, axis, phase, shade, name)
    places = crown_cards(plant, rng, spec['cards'], spec['up'], spec['depth'])
    keep = 8 if spec.get('tubes') else 0

    def bodies(k):
        """The pads' bodies at level `k`, where level 0 is the full one."""
        shape, label = spec['bodies'][k], f'{name}-bodies' + (f'-{k}' if k else '')
        if isinstance(shape, int):
            return decimated(full['bodies'], shape, label, 1)
        builder = Builder()
        pad_bodies(builder, plant, spec, *shape)
        return builder.build(label, leaf_mat)

    full = {'wood': decimated(wood, spec['wood'][0], f'{name}-wood', keep), 'bodies': bodies(0)}
    objects = [full['wood'], leaf_part(spec, plant, places, rng).build(f'{name}-leaves', leaf_mat), full['bodies']]
    errors = {f'{name}-{part}': [] for part in full}
    for k in range(1, len(spec['wood'])):
        level = {'wood': decimated(wood, spec['wood'][k], f'{name}-wood-{k}', keep), 'bodies': bodies(k)}
        for part, obj in level.items():
            # Each level's error is measured, and one past the limit stops the build.
            # A coarser level never switches in before a finer one, however close their errors.
            found = level_error(obj, full[part], limit=spec['limit'] * spec['height'])
            before = errors[f'{name}-{part}']
            before.append(max(found, round(1.1 * before[-1], 4)) if before else found)
        objects += list(level.values())
    wound({o.data for o in objects}, plant, spec)
    raw_mesh = wood.data
    bpy.data.objects.remove(wood)
    bpy.data.meshes.remove(raw_mesh)
    return objects, plant, len(ends), len(tiers), cut, errors


# ---------------------------------------------------------------------------------------------
# The garden's ground plants: azaleas, clipped shrubs and moss cushions
# ---------------------------------------------------------------------------------------------

# The plants' colors, painted so that a render under the overcast sky gives the concept's figures
# in the plants checklist (references/plants/checklist.md): the azalea's dull deep crimson with
# lighter tips and some dark green, the clipped shrub's dark olive and the moss's yellow olive. The sky's sheen on a
# rough surface greys it, so the paint is purer than the figures, but for the moss, which is matt. Each kind's last tone is its
# darkest, the shade deep between its leaves.
GARDEN_TONES = {
    'azalea': ((0.55, 0.24, 0.16), (0.47, 0.19, 0.13), (0.6, 0.23, 0.17), (0.66, 0.37, 0.3), (0.2, 0.25, 0.06)),
    'clipped': ((0.3, 0.3, 0.03), (0.34, 0.33, 0.04), (0.19, 0.19, 0.02)),
    'moss': ((0.4, 0.337, 0.132), (0.48, 0.405, 0.158), (0.22, 0.185, 0.073)),
    'pale': ((0.74, 0.73, 0.69), (0.7, 0.67, 0.62), (0.76, 0.72, 0.66), (0.43, 0.41, 0.37)),
}
# How much darker a kind's cut-out tufts paint than the mat beneath them: the cards that face the
# sky catch its light, and the clipped shrub's tufts would otherwise speckle its ball white.
GARDEN_TUFT_SHADE = {'azalea': 1.0, 'clipped': 1.25, 'pale': 1.0}
# The autumn clump's shrubs' main colors, which multiply their pale leaves, one shrub each in a
# seeded order: gold and yellow orange for half the shrubs, two dull olives and a brown, as the
# concept's low growth is gold broken with dull green. Each shrub also has a second tone: rust for
# some, as the concept's red is about a tenth of its clumps, olive for others, and another shrub's
# color for the rest, so the colors run into each other.
CLUMP_TONES = ((0.58, 0.5, 0.2), (0.58, 0.43, 0.19), (0.38, 0.39, 0.16), (0.36, 0.38, 0.17), (0.36, 0.3, 0.15),
               (0.56, 0.44, 0.19))
CLUMP_RUST = (0.48, 0.24, 0.13)
CLUMP_OLIVE = (0.38, 0.39, 0.16)
# The rim conifer's needles: the concept's dark olive, with some a little more golden.
CONIFER_TONES = ((0.34, 0.36, 0.18), (0.42, 0.4, 0.19))
# How each mound's leaves are painted: a tuft's leaf length and count, then the mat's, with
# lengths in shares of an atlas cell.
GARDEN_PAINT = {'azalea': (0.13, 90, 0.05, 4000), 'clipped': (0.1, 150, 0.045, 5000), 'pale': (0.08, 300, 0.04, 5000)}


def leaf_clump(tile, rng, count, length, tones, patch, opaque):
    """
    Tiny pointed leaves laid every way: over the whole cell on its darkest tone when `opaque`, as
    the mat a mound's body wears, or else in a ragged clump of a few overlapping blobs, whose edge
    lets the sky through, as a tuft on the mound.
    """
    blobs = []
    if opaque:
        tile[..., :3] = np.array(tones[-1]) * 0.6
        tile[..., 3] = 1.0
    else:
        for _ in range(4):
            x, y = np.clip(rng.normal(0.5, 0.05, 2), 0.4, 0.6)
            blobs.append((x, y, 0.14 + 0.08 * rng.random()))
    made = 0
    while made < count:
        base = (rng.random(), rng.random())
        if blobs and not any((base[0] - x) ** 2 + (base[1] - y) ** 2 < r * r for x, y, r in blobs):
            continue
        made += 1
        tone = np.array(tones[int(rng.random() * len(tones))]) * (0.8 + 0.22 * rng.random())
        reach = length * (0.7 + 0.6 * rng.random())
        paint_leaf(tile, base, rng.random() * 2 * math.pi, reach, 0.42, tone, 0.0, patch, 0.6, 0.12)


def moss_mat(tile, rng, tones, patch):
    """
    Velvety moss: a yellow-olive ground that falls to its dark tone in the hollows, where the
    mottle is low, grained texel by texel, under many fine short strands that follow the same
    light and dark.
    """
    cell = tile.shape[0]
    lit = smoothstep(0.25, 0.75, patch)[..., None]
    # Grain at a few centimeters, which still shows as a speckle when the cushion is small, and a
    # fine one texel by texel.
    clumps = 0.6 * value_noise(cell, cell, 40, 40, rng) + 0.4 * value_noise(cell, cell, 90, 90, rng)
    grain = ((0.62 + 0.76 * clumps) * (0.9 + 0.2 * rng.random((cell, cell))))[..., None]
    tile[..., :3] = (np.array(tones[-1])[None, None] * (1 - lit) + np.array(tones[0])[None, None] * lit) * grain
    tile[..., 3] = 1.0
    for _ in range(20000):
        base = (rng.random(), rng.random())
        y, x = min(int(base[1] * cell), cell - 1), min(int(base[0] * cell), cell - 1)
        tone = np.array(tones[int(rng.random() * 2)]) * (0.55 + 0.5 * patch[y, x] + 0.2 * rng.random())
        # Each strand leans its own way, so the moss shows no streaks along the texture.
        lean = rng.random() * 2 * math.pi
        tip = (base[0] + 0.007 * math.cos(lean), base[1] + 0.007 * math.sin(lean))
        paint_line(tile, base, tip, 1.0 / cell, tone)


def garden_atlases(size, rng):
    """
    The ground plants' two atlases, each 2 x 2: the tufts, with cut-out edges, of the azalea, the
    clipped shrub and the autumn clump; and the opaque mats that their bodies wear, with the moss in
    the third cell. The clump's are pale, in the last cell, so its shrubs' colors set its hues.
    """
    cell, offsets = cells(size)
    tufts = np.zeros((size, size, 4), np.float32)
    mats = np.zeros((size, size, 4), np.float32)
    mottle = fbm(size, size, 8, 8, rng, 4)
    for k, kind in enumerate(('azalea', 'clipped', 'moss', 'pale')):
        oy, ox = offsets[k]
        patch = mottle[oy:oy + cell, ox:ox + cell]
        mat = np.zeros((cell, cell, 4), np.float32)
        if kind == 'moss':
            moss_mat(mat, rng, GARDEN_TONES[kind], patch)
        else:
            tuft_length, tuft_count, mat_length, mat_count = GARDEN_PAINT[kind]
            tuft = np.zeros((cell, cell, 4), np.float32)
            leaf_clump(tuft, rng, tuft_count, tuft_length, GARDEN_TONES[kind], patch, False)
            tuft[..., :3] *= GARDEN_TUFT_SHADE.get(kind, 1.0)
            leaf_clump(mat, rng, mat_count, mat_length, GARDEN_TONES[kind], patch, True)
            tufts[oy:oy + cell, ox:ox + cell] = tuft
        mats[oy:oy + cell, ox:ox + cell] = mat
    return dilate(tufts), mats


def mound(rng, across, high, swells, swell, uneven, flat, core=0.8):
    """
    A mound of foliage `across` meters wide and `high` meters tall, as pads: a core that fills it,
    `core` of its size, and `swells` pads round its dome, from near the ground to the top, that
    make its soft lumps; a larger core sinks the swells deeper into one mass. A swell is `swell` of
    the mound's half-width; `uneven` from 0 to 1 is how much the swells differ in size, and `flat`
    how much lower than wide each one is.
    """
    plant = Plant()
    a = across / 2
    middle = plant.branch([Vector((0, 0, 0)), Vector((0, 0, high * 0.5))], [0.02, 0.01], 0)
    plant.pad((0, 0, 0), (a * core, a * core, high * (core + 0.02)), middle)
    for k in range(swells):
        # Even over the dome by area: the sine of the height angle runs evenly, round by the
        # golden angle.
        rise = 0.12 + 0.88 * (k + 0.5) / swells
        tilt, turn = math.asin(rise), k * 2.399963 + rng.normal(0, 0.25)
        size = a * swell * (1 + uneven * (2 * rng.random() - 1))
        sunk = size * (1 - flat)
        out = Vector((math.cos(turn), math.sin(turn), 0)) * math.cos(tilt) * (a - size)
        middle = out + Vector((0, 0, max((high - sunk) * rise, sunk * 0.3)))
        branch = plant.branch([Vector((0, 0, 0)), middle], [0.015, 0.008], 1)
        plant.pad(tuple(middle), (size, size, sunk), branch)
    return plant


def tiered(rng, across, high, tiers, around, lean):
    """
    A low spreading conifer `across` meters wide and `high` tall as pads in `tiers` layers, each
    of `around` flat pads round a small core, narrowing toward the top and drooping at the rim. On
    the side that `lean` (radians about the vertical) names, the pads reach further and lower, so
    that side can hang over a rim. A fifth of the pads are left out, so the layers have gaps.
    """
    plant = Plant()
    a = across / 2
    core = plant.branch([Vector((0, 0, 0)), Vector((0, 0, high * 0.6))], [0.06, 0.03], 0)
    plant.pad((0, 0, high * 0.35), (a * 0.4, a * 0.4, high * 0.4), core)
    for t in range(tiers):
        share = t / max(tiers - 1, 1)
        z = high * (0.18 + 0.68 * share)
        ring = a * (0.72 - 0.38 * share)
        for k in range(around - t):
            # Some fans are missing and the rest stand unevenly, so gaps open between them.
            if rng.random() < 0.2:
                continue
            turn = 2 * math.pi * (k + 0.5 * (t % 2)) / (around - t) + rng.normal(0, 0.3)
            over = max(0.0, math.cos(turn - lean))
            reach = ring * (1 + 0.35 * over)
            middle = Vector((math.cos(turn) * reach, math.sin(turn) * reach, z - high * (0.08 + 0.12 * over)))
            size = a * (0.42 - 0.16 * share) * (0.85 + 0.3 * rng.random())
            branch = plant.branch([Vector((0, 0, z * 0.5)), middle], [0.03, 0.01], 1)
            plant.pad(tuple(middle), (size, size, high * 0.18), branch)
    return plant


def clump(rng, across, high, shrubs, swells, swell, uneven, flat):
    """
    A loose clump of `shrubs` small mounds growing together, unequal in size and height, as the
    concept's mixed autumn shrubs: one plant whose branches each belong to one shrub. Returns the
    plant and the shrub of each branch.
    """
    plant, owner = Plant(), []
    for i in range(shrubs):
        turn = 2 * math.pi * (i + 0.3 * rng.random()) / shrubs
        reach = 0.0 if i == 0 else across * (0.22 + 0.12 * rng.random())
        size = across * (0.5 if i == 0 else 0.3 + 0.15 * rng.random())
        tall = high * (1.0 if i == 0 else 0.55 + 0.35 * rng.random())
        offset = Vector((math.cos(turn) * reach, math.sin(turn) * reach, 0))
        shrub = mound(rng, size, tall, swells, swell, uneven, flat)
        first = len(plant.branches)
        for points, radii, level in shrub.branches:
            plant.branch([q + offset for q in points], radii, level)
            owner.append(i)
        for c, r, b in shrub.pads:
            plant.pad(tuple(c + offset), tuple(r), first + b)
    return plant, owner


def mound_bodies(builder, plant, spec, around, rings, cell, scale, rng, tints=None):
    """
    The opaque body of each pad of a mound: an ellipsoid, `body` times the pad's size, darker
    underneath and inside, as `pad_bodies` makes the pines'. A face inside another pad's body, or
    under the ground, is left out, and what is left of a body under the ground is pressed up into
    a shallow skirt. Each face wears its own window of the atlas cell `cell`, at `scale` meters to
    the cell, so the mat's leaves keep their size on every pad; they lie every way, so the
    windows' edges do not show. `tints`, one linear color for each pad, multiply its body's.
    """
    top, reach = plant_top(plant), plant_reach(plant)
    center = Vector(np.array([tuple(c) for c, _, _ in plant.pads]).mean(axis=0))
    cu, cv = (cell % 2) * 0.5, (cell // 2) * 0.5
    bodies = [(c, r * spec['body']) for c, r, _ in plant.pads]
    margin = 0.01
    for index, ((c, r), (_, _, branch)) in enumerate(zip(bodies, plant.pads)):
        grid = []
        for i in range(rings + 1):
            t = i / rings
            lift, spread = -math.cos(math.pi * t), math.sin(math.pi * t)
            row = []
            for j in range(around):
                a = 2 * math.pi * j / around
                n = Vector((spread * math.cos(a), spread * math.sin(a), lift))
                p = c + Vector((n.x * r.x, n.y * r.y, n.z * r.z))
                normal = Vector((n.x / r.x, n.y / r.y, n.z / r.z)).normalized()
                out = p - center
                out = out.normalized() if out.length > 1e-4 else normal
                rim = min(1.0, (p - center).length / max(reach, 1e-3))
                ao = spec['shade'] + (1 - spec['shade']) * float(smoothstep(-0.7, 0.7, 0.8 * normal.z + 0.5 * rim - 0.1))
                ao *= 1 - spec['underside'] * float(smoothstep(0.0, -0.8, normal.z))
                sway = (0.75 * max(0.0, p.z) / top + 0.35 * math.hypot(p.x, p.y) / reach, branch_phase(branch))
                tint = tints[index] if tints else (1.0, 1.0, 1.0)
                row.append((p, (normal + out * spec['bend']).normalized(), tuple(ao * t for t in tint), sway))
            grid.append(row)

        def kept(p):
            # The skirt sinks into the ground where a copy stands on a slope.
            return Vector((p.x, p.y, max(p.z, -0.1)))


        def hidden(p, index=index):
            return p.z < -0.02 or any(inside(p - o, s) < 0.95 for k, (o, s) in enumerate(bodies) if k != index)

        for i in range(rings):
            for j in range(around):
                quad = (grid[i][j], grid[i][(j + 1) % around], grid[i + 1][(j + 1) % around], grid[i + 1][j])
                if all(hidden(q[0]) for q in quad):
                    continue
                points = [q[0] for q in quad]
                mid = sum(points, Vector()) / 4
                facing = (points[2] - points[0]).cross(points[3] - points[1])
                facing = facing.normalized() if facing.length > 1e-9 else quad[0][1]
                side = points[1] - points[0] if (points[1] - points[0]).length > 1e-5 else points[2] - points[3]
                side = (side - facing * side.dot(facing)).normalized()
                local = [((q - mid).dot(side), (q - mid).dot(facing.cross(side))) for q in points]
                half = max(max(abs(x), abs(y)) for x, y in local)
                k = min(0.5 / scale, (0.25 - margin) / max(half, 1e-4))
                room = 0.25 - margin - half * k
                wu = cu + 0.25 + (2 * rng.random() - 1) * room
                wv = cv + 0.25 + (2 * rng.random() - 1) * room
                builder.face(*(builder.vertex(kept(q[0]), (wu + x * k, wv + y * k), q[2], q[1], q[3]) for q, (x, y) in zip(quad, local)))


def cushion(builder, waves, across, high, around, rings, cell, scale):
    """
    A moss cushion: a low mound `across` meters wide and `high` tall, highest in the middle and
    falling to a soft edge. The `waves` (size, heading, phase, wavelength in
    shares of the half-width) raise it in soft swells and sink it in hollows, which are darker. It
    wears the atlas cell `cell` from above, at `scale` meters to the cell.
    """
    a = across / 2
    cu, cv = (cell % 2) * 0.5, (cell // 2) * 0.5
    total = sum(w for w, _, _, _ in waves)
    k = min(0.5 / scale, 0.24 / (a * 1.1 + high))

    def swell(x, y):
        return sum(w * math.sin((math.cos(d) * x + math.sin(d) * y) * 2 * math.pi / length + g)
                   for w, d, g, length in waves) / total

    def surface(turn, rise):
        # A mound in profile: highest in the middle, falling to a soft edge.
        out = math.cos(rise)
        x, y = out * math.cos(turn), out * math.sin(turn)
        reach = a * out * (1 + 0.06 * swell(math.cos(turn), math.sin(turn)))
        z = high * (1 - out * out) * (1 + 0.3 * swell(x, y))
        return Vector((reach * math.cos(turn), reach * math.sin(turn), z))

    rows = []
    for i in range(rings + 1):
        rise = 0.5 * math.pi * i / rings
        row = []
        for j in range(around):
            turn = 2 * math.pi * j / around
            p = surface(turn, rise)
            e = 1e-3
            normal = (surface(turn + e, rise) - surface(turn - e, rise)).cross(
                surface(turn, min(rise + e, 0.5 * math.pi)) - surface(turn, max(rise - e, 0.0)))
            normal = -normal if normal.z < 0 else normal
            normal = normal.normalized() if normal.length > 1e-12 else Vector((0, 0, 1))
            ao = 0.62 + 0.38 * float(smoothstep(-0.8, 0.8, swell(p.x / a, p.y / a)))
            ao *= 0.8 + 0.2 * float(smoothstep(0.0, 0.5, p.z / high))
            # The steep edge unfolds outward by its height, so its moss is not drawn out in streaks.
            uv = (cu + 0.25 + (p.x + normal.x * p.z) * k, cv + 0.25 + (p.y + normal.y * p.z) * k)
            row.append(builder.vertex(p, uv, (ao, ao, ao), normal, (p.z / high, 0.0)))
        rows.append(row)
    for lower, upper in zip(rows, rows[1:]):
        for j in range(around):
            builder.face(lower[j], lower[(j + 1) % around], upper[(j + 1) % around], upper[j])


# The ground plants, after the plants checklist's sizes and the plant guides' review. A mound
# (azalea, clipped shrub) is a core and `swells` pads, with an opaque body of `bodies` (around,
# rings) per pad at the full level and the two lower ones, and `tufts` cut-out tufts of `card`
# meters; a cushion is one dome of `bodies` (around, rings). Each wears atlas cell `cell` at `scale`
# meters to the cell. An autumn clump is `shrubs` such mounds of `swells` each, every shrub in one
# of the clump's colors. A rim conifer is `tiers` layers of `around` flat pads, reaching further
# and lower toward `lean`, in the conifer's atlas, whose sprays (`tuft_cells`) point out from it and
# droop as `sprays` turns them. `sway` scales the bend that a free crown would take: a clipped shrub
# barely moves, moss less.
GARDEN_TUFTS = {'lift': 0.5, 'scatter': 0.3, 'centered': 0.5, 'fold': 0.1, 'bend': 0.75, 'tent': False,
                'shade': 0.5, 'underside': 0.35, 'body': 0.92, 'tint': (1.0, 1.0, 1.0)}
# A shrub's tufts stand up and out from its body at every angle, so its outline is leaves, and the
# body lies in their shade.
SHRUB_SPRAYS = {'centered': 0.3, 'lift': 0.3, 'scatter': 0.5, 'shade': 0.45, 'body': 0.84, 'core': 0.42}
GARDEN = {
    'azalea': {'across': 1.8, 'high': 0.65, 'swells': 12, 'swell': 0.34, 'uneven': 0.25, 'flat': 0.3,
               'tufts': 900, 'card': 0.16, 'cell': 0, 'scale': 0.5, 'sway': 0.45, 'sprays': SHRUB_SPRAYS, 'bodies': ((10, 6), (8, 4), (6, 4))},
    'clipped-shrub': {'across': 1.8, 'high': 1.05, 'swells': 9, 'swell': 0.38, 'uneven': 0.35, 'flat': 0.2, 'core': 0.9,
                      'tufts': 640, 'card': 0.2, 'cell': 1, 'scale': 0.4, 'sway': 0.3, 'sprays': {**SHRUB_SPRAYS, 'shade': 0.65, 'core': 0.6},
                      'bodies': ((10, 6), (8, 4), (6, 4))},
    'moss-cushion': {'across': 1.4, 'high': 0.3, 'cell': 2, 'matt': True, 'scale': 1.6, 'sway': 0.08, 'bodies': ((32, 6), (16, 4), (10, 3))},
    'autumn-clump': {'across': 2.2, 'high': 0.6, 'shrubs': 6, 'swells': 4, 'swell': 0.42, 'uneven': 0.6, 'flat': 0.45,
                     'tufts': 900, 'card': 0.12, 'cell': 3, 'scale': 0.5, 'sway': 0.5, 'bodies': ((8, 5), (6, 4), (5, 3)),
                     'sprays': {'centered': 0.25, 'lift': 0.35, 'scatter': 0.4, 'body': 0.82}},
    'rim-conifer': {'across': 2.2, 'high': 1.3, 'tiers': 4, 'around': 7, 'lean': 0.0, 'needles': True,
                    'tufts': 700, 'card': 0.45, 'cell': 3, 'tuft_cells': (0, 1, 2), 'scale': 0.5, 'sway': 0.35,
                    'sprays': {'lift': 0.35, 'scatter': 0.3, 'centered': 0.2, 'fold': 0.1, 'upright': 0.6, 'shade': 0.6, 'body': 0.6, 'core': 0.35},
                    'bodies': ((8, 4), (7, 3), (6, 3))},
}


def build_ground_plant(name, spec, tuft_mat, mat_mat, rng, ident):
    """
    One ground plant's parts: its opaque body at the full level and the two lower ones and, on a
    mound or a conifer, its tufts. Returns the objects, the plant's size (high, across) and the
    body's level errors.
    """
    plant, tints, tones = None, None, None
    shape = [spec.get(key) for key in ('swells', 'swell', 'uneven', 'flat')]
    if 'shrubs' in spec:
        plant, owner = clump(rng, spec['across'], spec['high'], spec['shrubs'], *shape)
        # The middle shrub, the largest, is gold, as most of the concept's clumps are.
        picked = np.concatenate([[0], 1 + rng.permutation(len(CLUMP_TONES) - 1)])
        # The two tones of each shrub, its pads' blend of them, and each card's tone, from a stream
        # of their own: a card takes its shrub's main tone, its second, or another shrub's.
        mixing = np.random.default_rng((SEED, 85, ident))
        mains = [CLUMP_TONES[picked[i % len(CLUMP_TONES)]] for i in range(spec['shrubs'])]
        rolls = [mixing.random() for _ in mains]
        seconds = [CLUMP_RUST if roll < 0.25 else CLUMP_OLIVE if roll < 0.75 else mains[(i + 1) % len(mains)]
                   for i, roll in enumerate(rolls)]
        tints = []
        for _, _, b in plant.pads:
            share = mixing.uniform(0.0, 0.45)
            tints.append(linear(tuple(m + (n - m) * share for m, n in zip(mains[owner[b]], seconds[owner[b]]))))
    elif 'tiers' in spec:
        plant = tiered(rng, spec['across'], spec['high'], spec['tiers'], spec['around'], spec['lean'])
    elif 'swells' in spec:
        plant = mound(rng, spec['across'], spec['high'], *shape, core=spec.get('core', 0.8))
    tufts_spec = dict(GARDEN_TUFTS, card=spec.get('card', 0.1), cells=spec.get('tuft_cells', (spec['cell'],)), **spec.get('sprays', {}))
    places = [place for place in crown_cards(plant, rng, spec['tufts'], 0.6, 0.15) if place[0].z > 0.04] if plant else []
    if 'shrubs' in spec:
        tones = []
        for _, _, b in places:
            roll = mixing.random()
            shrub = owner[b] if roll < 0.85 else int(mixing.integers(len(mains)))
            tones.append(linear(seconds[shrub] if 0.55 <= roll < 0.85 else mains[shrub]))
    waves = [(rng.uniform(0.3, 1.0), rng.uniform(0, 2 * math.pi), rng.uniform(0, 2 * math.pi), rng.uniform(0.5, 1.2)) for _ in range(4)]

    def calmed(builder):
        # The plant sways as `sway` of a free crown would.
        builder.sways = [(w * spec['sway'], phase) for w, phase in builder.sways]
        return builder

    def body_at(k, stream):
        """The opaque body at level `k`, where level 0 is the full one."""
        body = Builder()
        if plant:
            mound_bodies(body, plant, tufts_spec, *spec['bodies'][k], spec['cell'], spec['scale'], stream, tints)
        else:
            cushion(body, waves, spec['across'], spec['high'], *spec['bodies'][k], spec['cell'], spec['scale'])
        return calmed(body).build(f'{name}-body' + (f'-{k}' if k else ''), mat_mat)

    full = [body_at(0, rng)]
    if plant:
        tufts = leaf_part(tufts_spec, plant, places, rng)
        if tones:
            # Each card (six vertices) takes its own tone.
            for i, tone in enumerate(tones):
                for v in range(6 * i, 6 * i + 6):
                    tufts.colors[v] = tuple(c * t for c, t in zip(tufts.colors[v], tone))
        full.append(calmed(tufts).build(f'{name}-tufts', tuft_mat))
    objects, errors = list(full), {f'{name}-body': []}
    for k in range(1, len(spec['bodies'])):
        level = body_at(k, np.random.default_rng((SEED, 90 + k, ident)))
        # A low plant's limit follows its width, with a floor of 5 cm, which keeps its switch past
        # 60 m.
        errors[f'{name}-body'].append(level_error(level, full[0], limit=max(0.07 * spec['across'], 0.05)))
        objects.append(level)
    corners = [Vector(c) for o in full for c in o.bound_box]
    size = (max(c.z for c in corners), max(max(c.x for c in corners) - min(c.x for c in corners),
                                           max(c.y for c in corners) - min(c.y for c in corners)))
    return objects, size, errors


# ---------------------------------------------------------------------------------------------
# The maples
# ---------------------------------------------------------------------------------------------

# The maple: the raw Tripo3D trunk (one H3.1 run on references/maple-orange-trunk.png, which
# carries the red maples too) and a crown of pale leaf cards grown along its limbs, which the scene
# tints per copy red, orange or yellow. The spec gives:
#   raw, sha256, turn, height, sink, wood, limit and bark as the pines' do
#   hang     a limb whose end hangs this many meters below where it leaves its parent is a broken
#            one, and so is one whose end stays below `low` of the height, under the crown; each
#            is cut back to a stub `stub` meters past `clear`
#   taper    the length over which each limb narrows to a point, in meters
#   base     the crown's base, as a share of the height: no pad grows below it
#   clear    no pad grows nearer the trunk's axis than this, in meters
#   spacing  the distance between pads along a limb, in meters
#   past     how far the last pad stands out past the limb's end along the limb, as the leaves reach
#            past the wood: in full on a limb that rises, a third of it on one that runs level
#   layers, wave, settle, free, droop and ragged lay the pads in tiers, as `maple_crown` says
#   pad      a pad's half-width and half-height, in meters
#   cards, up, depth, card, lift, scatter, centered, cells, fold, bend, tint and shade as the
#            pines' needles take them
#   dark and light  the shares of red, green and blue that a card keeps at the two ends of the
#            crown's own shade, which `spray_shades` lays
MAPLE = dict(
    raw='maple-trunk/model.glb', sha256='76d0d36f36251f12098c2a9b72234224318ae7911e360eef70109c5d6c11dd63',
    turn=-90, height=5.2, sink=0.1, wood=(14000, 5000, 1600, 500), limit=0.06, bark=(0.25, 0.205, 0.17),
    hang=0.3, low=0.3, stub=0.3, taper=1.1, base=0.4, clear=0.35, spacing=0.8, past=1.2, pad=(0.78, 0.11),
    layers=4, wave=0.1, settle=0.97, free=0.0, droop=0.45, ragged=0.6,
    cards=5600, up=0.6, depth=0.75, card=0.32, lift=0.15, scatter=0.24, centered=0.5, slant=0.25, cells=(0, 1, 2, 3),
    fold=0.1, bend=0.35, tint=(1.0, 1.0, 1.0), shade=0.14,
    dark=(0.42, 0.3, 0.38), light=(1.14, 1.6, 1.1),
)
# The leaves' pale tones, a little warmer or cooler leaf by leaf, so the color that the scene gives
# each copy sets its hue while the leaves keep their light and shade; and the twigs' grey.
MAPLE_PALE = ((0.97, 0.95, 0.92), (0.98, 0.93, 0.88), (0.95, 0.95, 0.86), (0.86, 0.83, 0.8))
MAPLE_TWIG = (0.32, 0.28, 0.26)
# A spray's leaves, the length of a leaf's middle lobe, and how far each lies beside its twig, both as
# shares of the spray.
MAPLE_SPRAY = dict(leaves=84, length=0.064, beside=0.034)
# The colors that the previews give the three kinds of copy, from the concept's maples: red,
# orange and yellow.
MAPLE_TINTS = {'red': (0.8, 0.18, 0.15), 'orange': (0.92, 0.45, 0.15), 'yellow': (0.94, 0.68, 0.19)}


# A palmate leaf's lobes: each one's turn from the middle lobe, and its length as a share of it.
MAPLE_LOBES = ((0.0, 1.0), (0.72, 0.88), (-0.72, 0.88), (1.45, 0.6), (-1.45, 0.6), (2.3, 0.3), (-2.3, 0.3))


def maple_leaf(tile, middle, angle, length, tone, patch):
    """
    A palmate leaf: pointed lobes from its middle, the middle one the longest. A light vein runs down
    each lobe, the leaf darkens toward its rim, and a soft shadow falls on the leaves that it covers,
    so each leaf reads as one of its own.
    """
    size = tile.shape[0]
    drop = 0.12 * length
    pad = 1.25 * length + drop + 2 / size
    y0, y1, x0, x1 = window(size, middle, middle, pad)
    if y1 <= y0 or x1 <= x0:
        return
    py, px = np.mgrid[y0:y1, x0:x1].astype(np.float32) / size
    coverage = np.zeros_like(px)
    shadow = np.zeros_like(px)
    vein = np.zeros_like(px)
    rim = np.ones_like(px)
    along = np.zeros_like(px)
    for turn, reach in MAPLE_LOBES:
        lobe = length * reach
        own, s, t = leaf_mask(px, py, middle, angle + turn, lobe, 0.27, 0.0, size / 2, 0.6)
        coverage = np.maximum(coverage, own)
        rim = np.where(own > 0, np.minimum(rim, np.abs(t)), rim)
        along = np.where(own > 0, np.maximum(along, s * reach), along)
        thin = np.exp(-((np.abs(t) / (0.05 + 0.12 * np.clip(s, 0, 1))) ** 2)) * (s > 0) * (s < 0.92)
        vein = np.maximum(vein, thin * own)
        # The shadow is a wider leaf whose rim fades out over its width, a little below the leaf.
        under, _, across = leaf_mask(px, py, (middle[0], middle[1] - drop), angle + turn, lobe * 1.12, 0.42, 0.0, size / 2, 0.6)
        shadow = np.maximum(shadow, under * np.clip(1.25 - np.abs(across), 0, 1))
    spot = tile[y0:y1, x0:x1]
    spot[..., :3] *= (1 - 0.42 * np.clip(shadow, 0, 1))[..., None]
    shade = 0.86 + 0.12 * along + 0.16 * vein - 0.2 * smoothstep(0.55, 1.0, rim) + 0.2 * (patch[y0:y1, x0:x1] - 0.5)
    over(spot, np.array(tone)[None, None] * shade[..., None], coverage)


def maple_atlas(size, rng):
    """
    The maple's sprays in a 2 x 2 atlas: in each cell a twig from the bottom middle with a few side
    twigs, and pale palmate leaves along every twig, as a maple holds its leaves in flat sprays. The
    leaves grow yellower toward the twigs' ends, so a spray's outer half reads lighter than its
    inside.
    """
    cell, offsets = cells(size)
    out = np.zeros((size, size, 4), np.float32)
    mottle = fbm(size, size, 8, 8, rng, 4)
    for oy, ox in offsets:
        tile = np.zeros((cell, cell, 4), np.float32)
        patch = mottle[oy:oy + cell, ox:ox + cell]
        top = (0.5 + rng.normal(0, 0.03), 0.84)
        paint_line(tile, (0.5, 0.0), top, 0.008, MAPLE_TWIG)
        twigs = [((0.5, 0.0), top)]
        # Side twigs leave the middle one by turns to either side, and the lower ones reach farther, so
        # the spray is a flat fan whose rim shows single leaves.
        for rung in range(7):
            side = -1 if rung % 2 else 1
            t = 0.05 + 0.1 * rung + 0.02 * rng.random()
            start = (0.5 + (top[0] - 0.5) * t / top[1], t)
            reach = (0.37 - 0.035 * rung) * (0.88 + 0.16 * rng.random())
            tip = (0.5 + side * reach, min(t + 0.5 * reach + 0.04 * rng.random(), 0.88))
            paint_line(tile, start, tip, 0.005, MAPLE_TWIG)
            twigs.append((start, tip))
        lengths = np.array([math.dist(*twig) for twig in twigs])
        # The leaves lie flat side by side: in even steps along each twig, by turns to its left and right.
        rows = np.maximum(2, np.round(MAPLE_SPRAY['leaves'] * lengths / lengths.sum()).astype(int))
        spots = [(twigs[n], (k + 0.7) / rows[n], -1 if k % 2 else 1) for n in range(len(twigs)) for k in range(rows[n])]
        spots = [spots[n] for n in rng.permutation(len(spots))]
        for k, ((start, tip), along, beside) in enumerate(spots):
            run = np.array(tip) - np.array(start)
            across = beside * MAPLE_SPRAY['beside'] * np.array([-run[1], run[0]]) / max(float(np.hypot(*run)), 1e-6)
            middle = np.array(start) + run * min(along, 1.0) + across + rng.normal(0, 0.008, 2)
            middle = tuple(float(v) for v in np.clip(middle, 0.08, 0.9))
            angle = math.atan2(middle[1] - 0.1, middle[0] - 0.5) + rng.normal(0, 0.7)
            # The leaves painted first lie below the others and see less light.
            lies = k / len(spots)
            tone = np.array(MAPLE_PALE[int(rng.random() * len(MAPLE_PALE))]) * (0.7 + 0.16 * lies + 0.26 * rng.random())
            # The cell's top is a card's outer end, so a leaf's height up the cell sets how golden
            # it paints.
            golden = middle[1] ** 2
            tone = tone * np.array([1.0 - 0.1 * golden, 1.0 - 0.02 * golden, 1.0 - 0.6 * golden])
            maple_leaf(tile, middle, angle, MAPLE_SPRAY['length'] * (0.75 + 0.5 * rng.random()), tone, patch)
        out[oy:oy + cell, ox:ox + cell] = tile
    return dilate(out)


def maple_crown(spec, ends, middles, distance, parent, kept, rng):
    """
    The maple's crown as flat sprays in layers. On each kept limb, from its end back toward the
    trunk, a pad every `spacing` meters of wood that stands above the crown's base and clear of the
    trunk, one on the limb's end, so no cut end shows, and one past it, as `past` says. Each pad but
    the one on the end settles `settle` of the way onto the nearest of `layers` heights between the
    crown's base and the wood's top, but for a share `free` of the pads, which stay where their wood
    is, so some leaves fill the gaps between the tiers. A tier's height wanders by `wave` meters
    round the trunk. Every pad droops by up to `droop` meters toward the crown's rim, the higher ones
    most, and narrows toward it, so each tier bends down at its ends and the top closes as a dome.
    The outline is uneven: by its bearing and its tier, a pad past the limb's end reaches up to
    `ragged` less or more of `past`. A pad nearer than most of the spacing to one already grown is
    left out. Limb k's pads hang from branch k + 1, whose phase its wood carries.
    """
    plant = Plant()
    height = spec['height']
    plant.branch([Vector((0, 0, 0)), Vector((0, 0, height * 0.5))], [0.2, 0.1], 0)
    half, thick = spec['pad']
    base = spec['base'] * height
    reach = float(np.hypot(middles[:, 0], middles[:, 1]).max())
    top = float(middles[:, 2].max())
    tiers = np.linspace(base + thick, top, spec['layers'])
    turns = rng.random((spec['layers'], 2)) * 2 * math.pi

    def wander(p, tier):
        """A slow wave round the trunk, from -1 to 1, of a tier's own."""
        bearing = math.atan2(p.y, p.x)
        return 0.6 * math.sin(2 * bearing + turns[tier][0]) + 0.4 * math.sin(3 * bearing + turns[tier][1])

    for k, e in enumerate(ends):
        path = root_path(e, parent)
        branch = plant.branch([Vector(middles[path[0]]), Vector(middles[e])], [0.05, 0.02], 1)
        if k not in kept:
            continue
        tip = Vector(middles[e])
        along = tip - Vector(middles[path[max(0, len(path) - 6)]])
        along = along.normalized() if along.length > 1e-3 else Vector((0, 0, 1))
        own = int(np.argmin(np.abs(tiers - tip.z)))
        past = spec['past'] * (1 + spec['ragged'] * wander(tip, (own + 1) % len(tiers)))
        spots = [(tip, False), (tip + along * past * (1 + 2 * max(0.0, along.z)) / 3, True)]
        mark = spec['spacing']
        for c in reversed(path):
            if distance[e] - distance[c] < mark:
                continue
            mark += spec['spacing']
            spots.append((Vector(middles[c]), True))
        for p, settles in spots:
            if p.z < base or math.hypot(p.x, p.y) < spec['clear']:
                continue
            out = min(1.0, math.hypot(p.x, p.y) / reach)
            tier = int(np.argmin(np.abs(tiers - p.z)))
            layer = float(tiers[tier]) + spec['wave'] * wander(p, tier)
            settles = settles and rng.random() > spec['free']
            bend = spec['droop'] * out * out * (0.35 + 0.65 * max(0.0, p.z - base) / (top - base))
            q = Vector((p.x, p.y, p.z + (layer - p.z) * (spec['settle'] if settles else 0.0) - bend))
            if any((q - c).length < 0.7 * spec['spacing'] for c, _, _ in plant.pads):
                continue
            size = half * (0.8 + 0.4 * rng.random()) * (1.15 - 0.45 * out)
            plant.pad(tuple(q + Vector((0, 0, thick * 0.3))), (size, size, thick), branch)
    return plant


def taper_ends(obj, ends, inverse, middles, distance, parent, limb, length):
    """
    Draws each limb's blunt end out to a point: over its last `length` meters, or most of a shorter
    limb, the wood narrows evenly toward the limb's middle line, to a twig at the very end. The
    middle line runs through the middles of the slices that lie equally far along the wood.
    """
    mesh = obj.data
    co = positions(mesh)
    out = co.copy()
    far = distance[inverse]
    of = limb[inverse]
    slice_length = 0.06
    for k, end in enumerate(ends):
        own = np.where(of == k)[0]
        if not len(own):
            continue
        last, first = distance[end], far[own].min()
        reach = min(length, 0.8 * (last - first))
        own = own[far[own] > last - reach]
        if reach < 2 * slice_length or not len(own):
            continue
        left = np.maximum(last - far[own], 0.0)
        slices = (left / slice_length).astype(int)
        # A slice takes only the wood round the limb's own path, not a twig that runs beside it.
        path, cell = [], end
        while cell >= 0 and distance[cell] > last - reach:
            path.append(cell)
            cell = parent[cell]
        steps = np.array([last - distance[c] for c in path])
        beside = np.stack([np.interp(left, steps, middles[path][:, axis]) for axis in range(3)], axis=1)
        near = np.linalg.norm(co[own] - beside, axis=1) < 0.2
        own, left, slices = own[near], left[near], slices[near]
        if not len(own):
            continue
        count = np.bincount(slices)
        line = np.stack([np.bincount(slices, co[own, axis]) for axis in range(3)], axis=1)
        held = np.where(count > 0)[0]
        line = line[held] / count[held][:, None]
        at = left / slice_length - 0.5
        middle = np.stack([np.interp(at, held, line[:, axis]) for axis in range(3)], axis=1)
        pull = 0.93 * np.clip(1 - left / reach, 0, 1)
        out[own] += (middle - co[own]) * pull[:, None]
    mesh.vertices.foreach_set('co', out.astype(np.float32).ravel())
    mesh.update()

def cut_wood(obj, gone):
    """
    Deletes the wood's vertices marked `gone`, then any piece that the cut parts from the trunk,
    and closes each cut end, as `trim_twigs` closes the pines'.
    """
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.verts.ensure_lookup_table()
    open_before = {e.index for e in bm.edges if e.is_boundary}
    bmesh.ops.delete(bm, geom=[bm.verts[i] for i in np.where(gone)[0]], context='VERTS')
    drop_loose(bm, 0.03, 400)
    close_cuts(bm, open_before)
    bm.to_mesh(mesh)
    bm.free()


def spray_shades(spec, plant, places, rng):
    """
    The color that each leaf card takes over its map, from the spec's `dark` inside and under the
    crown to its `light` at its rim and on top. A slow wave over the crown shifts it, so whole
    sprays change shade together, and the lower side of each layer stays dark.
    """
    at = np.array([tuple(p) for p, _, _ in places])
    up = np.array([n.z for _, n, _ in places])
    base, top = at[:, 2].min(), at[:, 2].max()
    out = np.hypot(at[:, 0], at[:, 1]) / plant_reach(plant)
    turns = rng.random((3, 3)) * 2 * math.pi
    wave = sum(np.sin(at[:, 0] * fx + a) * np.sin(at[:, 1] * fy + b) * np.cos(at[:, 2] * fz + c)
               for (fx, fy, fz), (a, b, c) in zip(((1.1, 0.8, 1.3), (1.9, 2.3, 1.7), (3.1, 2.7, 2.2)), turns))
    share = 0.62 * out + 0.4 * (at[:, 2] - base) / (top - base) - 0.12 + 0.17 * wave
    share = smoothstep(0.0, 1.0, share) * (0.35 + 0.65 * smoothstep(-0.5, 0.35, up))
    dark, light = np.array(spec['dark']), np.array(spec['light'])
    return dark + (light - dark) * share[:, None]


def build_maple(name, spec, raw, leaf_mat, rng):
    """
    The maple's wood objects at each level and its leaves object, its plant, its number of limb ends
    and of broken limbs cut, and the wood levels' measured errors.
    """
    path = os.path.join(raw, spec['raw'])
    with open(path, 'rb') as f:
        found = hashlib.sha256(f.read()).hexdigest()
    if found != spec['sha256']:
        raise SystemExit(f"{path} is not the raw trunk that {name} is built from: its SHA-256 is {found}, not {spec['sha256']}")
    wood, maps = import_raw(path, f'{name}-raw', spec['height'], spec['turn'], spec['sink'])
    wood.data.materials.append(raw_bark(maps, name, 512))
    # The vertex colors bring the bark's mean color to the concept's.
    shade = linear(spec['bark']) / np.maximum(linear(maps['Base Color'][..., :3].reshape(-1, 3).mean(axis=0)), 1e-3)
    co = positions(wood.data)
    edges = np.empty(len(wood.data.edges) * 2, np.int32)
    wood.data.edges.foreach_get('vertices', edges)
    ends, inverse, middles, distance, parent, limb, around = limb_ends(co, edges.reshape(-1, 2), spec['height'] / 120, spec['height'] / 25)
    starts = limb_starts(ends, distance, limb)
    # A broken limb hangs, its end well below where it leaves its parent, or it stays low under the
    # crown, where it would stand bare.
    broken = {k for k, (e, s) in enumerate(zip(ends, starts))
              if middles[e][2] < middles[s][2] - spec['hang'] or middles[e][2] < spec['low'] * spec['height']}
    plant = maple_crown(spec, ends, middles, distance, parent, set(range(len(ends))) - broken, rng)
    taper_ends(wood, ends, inverse, middles, distance, parent, limb, spec['taper'])
    pine_wood(wood, plant, inverse, limb_phases(ends, starts, distance, parent, limb), shade)
    # Each is cut where it stands out past the trunk, so the trunk's own wood, which may lead to a
    # low limb from the foot, stays whole.
    out = np.hypot(middles[:, 0], middles[:, 1]) > spec['clear'] + spec['stub']
    gone = np.isin(limb, list(broken)) & out
    cut_wood(wood, gone[inverse])
    places = crown_cards(plant, rng, spec['cards'], spec['up'], spec['depth'])
    full = decimated(wood, spec['wood'][0], f'{name}-wood')
    leaves = leaf_part(spec, plant, places, rng)
    # Each card's vertices follow one another, as many for each.
    corners = len(leaves.colors) // len(places)
    for i, tone in enumerate(spray_shades(spec, plant, places, rng)):
        for v in range(corners * i, corners * (i + 1)):
            leaves.colors[v] = tuple(c * t for c, t in zip(leaves.colors[v], tone))
    objects, errors = [full, leaves.build(f'{name}-leaves', leaf_mat)], {f'{name}-wood': []}
    for k in range(1, len(spec['wood'])):
        level = decimated(wood, spec['wood'][k], f'{name}-wood-{k}')
        errors[f'{name}-wood'].append(level_error(level, full, limit=spec['limit'] * spec['height']))
        objects.append(level)
    raw_mesh = wood.data
    bpy.data.objects.remove(wood)
    bpy.data.meshes.remove(raw_mesh)
    return objects, plant, len(ends), len(broken), errors


def tinted(mat, name, tint):
    """
    A copy of a material whose base color is multiplied by `tint`, given in sRGB, as the scene's
    row colors multiply each copy's.
    """
    copy = mat.copy()
    copy.name = name
    nodes, links = copy.node_tree.nodes, copy.node_tree.links
    socket = nodes.get('Principled BSDF').inputs['Base Color']
    source = socket.links[0].from_socket
    mix = nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.blend_type = 'MULTIPLY'
    mix.inputs['Factor'].default_value = 1.0
    links.new(source, mix.inputs[6])
    mix.inputs[7].default_value = (*linear(tint), 1.0)
    links.new(mix.outputs[2], socket)
    return copy


# The share of a plant's vertex colors that its file stores, as the scene knows it: some go a little
# past one, and only colors up to one fit the small numbers that the other plants' colors take.
COLOR_SHARE = 0.5
# The steps from 0 to 1 of the plants' sway coordinates. Normalized 16-bit numbers hold each step
# exactly, so no thin triangle falls flat when the asset tool packs them.
SWAY_STEPS = 257


def write_plants(path, objects, masked, levels):
    """
    Exports a file of plants whose meshes all store their vertices alike, so the scene draws them with
    fewer builds of its plant shader. The colors go out at their share, and the sway in
    its steps.
    """
    meshes = {o.data for o in objects if o.type == 'MESH'}

    def scale_colors(factor):
        for mesh in meshes:
            attr = mesh.color_attributes.active_color
            colors = np.empty(len(attr.data) * 4, np.float32)
            attr.data.foreach_get('color', colors)
            colors.reshape(-1, 4)[:, :3] *= factor
            attr.data.foreach_set('color', colors)

    for mesh in meshes:
        layer = mesh.uv_layers.get('Sway')
        if layer is None:
            continue
        sway = np.empty(len(layer.data) * 2, np.float32)
        layer.data.foreach_get('uv', sway)
        layer.data.foreach_set('uv', np.round(sway * SWAY_STEPS) / SWAY_STEPS)
    scale_colors(COLOR_SHARE)
    counts = export(path, objects, masked, levels)
    scale_colors(1 / COLOR_SHARE)
    return counts


def main():
    out, shots = arguments('creek.py')
    rng = np.random.default_rng(SEED)

    atlas = image('leaves', leaf_atlas(2048, rng))
    leaf_mat = material('leaves', atlas, cutout=True, roughness=0.65)
    barks = {}
    for kind in ('oak', 'beech', 'birch'):
        color, height, rough = bark(kind, 512, 1024, rng)
        barks[kind] = material(
            f'bark-{kind}',
            image(f'bark-{kind}-color', color),
            image(f'bark-{kind}-normal', half(normal_map(height, {'oak': 9, 'beech': 3, 'birch': 4}[kind])), 'Non-Color'),
            image(f'bark-{kind}-orm', half(orm(occlusion_of(height, 16), rough)), 'Non-Color'),
        )
    tree_objects, counts = [], {}
    for name, spec in TREES.items():
        parts, levels, wood_tris, leaf_tris = build_tree(name, spec, barks[spec['bark']], leaf_mat, rng)
        tree_objects += parts + levels
        counts[name] = (wood_tris, leaf_tris)

    fern_mat = material('fern', image('fern', fern_frond(256, 1024, rng)), cutout=True, roughness=0.7)
    hosta_mat = material('hosta', image('hosta', broad_leaf(512, rng)), cutout=True, roughness=0.8)
    shrub_mat = material('shrub', atlas, cutout=True, roughness=0.65)
    flower_mat = material('flowers', image('flowers', flower_atlas(512, rng)), cutout=True, roughness=0.6)
    # The fern's and the hosta's lower levels replay the random draws that built them, so their
    # fronds and leaves lie where the full ones do, and the stream goes on as it did for the rest.
    def replay(state):
        again = np.random.Generator(type(rng.bit_generator)())
        again.bit_generator.state = state
        return again

    before_fern = rng.bit_generator.state
    fern = build_fern(fern_mat, rng).build('fern', fern_mat)
    before_hosta = rng.bit_generator.state
    hosta = build_hosta(hosta_mat, rng).build('hosta', hosta_mat)
    plants = [fern, hosta, build_shrub(shrub_mat, rng).build('shrub', shrub_mat), build_flowers(flower_mat, rng).build('flowers', flower_mat)]
    plant_errors = {'fern': [], 'hosta': []}
    for k, (fern_level, hosta_level) in enumerate((((4, 1), (4, 3)), ((2, 1), (3, 2))), start=1):
        lower = {
            'fern': build_fern(fern_mat, replay(before_fern), *fern_level).build(f'fern-{k}', fern_mat),
            'hosta': build_hosta(hosta_mat, replay(before_hosta), *hosta_level).build(f'hosta-{k}', hosta_mat),
        }
        for name, obj in lower.items():
            plant_errors[name].append(level_error(obj, fern if name == 'fern' else hosta, limit=0.12))
        plants += list(lower.values())

    color, height, rough = rock_texture(1024, rng)
    rock_mat = material(
        'rock',
        image('rock-color', color),
        image('rock-normal', half(normal_map(height, 6)), 'Non-Color'),
        image('rock-orm', half(orm(occlusion_of(height, 24), rough)), 'Non-Color'),
    )
    cave, _ = build_cave(rock_mat, rng)

    report = {}
    errors = [level['error'] for level in TREE_LEVELS]
    report.update(export(os.path.join(out, 'trees.glb'), tree_objects, {'leaves'}, errors))
    report.update(export(os.path.join(out, 'plants.glb'), plants, {'fern', 'hosta', 'shrub', 'flowers'}, plant_errors))
    report.update(export(os.path.join(out, 'cave.glb'), [cave], set()))

    # The pines draw from random streams of their own, after the other models, so they leave every
    # other file as it was, and a build that does not want them skips them and their raw trunks.
    wanted = PINES if 'pines' in chosen_models() else {}
    files = ['trees.glb', 'plants.glb', 'cave.glb']
    crowns = {}
    if wanted:
        raw = raw_folder()
        needles = material(
            'needles', image('needles', pine_atlas(1024, np.random.default_rng((SEED, 50)), NEEDLE_TONES)),
            cutout=True, roughness=0.7,
        )
        pines = []
        errors = {}
        for name, spec in wanted.items():
            objects, plant, ends, tiers, cut, measured = build_pine(name, spec, raw, needles, np.random.default_rng((SEED, 51, sum(map(ord, name)))))
            pines += objects
            crowns[name] = (plant, ends, tiers, cut)
            errors.update(measured)
        report.update(write_plants(os.path.join(out, 'pines.glb'), pines, {'needles'}, errors))
        files.append('pines.glb')

    # The garden's ground plants, after the pines, from streams of their own, so they too leave
    # every other file as it was.
    grounds = GARDEN if 'garden' in chosen_models() else {}
    ground_errors = {}
    if grounds:
        tufts, mats = garden_atlases(1024, np.random.default_rng((SEED, 80)))
        tuft_mat = material('garden-tufts', image('garden-tufts', tufts), cutout=True, roughness=1.0)
        mats_image = image('garden-mats', mats[..., :3])
        mat_mat = material('garden-mats', mats_image, roughness=1.0)
        # Moss is matt: the sky's sheen on it would grey its golden green.
        moss_mat = material('garden-moss', mats_image, roughness=1.0)
        moss_mat.node_tree.nodes.get('Principled BSDF').inputs['Specular IOR Level'].default_value = 0.0
        needles = material(
            'rim-needles', image('rim-needles', pine_atlas(1024, np.random.default_rng((SEED, 120)), CONIFER_TONES)),
            cutout=True, roughness=0.7,
        )
        ground = []
        for ident, (name, spec) in enumerate(grounds.items()):
            mats_of = (needles, needles) if spec.get('needles') else (tuft_mat, moss_mat if spec.get('matt') else mat_mat)
            objects, (high, across), measured = build_ground_plant(name, spec, *mats_of, np.random.default_rng((SEED, 82, ident)), ident)
            ground += objects
            ground_errors.update(measured)
            print(f'CREEK {name}: {high:.2f} m high, {across:.2f} m across')
        report.update(write_plants(os.path.join(out, 'garden.glb'), ground, {'garden-tufts', 'rim-needles'}, ground_errors))
        files.append('garden.glb')

    # The maple, after the garden, from streams of its own, so it too leaves every other file as it
    # was.
    maple_errors = {}
    if 'maples' in chosen_models():
        leaf_mat = material('maple-leaves', image('maple-leaves', maple_atlas(1024, np.random.default_rng((SEED, 100)))),
                            cutout=True, roughness=0.75)
        objects, plant, ends, broken, maple_errors = build_maple('maple', MAPLE, raw_folder(), leaf_mat, np.random.default_rng((SEED, 101)))
        print(f'CREEK maple: {plant_top(plant):.1f} m high, {2 * plant_reach(plant):.1f} m across, {ends} limb ends, '
              f'{broken} broken limbs cut, {len(plant.pads)} pads')
        report.update(write_plants(os.path.join(out, 'maples.glb'), objects, {'maple-leaves'}, maple_errors))
        files.append('maples.glb')

    for name, triangles in report.items():
        print(f'CREEK {name}: {triangles} triangles')
    for name, (plant, ends, tiers, cut) in crowns.items():
        print(f'CREEK {name}: {plant_top(plant):.1f} m high, {2 * plant_reach(plant):.1f} m across, '
              f'{ends} limb ends, {tiers} tiers, {len(plant.pads)} pads, {cut} vertices of bare twig cut')
    for part, measured in sorted({**plant_errors, **(errors if wanted else {}), **ground_errors, **maple_errors}.items()):
        print(f"CREEK {part} level errors: {', '.join(f'{e} m (switch at {e / PIXEL_PER_METER:.0f} m)' for e in measured)}")
    for file in files:
        print(f'CREEK {file}: {os.path.getsize(os.path.join(out, file)) / 1e6:.2f} MB')
    if shots:
        # Each group's pictures render when its model is asked for, as a build of every model does.
        chosen = chosen_models()
        for name in TREES if 'trees' in chosen else ():
            parts = [bpy.data.objects[f'{name}-wood'], bpy.data.objects[f'{name}-leaves']]
            preview(parts, os.path.join(shots, f'{name}.png'))
            close_up(parts, os.path.join(shots, f'{name}-close.png'))
        for plant in plants if 'plants' in chosen else ():
            preview([plant], os.path.join(shots, f'{plant.name}.png'))
            close_up([plant], os.path.join(shots, f'{plant.name}-close.png'), box=(0.25, 0.75, 0.2, 0.7))
        if 'cave' in chosen:
            preview([cave], os.path.join(shots, 'cave.png'), (0.3, -2.2, 0.35))
        preview_pines(shots, wanted)
        preview_grounds(shots, grounds)
        if 'maples' in chosen:
            preview_maple(shots)


def preview_maple(shots):
    """
    Renders the maple under the overcast sky with its leaves in each copy's color: from the
    concept's height, with and without the ground, from the side, and close up.
    """
    leaves = bpy.data.objects['maple-leaves']
    plain = leaves.data.materials[0]
    parts = [bpy.data.objects['maple-wood'], leaves]
    for color, tint in MAPLE_TINTS.items():
        leaves.data.materials[0] = tinted(plain, f'maple-leaves-{color}', tint)
        overcast(parts, os.path.join(shots, f'maple-{color}-concept.png'), 0, 15, (960, 960))
        if color == 'orange':
            overcast(parts, os.path.join(shots, f'maple-{color}-concept-matte.png'), 0, 15, (960, 960), matte=True)
            overcast(parts, os.path.join(shots, f'maple-{color}-side.png'), 90, 10, (960, 960))
            overcast(parts, os.path.join(shots, f'maple-{color}-close.png'), 0, 15, (1440, 960), 2.2, 0.7)
    leaves.data.materials[0] = plain


def preview_grounds(shots, grounds):
    """
    Renders each ground plant under the overcast sky: from the concept's height, with and without
    the ground, from the side, and its body's levels at a page's size, each under the full tufts.
    """
    for name in grounds:
        tufts = [o for o in (bpy.data.objects.get(f'{name}-tufts'),) if o]
        levels = [[bpy.data.objects[f'{name}-body{suffix}'], *tufts] for suffix in ('', '-1', '-2')]
        parts = levels[0]
        overcast(parts, os.path.join(shots, f'{name}-concept.png'), 0, 20, (640, 640))
        overcast(parts, os.path.join(shots, f'{name}-concept-matte.png'), 0, 20, (640, 640), matte=True)
        overcast(parts, os.path.join(shots, f'{name}-side.png'), 90, 8, (640, 640))
        overcast_levels(levels, os.path.join(shots, f'{name}-levels-20m-concept.png'), 20, 27)


# The angle, in degrees, at which the garden's opening camera looks down at each pine's crown, from
# where the scene stands the pines.
GARDEN_DOWN = {'pine-tall': 8, 'pine-narrow': 7, 'pine-low': 11}


def preview_pines(shots, pines):
    """Renders each pine's views and close views under the overcast sky into `shots`."""
    for name in pines:
        parts = [bpy.data.objects[f'{name}-{part}'] for part in ('wood', 'leaves', 'bodies')]
        # The concept's camera looks down about 27 degrees under an overcast sky, at the pine's flat
        # face, and the garden's opening camera at the pine's own angle; the other views show the
        # sides they hide: the side, where the pine shows end-on, the back, the top and the crown
        # from below.
        views = (('concept', 0, 27), ('garden', 0, GARDEN_DOWN[name]), ('side', 90, 10), ('back', 180, 10), ('top', 30, 70), ('below', 0, -25))
        for view, azimuth, down in views:
            overcast(parts, os.path.join(shots, f'{name}-{view}.png'), azimuth, down)
        # The concept's and the garden's views again with no ground or sky, for the measures of
        # layers and bare trunk.
        for view, azimuth, down in views[:2]:
            overcast(parts, os.path.join(shots, f'{name}-{view}-matte.png'), azimuth, down, matte=True)
        # Close views of the crown's middle, from the concept's camera and from below.
        overcast(parts, os.path.join(shots, f'{name}-close.png'), 0, 27, (1440, 960), 2.2, 0.7)
        overcast(parts, os.path.join(shots, f'{name}-close-below.png'), 0, -25, (1440, 960), 2.2, 0.6)


def chosen_models():
    """The models that `--models <a,b>` after `--` names, or every model the script writes."""
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if '--models' not in args:
        return ('trees', 'plants', 'cave', 'pines', 'garden', 'maples')
    return tuple(args[args.index('--models') + 1].split(','))


def raw_folder():
    """The folder of raw Tripo3D models that `--raw` names after `--`."""
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if '--raw' not in args:
        raise SystemExit('Give the folder of raw models: blender --background --python creek.py -- <folder> --raw <folder>')
    return os.path.abspath(args[args.index('--raw') + 1])


def overcast_light(objects, size):
    """
    Stages the objects under an overcast sky: a pale grey dome as bright as the concept's sky, and
    a faint, wide sun from the upper left and front, so nothing casts a hard shadow. The plain view
    transform shows each color as the sky lights it, with no tone curve, so a picture's tones
    compare with the concept's. It returns the camera, the objects' bounds and the call that puts
    the light and the view back.
    """
    cam, low, high = stage(objects, (0.64, 0.64, 0.68), size, 64)
    scene = bpy.context.scene
    # Rays pass through many cutout cards in a crown, and run out of bounces into black otherwise.
    scene.cycles.transparent_max_bounces = 64
    scene.world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.0
    sun = bpy.data.objects['preview-sun']
    sun.data.energy, sun.data.angle = 1.5, math.radians(50)
    sun.rotation_euler = (math.radians(40), 0, math.radians(-35))
    view = scene.view_settings.view_transform
    scene.view_settings.view_transform = 'Standard'

    def restore():
        scene.view_settings.view_transform = view
        sun.data.angle = math.radians(0.526)

    return cam, low, high, restore


def overcast(objects, path, azimuth, down, size=(960, 960), zoom=1.0, aim=0.5, matte=False):
    """
    Renders the objects under the overcast sky, standing on a mossy ground when seen from above. The
    camera looks from
    `azimuth` degrees around the vertical, measured from the front, and `down` degrees above level,
    at the point `aim` of the way up the objects, from close enough that `zoom` times their size
    fills the frame. A `matte` picture leaves out the ground and the sky, so a measure can tell the
    plant from what is behind it.
    """
    cam, low, high, restore = overcast_light(objects, size)
    ground = bpy.data.objects.get('preview-ground')
    if ground is None:
        plane = Builder()
        plane.face(*(plane.vertex((x * 30, y * 30, 0), (0, 0), (1, 1, 1)) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))))
        moss = material('preview-moss', image('preview-moss', np.full((4, 4, 3), (0.36, 0.33, 0.17), np.float32)))
        ground = plane.build('preview-ground', moss)
    # The ground shows only from above it, as a camera under it would see nothing else.
    ground.hide_render = matte or down < 0
    bpy.context.scene.render.film_transparent = matte
    middle, radius = (low + high) / 2, (high - low).length / 2
    middle.z = low.z + aim * (high.z - low.z)
    a, d = math.radians(azimuth), math.radians(down)
    direction = Vector((math.sin(a) * math.cos(d), -math.cos(a) * math.cos(d), math.sin(d)))
    cam.data.type = 'PERSP'
    cam.data.sensor_fit = 'AUTO'
    cam.data.lens = 50
    cam.location = middle + direction * radius * 2.3 / zoom
    cam.rotation_euler = (middle - cam.location).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    ground.hide_render = True
    bpy.context.scene.render.film_transparent = False
    restore()


def overcast_levels(groups, path, distance, down):
    """
    The levels of a plant side by side under the overcast sky, each as a page's camera sees it
    from `distance` meters, `down` degrees above level: a 45 degree view on a screen 1,080 pixels
    high, so each level draws at the size in pixels that the page gives it there. Each level is
    drawn on its own and cut to its outline, so none is cut by the frame.
    """
    width, height = 1920, 1080
    pictures = []
    for group in groups:
        cam, low, high, restore = overcast_light(group, (width, height))
        middle = (low + high) / 2
        d = math.radians(down)
        cam.data.type = 'PERSP'
        cam.data.sensor_fit = 'VERTICAL'
        cam.data.angle_y = math.radians(45)
        cam.location = middle + Vector((0, -math.cos(d), math.sin(d))) * distance
        cam.rotation_euler = (middle - cam.location).to_track_quat('-Z', 'Y').to_euler()
        scene = bpy.context.scene
        scene.render.film_transparent = True
        whole = f'{path[:-4]}-part.png'
        scene.render.filepath = whole
        bpy.ops.render.render(write_still=True)
        scene.render.film_transparent = False
        restore()
        shot = bpy.data.images.load(whole)
        texels = np.array(shot.pixels[:], np.float32).reshape(height, width, 4)
        bpy.data.images.remove(shot)
        os.remove(whole)
        rows = np.where(texels[..., 3].max(axis=1) > 0)[0]
        cols = np.where(texels[..., 3].max(axis=0) > 0)[0]
        pictures.append(texels[max(0, rows[0] - 8):rows[-1] + 9, max(0, cols[0] - 8):cols[-1] + 9])
    tall = max(p.shape[0] for p in pictures)
    sky = np.array([0.64, 0.64, 0.68], np.float32) ** (1 / 2.2)
    sheet = []
    for p in pictures:
        # The levels stand on one line, each over the sky's color.
        padded = np.zeros((tall, p.shape[1] + 16, 4), np.float32)
        padded[:p.shape[0], 8:8 + p.shape[1]] = p
        flat = np.ones_like(padded)
        flat[..., :3] = padded[..., :3] * padded[..., 3:4] + sky * (1 - padded[..., 3:4])
        sheet.append(flat)
    both = np.ascontiguousarray(np.concatenate(sheet, axis=1))
    img = bpy.data.images.new(os.path.basename(path), both.shape[1], both.shape[0], alpha=False)
    img.pixels.foreach_set(both.ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)

main()
