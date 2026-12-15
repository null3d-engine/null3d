// The baked light demo's room, made in code as one GLB file: plaster walls, an oak floor, a window
// with a cross of bars in the left wall, and three plinths. Every face has a tile of its own in the
// light map, with a texel of margin around it, so the linear filter never reads a neighbor's light.
// Each part carries the tile's coordinates as its second set of texture coordinates. Two metal
// props stand on the plinths: they take no light map, and show the room only by reflection.
import type { SketchContext } from '@null3d/engine';
import { createObjectUrl } from '@null3d/engine/host/services/blob';
import { create2dCanvas } from '@null3d/engine/host/services/canvas2d';
import { createImageData } from '@null3d/engine/host/services/images';
import { lathe } from '@null3d/geometry';
import { surfaceMaps } from '../lib/compare-scene';
import { glb, packArrays } from '../lib/glb';

export type Vec3 = readonly [number, number, number];

/** A box, by its least and greatest corners, drawn with one of the file's materials. */
export interface Box {
	min: Vec3;
	max: Vec3;
	material: number;
}

/** A flat rectangle: a corner, two edges and the normal, and its tile of the light map. */
export interface Face {
	corner: Vec3;
	u: Vec3;
	v: Vec3;
	normal: Vec3;
	material: number;
	/** The tile's first texel inside its margin, and its texels along `u` and `v`. */
	tile: [number, number, number, number];
}

/** The file's materials, in file order, with each one's linear color, which its bounce takes. */
export const MATERIALS = [
	{ name: 'Plaster', color: [0.78, 0.72, 0.64], roughness: 0.9 },
	{ name: 'Oak floor', color: [0.45, 0.22, 0.09], roughness: 0.7 },
	{ name: 'Clay', color: [0.55, 0.2, 0.09], roughness: 0.8 },
	{ name: 'Stone', color: [0.46, 0.44, 0.41], roughness: 0.75 },
	{ name: 'Slate', color: [0.3, 0.33, 0.37], roughness: 0.6 },
	{ name: 'Window frame', color: [0.12, 0.09, 0.07], roughness: 0.6 },
] as const;

/** The room's inside, in meters, and the window in its wall of least x. */
export const ROOM: Box = { min: [-3, 0, -4], max: [3, 3, 2], material: 0 };
export const WINDOW = { y: [0.6, 2.5], z: [-3.4, -0.8] } as const;
/** The boxes that block light: the plinths, and the window's bars. */
export const BOXES: readonly Box[] = [
	{ min: [-2.3, 0, -2.2], max: [-1.6, 0.8, -1.5], material: 2 },
	{ min: [1.2, 0, -3.4], max: [1.7, 1.9, -2.9], material: 3 },
	{ min: [0.2, 0, -1.9], max: [1.8, 0.45, -1.4], material: 4 },
	{ min: [-3.04, 0.6, -2.13], max: [-2.96, 2.5, -2.07], material: 5 },
	{ min: [-3.04, 1.52, -3.4], max: [-2.96, 1.58, -0.8], material: 5 },
];
/** The layer of the metal props, which the camera draws and the room's probe leaves out. */
export const PROPS = 2;
/** The vase's profile: the radius and height of each point, in meters, from its foot to its lip. */
const VASE = [0, 0, 0.165, 0, 0.21, 0.15, 0.1125, 0.33, 0.135, 0.48, 0.1725, 0.525];

/**
 * A brass vase on the clay plinth and a steel ball on the slate bench. They stay off the probe's
 * layer, so its captures never hold them, and they bake no shadow into the room's light map.
 */
export function metalProps({ scene, geometry, materials }: SketchContext): void {
	const points = VASE.flatMap((_, k) =>
		k % 2 === 0 ? [[VASE[k], VASE[k + 1]] as [number, number]] : [],
	);
	scene.createMesh({
		mesh: geometry.fromArrays(lathe({ points, segments: 64 })),
		material: materials.standard({
			color: '#e0a861',
			metalness: 1,
			roughness: 0.28,
			doubleSided: true,
		}),
		position: [-1.95, 0.8, -1.85],
		layers: PROPS,
	});
	scene.createMesh({
		mesh: geometry.sphere({ radius: 0.22, widthSegments: 64, heightSegments: 32 }),
		material: materials.standard({ color: '#eceef2', metalness: 1, roughness: 0.05 }),
		position: [1.3, 0.67, -1.65],
		layers: PROPS,
	});
}

/** Texels of the light map per meter, and the light map's width in texels. */
const DENSITY = 20;
export const LIGHT_MAP_WIDTH = 512;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const along = (a: Vec3, u: Vec3, s: number, v: Vec3, t: number): Vec3 =>
	[0, 1, 2].map((i) => a[i] + s * u[i] + t * v[i]) as unknown as Vec3;

/** A rectangle from a corner and two edges, whose normal is the edges' cross product. */
function face(corner: Vec3, u: Vec3, v: Vec3, material: number): Face {
	const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
	const normal = scale(n, 1 / Math.hypot(...n));
	return { corner, u, v, normal, material, tile: [0, 0, 0, 0] };
}

/** The six faces of a box, facing out, or facing in for the room. */
function boxFaces({ min, max, material }: Box, inward = false): Face[] {
	const [dx, dy, dz] = sub(max, min);
	const sides: [Vec3, Vec3, Vec3][] = [
		[
			[max[0], min[1], max[2]],
			[0, 0, -dz],
			[0, dy, 0],
		],
		[min, [0, 0, dz], [0, dy, 0]],
		[
			[min[0], max[1], max[2]],
			[dx, 0, 0],
			[0, 0, -dz],
		],
		[min, [dx, 0, 0], [0, 0, dz]],
		[
			[min[0], min[1], max[2]],
			[dx, 0, 0],
			[0, dy, 0],
		],
		[
			[max[0], min[1], min[2]],
			[-dx, 0, 0],
			[0, dy, 0],
		],
	];
	return sides.map(([c, u, v]) => (inward ? face(c, v, u, material) : face(c, u, v, material)));
}

/** The room's faces: the floor takes the oak, and the wall with the window opens around it. */
function roomFaces(): Face[] {
	const shell = boxFaces(ROOM, true);
	const wall = shell[1] as Face;
	const [y0, y1] = WINDOW.y.map((y) => (y - ROOM.min[1]) / (ROOM.max[1] - ROOM.min[1]));
	const [z0, z1] = WINDOW.z.map((z) => (z - ROOM.min[2]) / (ROOM.max[2] - ROOM.min[2]));
	const part = (s0: number, s1: number, t0: number, t1: number) =>
		face(
			along(wall.corner, wall.u, s0, wall.v, t0),
			scale(wall.u, s1 - s0),
			scale(wall.v, t1 - t0),
			0,
		);
	(shell[3] as Face).material = 1;
	return [
		...shell.filter((f) => f !== wall),
		part(0, y0 as number, 0, 1),
		part(y1 as number, 1, 0, 1),
		part(y0 as number, y1 as number, 0, z0 as number),
		part(y0 as number, y1 as number, z1 as number, 1),
	];
}

/** Every face of the room, with its tile placed in rows across the light map. */
export function faces(): { faces: Face[]; height: number } {
	const all = [...roomFaces(), ...BOXES.flatMap((box) => boxFaces(box))];
	const size = (edge: Vec3) => Math.max(1, Math.ceil(Math.hypot(...edge) * DENSITY));
	const sorted = [...all].sort((a, b) => size(b.v) - size(a.v));
	let [x, y, row] = [0, 0, 0];
	for (const f of sorted) {
		const [w, h] = [size(f.u), size(f.v)];
		if (x + w + 2 > LIGHT_MAP_WIDTH) [x, y, row] = [0, y + row, 0];
		f.tile = [x + 1, y + 1, w, h];
		[x, row] = [x + w + 2, Math.max(row, h + 2)];
	}
	return { faces: all, height: y + row };
}

/** The oak floor's color and normal maps as PNG files: planks that tile over a meter. */
async function oak(): Promise<string[]> {
	const maps = surfaceMaps('crate', 256, 7);
	return Promise.all(
		[maps.color, maps.normal].map(async ({ data, size }) => {
			const { canvas, context } = create2dCanvas(size, size);
			// The color map keeps the height in its alpha, which an opaque floor does not need.
			const pixels = new Uint8ClampedArray(data);
			for (let k = 3; k < pixels.length; k += 4) pixels[k] = 255;
			context.putImageData(createImageData(pixels, size, size), 0, 0);
			return createObjectUrl(await canvas.convertToBlob({ type: 'image/png' }));
		}),
	);
}

/** The room as a GLB file: one part per material, with the floor's maps at their addresses. */
export async function roomFile(
	all: readonly Face[],
	height: number,
): Promise<ReturnType<typeof glb>> {
	const [color, normal] = await oak();
	const arrays: ArrayBufferView[] = [];
	const meshes = MATERIALS.map((_, material) => {
		const mine = all.filter((f) => f.material === material);
		const positions = new Float32Array(mine.length * 12);
		const normals = new Float32Array(mine.length * 12);
		const uvs = new Float32Array(mine.length * 8);
		const lightUvs = new Float32Array(mine.length * 8);
		const indices = new Uint16Array(mine.length * 6);
		mine.forEach((f, k) => {
			const [tx, ty, tw, th] = f.tile;
			[0, 1, 3, 2].forEach((corner, i) => {
				const [s, t] = [corner & 1, corner >> 1];
				positions.set(along(f.corner, f.u, s, f.v, t), (k * 4 + i) * 3);
				normals.set(f.normal, (k * 4 + i) * 3);
				uvs.set([s * Math.hypot(...f.u), t * Math.hypot(...f.v)], (k * 4 + i) * 2);
				lightUvs.set([(tx + s * tw) / LIGHT_MAP_WIDTH, (ty + t * th) / height], (k * 4 + i) * 2);
			});
			indices.set(
				[0, 1, 2, 0, 2, 3].map((i) => k * 4 + i),
				k * 6,
			);
		});
		const first = arrays.length;
		arrays.push(positions, normals, uvs, lightUvs, indices);
		const bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
		for (let k = 0; k < positions.length; k++) {
			bounds.min[k % 3] = Math.min(bounds.min[k % 3] as number, positions[k] as number);
			bounds.max[k % 3] = Math.max(bounds.max[k % 3] as number, positions[k] as number);
		}
		return {
			name: MATERIALS[material]?.name,
			primitives: [
				{
					attributes: {
						POSITION: first,
						NORMAL: first + 1,
						TEXCOORD_0: first + 2,
						TEXCOORD_1: first + 3,
					},
					indices: first + 4,
					material,
				},
			],
			accessors: [
				{ componentType: 5126, count: mine.length * 4, type: 'VEC3', ...bounds },
				{ componentType: 5126, count: mine.length * 4, type: 'VEC3' },
				{ componentType: 5126, count: mine.length * 4, type: 'VEC2' },
				{ componentType: 5126, count: mine.length * 4, type: 'VEC2' },
				{ componentType: 5123, count: mine.length * 6, type: 'SCALAR' },
			],
		};
	});
	const { bin, views } = packArrays(arrays);
	const json = {
		asset: { version: '2.0' },
		scene: 0,
		scenes: [{ nodes: meshes.map((_, k) => k) }],
		nodes: meshes.map((_, k) => ({ mesh: k })),
		meshes: meshes.map(({ name, primitives }) => ({ name, primitives })),
		materials: MATERIALS.map(({ name, color, roughness }, k) => ({
			name,
			pbrMetallicRoughness: {
				baseColorFactor: k === 1 ? [1, 1, 1, 1] : [...color, 1],
				...(k === 1 && { baseColorTexture: { index: 0 } }),
				metallicFactor: 0,
				roughnessFactor: roughness,
			},
			...(k === 1 && { normalTexture: { index: 1 } }),
		})),
		textures: [{ source: 0 }, { source: 1 }],
		images: [{ uri: color }, { uri: normal }],
		buffers: [{ byteLength: bin.byteLength }],
		bufferViews: views,
		accessors: meshes.flatMap((mesh) => mesh.accessors).map((a, k) => ({ bufferView: k, ...a })),
	};
	return glb(json, bin);
}
