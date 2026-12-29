// The impostors demo's boulders: one shape made in code, its merged cells for the middle distance and
// its two octahedral pictures for the far cards. The bake draws the boulder from every side on the
// CPU, so every GPU path shows the same card. The forest that they lie in is ../lib/pinewood.ts.
import { type DirectionalLight, type Material, math, type SketchContext } from '@null3d/engine';
import {
	bakeImpostorAtlas,
	createImpostors,
	farCellGroups,
	mergeFarGeometry,
	octahedralAtlas,
} from '@null3d/impostors';
import { hills, type Pinewood, TRACK, WOOD } from '../lib/pinewood';
import { rock } from '../lib/procedural';
import { type RockStand, scatter } from '../lib/wild';

/** The far edges of the boulders' two nearer bands, in meters from the camera. */
export const NEAR_EDGE = 90;
export const CARD_EDGE = 260;
/** The side of a cell whose boulders merge into one mesh, in meters. */
const CELL = 60;
/** The stone's linear color, and its roughness, on the meshes and in the bake. */
const STONE = [0.2, 0.185, 0.155] as const;
const ROUGHNESS = 0.92;

/** The boulder's arrays at a detail, with a color at each vertex: pale above and dark at its foot. */
function boulder(detail: number) {
	const { positions, indices, uvs } = rock(5, detail, [1.15, 0.85, 1], 0.17);
	const at = positions as Float32Array;
	const colors = new Float32Array(at.length);
	for (let k = 0; k < at.length; k += 3) {
		const tone = 0.62 + 0.42 * math.smoothstep(at[k + 1] as number, -0.5, 0.7);
		STONE.forEach((c, n) => {
			colors[k + n] = c * tone;
		});
	}
	return { positions: at, uvs: uvs as Float32Array, colors, indices: indices as Uint32Array };
}

/** Where the boulders lie: on the open slopes, away from the track and clear of the trees' trunks. */
const places = (trees: Pinewood['trees']): readonly RockStand[] =>
	scatter({
		seed: 77,
		tries: 5200,
		from: [-WOOD, -WOOD],
		to: [WOOD, WOOD],
		ground: hills,
		chance: (x, z) => 0.6 * math.smoothstep(Math.abs(Math.hypot(x, z) - TRACK), 9, 14),
		size: [0.8, 4.2],
		sink: 0.22,
		room: 14,
	}).filter((rock) =>
		trees.every(({ x, z }) => {
			const [room, away] = [1.3 * rock.size + 0.5, Math.abs(x - rock.x)];
			return away > room || Math.hypot(away, z - rock.z) > room;
		}),
	);

/** The turn of a boulder about +Y as a quaternion. */
const turnOf = (yaw: number) => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] as const;

/** Bakes the boulder's two pictures, with `cells` views along each side of the atlas. */
export function bakeBoulder(cells: number) {
	return bakeImpostorAtlas({
		atlas: octahedralAtlas(cells),
		texels: 64,
		parts: [{ ...boulder(3), roughness: ROUGHNESS }],
		...bounds(boulder(3).positions),
	});
}

/**
 * Lays the boulders three ways by distance: an instance batch near the camera, one merged mesh for
 * each cell of the ground in the middle, and cards from pictures baked at the start far out.
 */
export function layBoulders(
	ctx: SketchContext,
	trees: Pinewood['trees'],
	material: Material,
): void {
	const { scene, geometry, textures } = ctx;
	const stands = places(trees);
	const near = scene.createInstances(
		geometry.fromArrays({ ...boulder(4), computeNormals: true }),
		stands.length,
		{ material, castShadows: true, receiveShadows: true },
	);
	stands.forEach(({ x, y, z, yaw, size }, row) => {
		near.positions.set([x, y, z], row * 3);
		near.rotations.set(turnOf(yaw), row * 4);
		near.scales.set([size, size, size], row * 3);
	});
	near.markDirty();
	near.setDrawRange(0, NEAR_EDGE + 12);

	// A whole cell draws in one call. Its band overlaps its neighbors', so the rings never meet on a line.
	const coarse = boulder(2);
	const centers = stands.map(({ x, y, z }) => [x, y, z] as const);
	for (const group of farCellGroups(centers, CELL)) {
		const parts = group.map((k) => {
			const { x, y, z, yaw, size } = stands[k] as RockStand;
			const [c, s] = [Math.cos(yaw) * size, Math.sin(yaw) * size];
			return { arrays: coarse, transform: [c, 0, -s, 0, 0, size, 0, 0, s, 0, c, 0, x, y, z, 1] };
		});
		scene
			.createMesh({
				mesh: geometry.fromArrays({ ...mergeFarGeometry(parts), computeNormals: true }),
				material,
				receiveShadows: true,
			})
			.setDrawRange(NEAR_EDGE - 12, CARD_EDGE + 20);
	}

	const bake = bakeBoulder(12);
	const picture = (image: typeof bake.color, colorSpace: 'srgb' | 'linear') =>
		textures.fromData({ ...image, colorSpace, wrap: 'clamp', mipmaps: true });
	const cards = createImpostors(ctx, {
		atlas: bake.atlas,
		color: picture(bake.color, 'srgb'),
		surface: picture(bake.surface, 'linear'),
		size: bake.size,
		room: bake.room,
		depth: bake.depth,
		offset: bake.offset,
		roughness: bake.roughness,
		positions: stands.flatMap(({ x, y, z }) => [x, y, z]),
		turn: stands.map(({ yaw }) => yaw),
		receiveShadows: true,
	});
	stands.forEach(({ size }, row) => {
		cards.batch.scales.set([bake.size[0] * size, bake.size[1] * size, 1], row * 3);
	});
	cards.markDirty();
	cards.batch.setDrawRange(CARD_EDGE, Number.POSITIVE_INFINITY);
}

/** The smallest and largest corner of a list of positions. */
function bounds(positions: Float32Array) {
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	positions.forEach((value, k) => {
		min[k % 3] = Math.min(min[k % 3] as number, value);
		max[k % 3] = Math.max(max[k % 3] as number, value);
	});
	return { min, max };
}

/** Turns the sun to the hour's angle, about the world's z axis. */
export function turnSun(sun: DirectionalLight, hour: number): void {
	const turn = hour * Math.PI;
	sun.setRotation(0, 0, Math.sin(turn / 2), Math.cos(turn / 2));
}
