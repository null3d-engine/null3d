// The impostors exhibit: a pine forest over the hills, drawn by @null3d/impostors as one batch of
// cards that turn to the eye. The cards are baked once from the park's own pine on the CPU, so every
// GPU path draws the same cards, and the sun lights them from the normals that the bake stores. The
// park keeps the bake between visits, so a second visit skips it.
import { bakeImpostorAtlas, createImpostors, octahedralAtlas } from '@null3d/impostors';
import { mulberry32, smooth } from '../../../lib/util.ts';
import type { Exhibit, ExhibitEnv } from './exhibit.ts';
import { COUNTS, hillHeight } from './layout.ts';
import { pineArrays } from './pine.ts';

/** The texels on each side of a view, and the views of the atlas. */
const TEXELS = 48;
const VIEWS = 12;
/** The most cards any preset draws: every preset draws a prefix of one spread. */
const MOST = COUNTS.ultra.forest;

/** The bake's pictures and sizes, as the cache keeps them. */
interface Bake {
	width: number;
	height: number;
	color: Uint8Array;
	surface: Uint8Array;
	size: [number, number];
	room: number;
	depth: number;
}

function bakePine(): Bake {
	const arrays = pineArrays(0);
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < arrays.positions.length; i += 3)
		for (let a = 0; a < 3; a++) {
			const v = arrays.positions[i + a] as number;
			if (v < min[a]) min[a] = v;
			if (v > max[a]) max[a] = v;
		}
	const bake = bakeImpostorAtlas({
		atlas: octahedralAtlas(VIEWS),
		texels: TEXELS,
		parts: [{ positions: arrays.positions, colors: arrays.colors, indices: arrays.indices, doubleSided: true }],
		min,
		max,
	});
	return {
		width: bake.color.width,
		height: bake.color.height,
		color: bake.color.data,
		surface: bake.surface.data,
		size: [bake.size[0], bake.size[1]],
		room: bake.room,
		depth: bake.depth,
	};
}

/** Packs a bake into one array of bytes for the cache: a header of numbers, then both pictures. */
function pack(b: Bake): Uint8Array {
	const head = new Float32Array([b.width, b.height, b.size[0], b.size[1], b.room, b.depth]);
	const out = new Uint8Array(head.byteLength + b.color.length + b.surface.length);
	out.set(new Uint8Array(head.buffer), 0);
	out.set(b.color, head.byteLength);
	out.set(b.surface, head.byteLength + b.color.length);
	return out;
}

function unpack(bytes: Uint8Array): Bake {
	const head = new Float32Array(bytes.slice(0, 24).buffer);
	const [width, height, w, h, room, depth] = head as unknown as number[];
	const n = (width as number) * (height as number) * 4;
	return {
		width: width as number,
		height: height as number,
		color: bytes.slice(24, 24 + n),
		surface: bytes.slice(24 + n, 24 + 2 * n),
		size: [w as number, h as number],
		room: room as number,
		depth: depth as number,
	};
}

/** Where the trees stand: on the hills' slopes, thinning toward the bare tops, in a seeded spread. */
function plant(): { positions: Float32Array; turns: Float32Array; heights: Float32Array } {
	const random = mulberry32(1709);
	const positions = new Float32Array(MOST * 3);
	const turns = new Float32Array(MOST);
	const heights = new Float32Array(MOST);
	let k = 0;
	while (k < MOST) {
		const x = -1000 + random() * 2300;
		const z = 790 + random() * 720;
		const y = hillHeight(x, z);
		// Woods grow on the hills' lower and middle slopes and thin out over the tops. A loose
		// scatter stands on the flat field at their foot, thinning toward its near edge, so the field
		// between the park and the hills does not read as one bare green stripe with a ruled edge.
		const field = 0.5 * smooth(770, 880, z);
		const slope = 1.15 - Math.max(y, 0) / 140;
		if (y < -2.5 || random() > field + (slope - field) * smooth(4, 40, y)) continue;
		positions.set([x, y - 0.5, z], k * 3);
		turns[k] = random() * Math.PI * 2;
		heights[k] = 13 + random() * 11;
		k++;
	}
	return { positions, turns, heights };
}

export async function build({ sc, counts }: ExhibitEnv): Promise<Exhibit> {
	const { scene, materials, geometry, textures, engine } = sc.ctx;
	const bake = unpack(await sc.cached('park-pine-cards-1', () => pack(bakePine())));
	const picture = (data: Uint8Array, colorSpace: 'srgb' | 'linear') =>
		textures.fromData({ width: bake.width, height: bake.height, data, colorSpace, wrap: 'clamp', mipmaps: false });
	const { positions, turns, heights } = plant();
	const cards = createImpostors({ scene, materials, geometry, engine },
		{
			color: picture(bake.color, 'srgb'),
			surface: picture(bake.surface, 'linear'),
			atlas: octahedralAtlas(VIEWS),
			room: bake.room,
			positions,
			turn: turns,
			alphaMode: 'mask',
			roughness: 0.9,
		},
	);
	const rows = cards.batch;
	const scales = rows.scales;
	for (let k = 0; k < MOST; k++) {
		const h = heights[k] as number;
		scales[k * 3] = h * bake.size[0];
		scales[k * 3 + 1] = h * bake.size[1];
		scales[k * 3 + 2] = 1;
	}
	cards.markDirty(0, MOST);
	// An instance batch hides by drawing none of its rows, which rebuilds nothing.
	let shown = false;
	let active = counts.forest;
	rows.setActiveCount(0);
	return {
		setShown(on) {
			shown = on;
			rows.setActiveCount(on ? active : 0);
		},
		setCounts(next) {
			active = next.forest;
			if (shown) rows.setActiveCount(active);
		},
	};
}
