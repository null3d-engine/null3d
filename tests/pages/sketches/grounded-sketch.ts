// Objects that grow out of the ground: stones, a wall and the root of a tree on a terrain with full
// maps, whose grass and soil climb their feet. The ground varies in wide patches, so the picture
// must carry its tint to them as well.
//
// `blend=off` gives the objects the same maps with no ground, as they would stand without the blend;
// `sun=low` rakes the ground, and `sun=45` puts the high sun at that many degrees;
// `sun=lamp` lights the stone by a lamp alone, which `view=back` sees from the shaded side; `view=far` steps back; `view=stone` and `view=root` come close,
// and `view=back` and `view=side` see the stone away from the sun and across its light;
// `view=ball` shows a smooth ball in place of the uneven stones, whose normal map bends the light far
// around it, so the triangles behind the light's edge show where they cast shadows on themselves;
// `ground=wide` stretches the ground far past the view, so the sun's shadow maps turn coarse;
// `edge` and `height` change the band.
import { defineSketch, type SketchContext, type Texture } from '@null3d/engine';
import { groundedMaterial, groundPicture } from '@null3d/engine/ground';
import { createTerrain, terrainMaps } from '@null3d/terrain';

type Point = [number, number, number];

const switches = new URL(import.meta.url).searchParams;
const LOW = switches.get('sun') === 'low';
const LAMP = switches.get('sun') === 'lamp';
/** The high sun's angle above the ground in degrees, where the address gives one. */
const RISE = (Number.parseFloat(switches.get('sun') ?? '') * Math.PI) / 180;
/** The meters of the ground each way. A wide one stretches the sun's shadow distance with it. */
const SIZE = switches.get('ground') === 'wide' ? 1024 : 48;
const TEXELS = 256;

const hill = (x: number, z: number) =>
	0.26 * Math.sin(x * 0.55) * Math.cos(z * 0.5 + 0.6) + 0.05 * Math.sin(x * 1.9 + z * 1.3);

/** A repeatable number from 0 to 1 for three whole numbers. */
function hash(i: number, j: number, k: number): number {
	let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 1274126177);
	h = Math.imul(h ^ (h >>> 13), 1103515245);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth noise from 0 to 1 that repeats every `period` cells. */
function noise(x: number, y: number, period: number, seed: number): number {
	const column = Math.floor(x);
	const row = Math.floor(y);
	const ease = (t: number) => t * t * (3 - 2 * t);
	const across = ease(x - column);
	const at = (c: number, r: number) => hash((column + c) % period, (row + r) % period, seed);
	const top = at(0, 0) * (1 - across) + at(1, 0) * across;
	const bottom = at(0, 1) * (1 - across) + at(1, 1) * across;
	return top + (bottom - top) * ease(y - row);
}

/** The maps of an object from the height and the color of its surface at each place of one repeat. */
function objectMaps(
	{ textures }: SketchContext,
	height: (u: number, v: number) => number,
	color: (u: number, v: number, height: number) => Point,
	steep: number,
): { map: Texture; surfaceMap: Texture } {
	const colors = new Uint8Array(TEXELS * TEXELS * 4);
	const surfaces = new Uint8Array(TEXELS * TEXELS * 4);
	const at = (c: number, r: number) =>
		height(((c + TEXELS) % TEXELS) / TEXELS, ((r + TEXELS) % TEXELS) / TEXELS);
	for (let row = 0; row < TEXELS; row++)
		for (let column = 0; column < TEXELS; column++) {
			const i = (row * TEXELS + column) * 4;
			const h = at(column, row);
			const x = (at(column - 1, row) - at(column + 1, row)) * steep;
			const y = (at(column, row - 1) - at(column, row + 1)) * steep;
			const scale = 127.5 / Math.sqrt(x * x + y * y + 1);
			colors.set([...color(column / TEXELS, row / TEXELS, h), h * 255], i);
			surfaces.set([127.5 + x * scale, 127.5 + y * scale, 215, 110 + 145 * h], i);
		}
	const tiled = {
		width: TEXELS,
		height: TEXELS,
		wrap: 'repeat',
		mipmaps: true,
		anisotropy: 8,
	} as const;
	return {
		map: textures.fromData({ ...tiled, data: colors, colorSpace: 'srgb' }),
		surfaceMap: textures.fromData({ ...tiled, data: surfaces, colorSpace: 'linear' }),
	};
}

/** Rough stone: several sizes of noise, with thin cracks. */
const stoneHeight = (u: number, v: number) => {
	const broad = noise(u * 4, v * 4, 4, 1) * 0.5 + noise(u * 12, v * 12, 12, 2) * 0.3;
	const crack = Math.min(1, Math.abs(noise(u * 5, v * 5, 5, 3) - 0.5) * 14);
	return (broad + noise(u * 40, v * 40, 40, 4) * 0.2) * (0.45 + 0.55 * crack);
};
/** One round hollow, whose slopes light places that the flat surface would leave dark. */
const bowlHeight = (u: number, v: number) =>
	1 - Math.sqrt(Math.max(0.1, 1 - 2.9 * ((u - 0.5) ** 2 + (v - 0.5) ** 2)));
/** Bricks in rows, with sunk mortar. */
const brickHeight = (u: number, v: number) => {
	const row = v * 8;
	const along = u * 4 + (Math.floor(row) % 2) * 0.5;
	const inside = Math.min(
		(0.5 - Math.abs((along % 1) - 0.5)) * 9,
		(0.5 - Math.abs((row % 1) - 0.5)) * 5,
	);
	return Math.min(1, inside) * 0.7 + noise(u * 30, v * 30, 30, 5) * 0.3;
};
/** Bark: long ridges that run up the trunk. */
const barkHeight = (u: number, v: number) =>
	noise(u * 14 + noise(u * 7, v * 7, 7, 6) * 1.5, v * 14 * 0.5, 7, 7) * 0.7 +
	noise(u * 40, v * 40, 40, 8) * 0.3;

/** A grid of points over u and v from 0 to 1, turned outward, with coordinates in repeats. */
function sheet(
	columns: number,
	rows: number,
	at: (u: number, v: number) => Point,
	repeats: readonly [number, number],
) {
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	const step = 1e-3;
	for (let j = 0; j <= rows; j++)
		for (let i = 0; i <= columns; i++) {
			const u = i / columns;
			const v = j / rows;
			const [ax, ay, az] = at(u + step, v);
			const [bx, by, bz] = at(u - step, v);
			const [cx, cy, cz] = at(u, v + step);
			const [dx, dy, dz] = at(u, v - step);
			const a = [ax - bx, ay - by, az - bz] as const;
			const b = [cx - dx, cy - dy, cz - dz] as const;
			const n: Point = [
				a[1] * b[2] - a[2] * b[1],
				a[2] * b[0] - a[0] * b[2],
				a[0] * b[1] - a[1] * b[0],
			];
			const length = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) || 1;
			positions.push(...at(u, v));
			normals.push(n[0] / length, n[1] / length, n[2] / length);
			uvs.push(u * repeats[0], v * repeats[1]);
			if (i === columns || j === rows) continue;
			const k = j * (columns + 1) + i;
			indices.push(k, k + 1, k + columns + 1, k + 1, k + columns + 2, k + columns + 1);
		}
	return { positions, normals, uvs, indices };
}

/** A stone cut by a few planes, whose foot sinks into the ground. */
const stone =
	(seed: number, size: number, x: number, z: number, sunk = 0.14) =>
	(u: number, v: number) => {
		const turn = -u * Math.PI * 2;
		const fall = Math.min(Math.max(1 - v, 2e-5), 1 - 2e-5) * Math.PI;
		const way: Point = [
			Math.cos(turn) * Math.sin(fall),
			Math.cos(fall),
			Math.sin(turn) * Math.sin(fall),
		];
		let reach = 1;
		for (let k = 0; k < 9; k++) {
			const cut: Point = [
				hash(k, seed, 1) * 2 - 1,
				hash(k, seed, 2) * 1.6 - 0.5,
				hash(k, seed, 3) * 2 - 1,
			];
			const length = Math.hypot(...cut);
			const along = (way[0] * cut[0] + way[1] * cut[1] + way[2] * cut[2]) / length;
			if (along > 0.05) reach = Math.min(reach, (0.72 + 0.16 * hash(k, seed, 4)) / along);
		}
		return [
			x + way[0] * reach * size,
			hill(x, z) + size * (0.68 * way[1] * reach + 0.28 - sunk),
			z + way[2] * reach * size * 0.85,
		] as Point;
	};

/** A ball that sinks into the ground by a fifth. */
const ball = (x: number, z: number) => (u: number, v: number) => {
	const turn = -u * Math.PI * 2;
	const fall = Math.min(Math.max(1 - v, 2e-3), 1 - 2e-3) * Math.PI;
	return [
		x + 0.6 * Math.cos(turn) * Math.sin(fall),
		hill(x, z) + 0.36 + 0.6 * Math.cos(fall),
		z + 0.6 * Math.sin(turn) * Math.sin(fall),
	] as Point;
};

/** A trunk whose foot flares into five roots. */
const trunk = (x: number, z: number) => (u: number, v: number) => {
	const turn = -u * Math.PI * 2;
	const y = -0.35 + v * 4;
	const flare = 0.62 * Math.exp(-Math.max(y + 0.1, 0) * 2.6);
	const root = Math.max(0, Math.cos(turn * 5 + 1)) ** 2;
	const radius = 0.24 + flare * (0.35 + 0.65 * root) - 0.02 * y;
	return [x + Math.cos(turn) * radius, hill(x, z) + y, z + Math.sin(turn) * radius] as Point;
};

/** A straight wall from one point to another, with its foot under the ground. */
const wall = (from: readonly [number, number], to: readonly [number, number]) => {
	return (u: number, v: number): Point => [
		from[0] + (to[0] - from[0]) * u,
		hill(...from) - 0.6 + v * 3.2,
		from[1] + (to[1] - from[1]) * u,
	];
};

const VIEWS = {
	near: { fov: 50, position: [0.6, 1.5, 3.9], target: [0.35, 0.3, -0.4] },
	far: { fov: 30, position: [5, 4.4, 14], target: [0.3, 0.4, -0.5] },
	stone: { fov: 45, position: [-0.9, 0.95, 2.6], target: [-0.9, 0.2, 0.5] },
	back: { fov: 45, position: [-0.7, 0.9, -1.9], target: [-1.1, 0.15, 0.2] },
	side: { fov: 45, position: [-2.3, 0.95, -1.6], target: [-1.1, 0.15, 0.2] },
	ball: { fov: 40, position: [-1.1, 0.9, 2.6], target: [-1.1, 0.4, 0.2] },
	root: { fov: 45, position: [1.9, 1.05, 2.6], target: [1.75, 0.15, 0.1] },
} satisfies Record<string, { fov: number; position: Point; target: Point }>;

export default defineSketch(async (ctx) => {
	const { scene, geometry } = ctx;
	scene.setBackground(LOW ? '#d9b48f' : '#a9c1d6');
	scene.createDirectionalLight({
		direction: LOW ? [0.82, -0.26, -0.5] : [0.45, RISE ? -0.602 * Math.tan(RISE) : -0.8, -0.4],
		color: LOW ? '#ffc48a' : '#fff1da',
		intensity: LAMP ? 0 : LOW ? 7 : 5,
		castShadows: true,
	});
	scene.createAmbientLight({ color: '#b9cfe8', intensity: LOW ? 1.4 : 1.6 });
	const view = VIEWS[switches.get('view') as keyof typeof VIEWS] ?? VIEWS.near;
	if (LAMP)
		scene.createSpotLight({
			// Beside the ball, the light's edge runs across the view.
			position: view === VIEWS.ball ? [-4.5, 1, 1.5] : [-0.5, 1.7, 3.6],
			target: [-1, 0.1, 0.4],
			intensity: 160,
			range: 20,
			angle: 0.8,
			castShadows: true,
		});
	const eye = view.position;
	const camera = scene.createPerspectiveCamera({ near: 0.05, far: 200, ...view });
	scene.setActiveCamera(camera);
	const maps = terrainMaps(ctx.textures, { size: 512, seed: 3, layers: ['grass', 'soil', 'rock'] });
	const terrain = createTerrain(ctx, {
		size: SIZE,
		height: hill,
		resolution: SIZE === 48 ? 193 : 1025,
		layers: [{ tile: 1.6 }, { tile: 1.4 }, { tile: 3 }],
		maps,
		variation: { scale: 9 },
		splat: (x, z, out) => {
			const soil = Math.min(Math.max(noise(x * 0.7 + 40, z * 0.7 + 40, 256, 9) * 5 - 2.4, 0), 1);
			out[0] = 1 - soil;
			out[1] = soil;
			out[2] = 0;
			out[3] = 0;
		},
		camera,
	});
	terrain.update(eye);
	const started = performance.now();
	const ground = groundPicture(ctx, terrain.ground());
	console.log(`the ground picture took ${(performance.now() - started).toFixed(1)} ms`);

	const shared = {
		edge: Number(switches.get('edge') ?? 0.3),
		height: Number(switches.get('height') ?? 0.18),
		heightFrom: 'alpha',
	} as const;
	const material = (own: { map: Texture; surfaceMap: Texture }, height = shared.height) =>
		groundedMaterial(ctx, {
			ground,
			...own,
			...shared,
			// A band this thin never reaches a pixel, so the object shows its own maps alone.
			height: switches.get('blend') === 'off' ? 0.001 : height,
		});
	const place = (shape: ReturnType<typeof sheet>, worn: ReturnType<typeof material>) =>
		scene.createMesh({
			mesh: geometry.fromArrays(shape),
			material: worn,
			castShadows: true,
			receiveShadows: true,
		});

	const grey = (h: number): Point => [70 + 95 * h, 68 + 92 * h, 62 + 86 * h];
	const rock = objectMaps(ctx, stoneHeight, (_, __, h) => grey(h), 5);
	const stones = material(rock);
	if (view === VIEWS.ball) {
		const hollow = objectMaps(ctx, bowlHeight, () => [150, 145, 138], 60);
		place(sheet(128, 64, ball(-1.1, 0.2), [1, 1]), material(hollow));
	} else place(sheet(120, 60, stone(3, 0.75, -1.1, 0.2), [3, 1.5]), stones);
	place(sheet(120, 60, stone(5, 0.95, -3.3, -0.9, 0.38), [4, 2]), stones);
	place(sheet(90, 45, stone(8, 0.4, 0.25, 0.75), [2, 1]), material(rock, 0.1));

	const bricks = objectMaps(
		ctx,
		brickHeight,
		(u, v, h) => {
			const row = Math.floor(v * 8);
			const tone = 0.75 + 0.4 * hash(Math.floor(u * 4 + (row % 2) * 0.5) % 4, row, 10);
			return h > 0.62 ? [168 * tone, 92 * tone, 70 * tone] : [150, 142, 128];
		},
		4,
	);
	const masonry = material(bricks);
	place(sheet(60, 30, wall([-7, -2.4], [0.6, -2.4]), [6, 2.5]), masonry);
	place(sheet(40, 30, wall([0.6, -2.4], [0.6, -7]), [3.6, 2.5]), masonry);

	const bark = objectMaps(
		ctx,
		barkHeight,
		(_, __, h) => [62 + 88 * h, 47 + 70 * h, 34 + 54 * h],
		6,
	);
	place(sheet(160, 80, trunk(1.8, 0.1), [2, 3]), material(bark));

	await terrain.ready;
	return {};
});
