import { describe, expect, test } from 'bun:test';
import {
	boxLevel,
	cutoutCover,
	needlePicture,
	texelCover,
} from '../../../../tests/lib/cutout-cover.ts';
import {
	CARD_GROUP_CELLS,
	CARD_GROUP_COVER_TOLERANCE,
	CARD_GROUP_DISTANT_TOLERANCE,
	CARD_GROUP_MAX_CELL,
	CARD_GROUP_MIN_CELL,
	CARD_GROUP_RECTANGLES,
	CARD_GROUP_SOURCE_TEXELS,
	CARD_GROUP_TEXELS,
	type CardImage,
	type CardLevel,
	type CardGroups,
	CardGroupRefusal,
	type CardList,
	type CardMap,
	cardCoverMips,
	cardGroupLayout,
	cardGroupLevels,
	cardGroupSides,
	cardPatches,
	levelCells,
	randomStream,
} from '../../levels/card-groups.js';

/** The cards of the test crown, each a square of {@link CARD} on a side, in a shell {@link DEPTH} deep. */
const CARDS = 400;
const CARD = 0.2;
const DEPTH = 0.1;

/** The leaf picture's color, in the texture's sRGB bytes. */
const LEAF = [40, 160, 40];

/**
 * A crown of square cards round a ball of radius 1, each facing out and turned its own way, with
 * its texture rectangle among `rects` in turn.
 */
function crown(
	rects: readonly (readonly [number, number, number, number])[] = [[0, 0, 0.5, 1]],
	options: { colors?: boolean; tangents?: number } = {},
): CardList {
	const random = randomStream(7);
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const colors: number[] = [];
	const tangents: number[] = [];
	const cards: { vertices: number[]; triangles: number[] }[] = [];
	for (let k = 0; k < CARDS; k++) {
		let [x, y, z] = [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1];
		const length = Math.hypot(x, y, z) || 1;
		[x, y, z] = [x / length, y / length, z / length];
		const r = 1 + random() * DEPTH;
		const up = Math.abs(y) < 0.9 ? [0, 1, 0] : [1, 0, 0];
		let [ux, uy, uz] = [
			(up[1] as number) * z - (up[2] as number) * y,
			(up[2] as number) * x - (up[0] as number) * z,
			(up[0] as number) * y - (up[1] as number) * x,
		];
		const ul = Math.hypot(ux, uy, uz);
		[ux, uy, uz] = [ux / ul, uy / ul, uz / ul];
		const [vx, vy, vz] = [y * uz - z * uy, z * ux - x * uz, x * uy - y * ux];
		const [u0, v0, u1, v1] = rects[k % rects.length] as [number, number, number, number];
		const first = positions.length / 3;
		for (const [s, t] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		] as const) {
			const half = CARD / 2;
			positions.push(
				x * r + (ux * s + vx * t) * half,
				y * r + (uy * s + vy * t) * half,
				z * r + (uz * s + vz * t) * half,
			);
			normals.push(x, y, z);
			uvs.push(s < 0 ? u0 : u1, t < 0 ? v1 : v0);
			colors.push(0.5 + random() * 0.5, 0.8, 0.6, 1);
			tangents.push(ux, uy, uz, options.tangents ?? 1);
		}
		cards.push({
			vertices: [first, first + 1, first + 2, first + 3],
			triangles: [first, first + 1, first + 2, first, first + 2, first + 3],
		});
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		uvs: new Float32Array(uvs),
		color: options.colors ? { values: new Float32Array(colors), size: 4 } : null,
		tangents: options.tangents ? new Float32Array(tangents) : null,
		cards,
	};
}

/**
 * A texture of `across` by `down` leaf pictures, each a disc of the leaf color in a clear square
 * of 32 texels, with `fill` of every texel's RGB under the disc's edge.
 */
function leafTexture(across = 2, down = 1): CardMap {
	const [width, height] = [32 * across, 32 * down];
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const inside = Math.hypot((x % 32) - 16, (y % 32) - 16) < 12;
			data.set([...LEAF, inside ? 255 : 0], (y * width + x) * 4);
		}
	return { width, height, data, kind: 'color' };
}

/** A normal map that tips every leaf's normal along the texture's x. */
function tippedNormals(width: number, height: number): CardMap {
	const data = new Uint8Array(width * height * 4);
	// The vector (0.6, 0, 0.8), as bytes.
	for (let i = 0; i < width * height; i++) data.set([204, 128, 230, 255], i * 4);
	return { width, height, data, kind: 'normal' };
}

/** Levels of one group card for every `every` cards, with the largest cells. */
const levelsOf = (...everies: number[]): CardLevel[] =>
	everies.map((every) => ({ every, error: 0 }));

/** Something drawn as triangles with texture coordinates. */
interface Drawn {
	positions: Float32Array;
	uvs: Float32Array;
	triangles: ArrayLike<number>;
}

/**
 * The pixels that triangles cover in an orthographic picture `side` across that looks along the
 * cross product of `across` and `up`, and spans `reach` each way from the middle. A pixel counts
 * when a triangle covers its centre and, with a picture, the texel there is at least half covered.
 */
function rasterize(
	{ positions, uvs, triangles }: Drawn,
	image: CardImage | CardMap | null,
	across: readonly number[],
	up: readonly number[],
	reach: number,
	side: number,
): Uint8Array {
	const taken = new Uint8Array(side * side);
	const onto = (v: number, d: readonly number[]) =>
		((positions[v * 3] as number) * (d[0] as number) +
			(positions[v * 3 + 1] as number) * (d[1] as number) +
			(positions[v * 3 + 2] as number) * (d[2] as number) +
			reach) *
		(side / (2 * reach));
	for (let t = 0; t < triangles.length; t += 3) {
		const vs = [0, 1, 2].map((i) => triangles[t + i] as number);
		const xs = vs.map((v) => onto(v, across));
		const ys = vs.map((v) => side - onto(v, up));
		const [x0, x1, x2] = xs as [number, number, number];
		const [y0, y1, y2] = ys as [number, number, number];
		const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
		if (area === 0) continue;
		for (
			let py = Math.max(0, Math.floor(Math.min(...ys)));
			py < Math.min(side, Math.max(...ys));
			py++
		)
			for (
				let px = Math.max(0, Math.floor(Math.min(...xs)));
				px < Math.min(side, Math.max(...xs));
				px++
			) {
				const [x, y] = [px + 0.5, py + 0.5];
				const w0 = ((x1 - x) * (y2 - y) - (x2 - x) * (y1 - y)) / area;
				const w1 = ((x2 - x) * (y0 - y) - (x0 - x) * (y2 - y)) / area;
				const w2 = 1 - w0 - w1;
				if (w0 < 0 || w1 < 0 || w2 < 0) continue;
				if (image) {
					const [a0, a1, a2] = vs as [number, number, number];
					const u =
						w0 * (uvs[a0 * 2] as number) +
						w1 * (uvs[a1 * 2] as number) +
						w2 * (uvs[a2 * 2] as number);
					const v =
						w0 * (uvs[a0 * 2 + 1] as number) +
						w1 * (uvs[a1 * 2 + 1] as number) +
						w2 * (uvs[a2 * 2 + 1] as number);
					const tx = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width)));
					const ty = Math.min(image.height - 1, Math.max(0, Math.floor(v * image.height)));
					if ((image.data[(ty * image.width + tx) * 4 + 3] as number) < 128) continue;
				}
				taken[py * side + px] = 1;
			}
	}
	return taken;
}

/** The directions across and up of a picture that looks level from the `k`th of eight sides, risen by `rise`. */
function viewOf(k: number, rise = 0) {
	const a = (k * Math.PI) / 4;
	const toward = [Math.cos(rise) * Math.cos(a), Math.sin(rise), Math.cos(rise) * Math.sin(a)];
	const across = [-Math.sin(a), 0, Math.cos(a)];
	const up = [
		-(across[2] as number) * (toward[1] as number),
		(across[2] as number) * (toward[0] as number) - (across[0] as number) * (toward[2] as number),
		(across[0] as number) * (toward[1] as number),
	];
	return { across, up };
}

/**
 * The mean area that triangles cover, seen from eight directions round them at an elevation, as
 * pixels of a picture `side` across that spans `reach` each way from the middle: a measure of its
 * own, apart from the one in the step.
 */
function coverFrom(
	drawn: Drawn,
	image: CardImage | CardMap,
	rise: number,
	reach: number,
	side = 256,
): number {
	let total = 0;
	for (let k = 0; k < 8; k++) {
		const { across, up } = viewOf(k, rise);
		for (const pixel of rasterize(drawn, image, across, up, reach, side)) total += pixel;
	}
	return total / 8;
}

/** A card list's full cards as triangles. */
const fullOf = (list: CardList): Drawn => ({
	...list,
	triangles: list.cards.flatMap((card) => card.triangles),
});

/** A group level as triangles. */
const levelOf = (level: {
	positions: Float32Array;
	uvs: Float32Array;
	indices: Uint32Array;
}): Drawn => ({
	...level,
	triangles: level.indices,
});

/**
 * A list of cards, square cards of {@link CARD} on a side unless `width` and `height` give their
 * sides, each facing as `facing` gives it, from a middle and a facing for each card, with standard
 * texture coordinates over `rect`: u across the card and v down it, and tangents whose handedness
 * follows the rule sign((N x T) . dP/dv) times `rule`.
 */
function cardsAt(
	middles: readonly (readonly number[])[],
	facings: readonly (readonly number[])[],
	options: { rect?: readonly number[]; rule?: number; width?: number; height?: number } = {},
): CardList {
	const [u0, v0, u1, v1] = (options.rect ?? [0, 0, 0.5, 1]) as [number, number, number, number];
	const [across, along] = [(options.width ?? CARD) / 2, (options.height ?? CARD) / 2];
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const tangents: number[] = [];
	const cards: { vertices: number[]; triangles: number[] }[] = [];
	middles.forEach((middle, k) => {
		const [fx, fy, fz] = facings[k % facings.length] as [number, number, number];
		const length = Math.hypot(fz, fx);
		// Two sides square to the facing: u level where it can be, and v down the card.
		const u = length > 1e-6 ? [fz / length, 0, -fx / length] : [1, 0, 0];
		const down = [
			fy * (u[2] as number) - fz * (u[1] as number),
			fz * (u[0] as number) - fx * (u[2] as number),
			fx * (u[1] as number) - fy * (u[0] as number),
		];
		// The texture's v runs along the normal's cross product with the tangent, so the rule gives
		// each card the handedness of the file's sign.
		const w = options.rule ?? 1;
		const first = positions.length / 3;
		for (const [s, t] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		] as const) {
			for (let c = 0; c < 3; c++)
				positions.push(
					(middle[c] as number) + (u[c] as number) * s * across + (down[c] as number) * t * along,
				);
			normals.push(fx, fy, fz);
			uvs.push(s < 0 ? u0 : u1, t < 0 ? v0 : v1);
			tangents.push(u[0] as number, u[1] as number, u[2] as number, w);
		}
		cards.push({
			vertices: [first, first + 1, first + 2, first + 3],
			triangles: [first, first + 1, first + 2, first, first + 2, first + 3],
		});
	});
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		uvs: new Float32Array(uvs),
		color: null,
		tangents: new Float32Array(tangents),
		cards,
	};
}

/**
 * Two flat layers of cards a card's size apart, discs of radius 1.2 at heights 0 and
 * {@link CARD}, each card facing up, tilted by as much as 0.3 radians toward any side.
 */
function twoLayers(): CardList {
	const random = randomStream(9);
	const middles: number[][] = [];
	const facings: number[][] = [];
	for (const height of [0, CARD])
		for (let k = 0; k < 300; k++) {
			let [x, z] = [random() * 2 - 1, random() * 2 - 1];
			while (x * x + z * z > 1) [x, z] = [random() * 2 - 1, random() * 2 - 1];
			middles.push([x * 1.2, height + (random() - 0.5) * 0.02, z * 1.2]);
			const [tilt, turn] = [random() * 0.3, random() * Math.PI * 2];
			facings.push([
				Math.sin(tilt) * Math.cos(turn),
				Math.cos(tilt),
				Math.sin(tilt) * Math.sin(turn),
			]);
		}
	return cardsAt(middles, facings);
}

/**
 * The share of the pixels of the middle half of the gap between {@link twoLayers}, across the
 * crown's middle, that triangles cover, seen level from eight sides.
 */
function gapFilled(drawn: Drawn, image: CardImage | CardMap): number {
	const [side, reach] = [512, 1.5];
	// The pictures look at the gap's middle.
	const middle = CARD / 2;
	const lifted = {
		...drawn,
		positions: drawn.positions.map((p, i) => (i % 3 === 1 ? p - middle : p)),
	};
	const row = (height: number) => Math.round((side / 2) * (1 - height / reach));
	const [top, bottom] = [row(CARD / 4), row(-CARD / 4)];
	const [left, right] = [row(1), row(-1)].sort((a, b) => a - b) as [number, number];
	let [covered, all] = [0, 0];
	for (let k = 0; k < 8; k++) {
		const { across, up } = viewOf(k);
		const taken = rasterize(lifted, image, across, up, reach, side);
		for (let y = top; y < bottom; y++)
			for (let x = left; x < right; x++) {
				covered += taken[y * side + x] as number;
				all += 1;
			}
	}
	return covered / all;
}

/**
 * A flat crown of square cards in a disc of radius 2 and a tenth as thick, each facing up, tilted
 * from up by as much as 0.8 radians toward any side.
 */
function flatCrown(): CardList {
	const random = randomStream(5);
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const cards: { vertices: number[]; triangles: number[] }[] = [];
	for (let k = 0; k < 600; k++) {
		let [x, z] = [random() * 2 - 1, random() * 2 - 1];
		while (x * x + z * z > 1) [x, z] = [random() * 2 - 1, random() * 2 - 1];
		const middle = [x * 2, (random() - 0.5) * 0.2, z * 2];
		const tilt = random() * 0.8;
		const turn = random() * Math.PI * 2;
		const facing = [
			Math.sin(tilt) * Math.cos(turn),
			Math.cos(tilt),
			Math.sin(tilt) * Math.sin(turn),
		];
		const [fx, fy, fz] = facing as [number, number, number];
		// Two directions square to the facing, as a card's sides.
		const length = Math.hypot(fz, fx);
		const u = [fy * (fx / length), -length, fy * (fz / length)];
		const v = [fz / length, 0, -fx / length];
		const first = positions.length / 3;
		for (const [s, t] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		] as const) {
			for (let c = 0; c < 3; c++)
				positions.push(
					(middle[c] as number) + ((u[c] as number) * s + (v[c] as number) * t) * 0.15,
				);
			normals.push(fx, fy, fz);
			uvs.push(s < 0 ? 0 : 0.5, t < 0 ? 1 : 0);
		}
		cards.push({
			vertices: [first, first + 1, first + 2, first + 3],
			triangles: [first, first + 1, first + 2, first, first + 2, first + 3],
		});
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		uvs: new Float32Array(uvs),
		color: null,
		tangents: null,
		cards,
	};
}

/** A texture of one picture, covered where `inside` holds at a texel's middle, as shares across and down. */
function pictureOf(
	width: number,
	height: number,
	inside: (x: number, y: number) => boolean,
): CardMap {
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++)
			data.set(
				[...LEAF, inside((x + 0.5) / width, (y + 0.5) / height) ? 255 : 0],
				(y * width + x) * 4,
			);
	return { width, height, data, kind: 'color' };
}

/** A picket: the picture's whole width, with a pointed top and a knot hole. */
const PICKET = pictureOf(
	64,
	256,
	(x, y) => (y > 0.15 || Math.abs(x - 0.5) < y * 3) && Math.hypot(x - 0.5, (y - 0.6) * 4) > 0.12,
);

/** A blade of grass: wide at one end of the picture and pointed at the other. */
const BLADE = pictureOf(16, 128, (x, y) => Math.abs(x - 0.5) < 0.45 * y);

/** A fence of upright pickets in a row, each a card of its own a little apart from the next. */
const fence = (): CardList =>
	cardsAt(
		Array.from({ length: 40 }, (_, k) => [(k - 19.5) * 0.15, 0, 0]),
		[[0, 0, 1]],
		{ rect: [0, 0, 1, 1], width: 0.12, height: 1 },
	);

/** A square of grass two units across: upright blades, each turned its own way and leaning a little. */
function grass(): CardList {
	const random = randomStream(4);
	const middles: number[][] = [];
	const facings: number[][] = [];
	for (let k = 0; k < 1500; k++) {
		const [turn, lean] = [random() * Math.PI * 2, (random() - 0.5) * 0.3];
		middles.push([random() * 2 - 1, 0.15, random() * 2 - 1]);
		facings.push([
			Math.cos(lean) * Math.cos(turn),
			Math.sin(lean),
			Math.cos(lean) * Math.sin(turn),
		]);
	}
	return cardsAt(middles, facings, { rect: [0, 0, 1, 1], width: 0.03, height: 0.3 });
}

/** The step's levels of the lists, or the reason that it refuses them. */
function groupsOrReason(
	lists: CardList[],
	maps: CardMap[],
	levels: CardLevel[],
): CardGroups | string {
	try {
		return cardGroupLevels(lists, maps, levels);
	} catch (error) {
		if (error instanceof CardGroupRefusal) return error.reason;
		throw error;
	}
}

/**
 * Checks that each of the step's levels of a list keeps the full cards' cover within the tolerance,
 * by the test's own measure, level and from thirty degrees above, or that the step refuses the list
 * for its cover. Gives the reason of a refusal, or null.
 */
function coverOrRefusal(
	list: CardList,
	texture: CardMap,
	levels: CardLevel[],
	reach: number,
	side?: number,
): string | null {
	const groups = groupsOrReason([list], [texture], levels);
	if (typeof groups === 'string') {
		expect(groups).toContain("of the full cards' area");
		return groups;
	}
	const image = groups.maps[0];
	if (!image) throw new Error('no texture');
	for (const rise of [0, Math.PI / 6]) {
		const full = coverFrom(fullOf(list), texture, rise, reach, side);
		// The test's pictures are finer than the step's, so their measure may differ by a fiftieth.
		for (const level of groups.levels[0] ?? [])
			expect(Math.abs(coverFrom(levelOf(level), image, rise, reach, side) / full - 1)).toBeLessThan(
				CARD_GROUP_COVER_TOLERANCE + 0.02,
			);
	}
	return null;
}

/** The share of the leaf disc in its square: the share that the cells cover. */
const DISC_SHARE = (() => {
	let inside = 0;
	for (let y = 0; y < 32; y++)
		for (let x = 0; x < 32; x++) if (Math.hypot(x - 16, y - 16) < 12) inside += 1;
	return inside / 1024;
})();

describe('group-card levels of leaf cards', () => {
	test('splits the cards into even patches, one for about every `every` cards', () => {
		const { cards } = crown();
		const list = crown();
		const middles = new Float32Array(cards.length * 3);
		cards.forEach(({ vertices }, k) => {
			for (const v of vertices)
				for (let c = 0; c < 3; c++)
					middles[k * 3 + c] =
						(middles[k * 3 + c] as number) + (list.positions[v * 3 + c] as number) / 4;
		});
		for (const every of [1.5, 4, 8]) {
			const owner = cardPatches(middles, CARDS / every);
			const sizes = new Map<number, number>();
			for (const patch of owner) sizes.set(patch, (sizes.get(patch) ?? 0) + 1);
			expect(sizes.size).toBe(Math.round(CARDS / every));
			// No patch is more than three times the mean, and the mean is `every`.
			for (const size of sizes.values()) expect(size).toBeLessThanOrEqual(Math.ceil(every * 3));
			expect(CARDS / sizes.size).toBeCloseTo(every, 1);
		}
	});

	test("keeps a flat card for each patch, with its corners on its patch's cards", () => {
		const list = crown();
		const { levels } = cardGroupLevels([list], [leafTexture()], levelsOf(2, 4, 8));
		let reach = 0;
		for (let v = 0; v < list.positions.length / 3; v++)
			reach = Math.max(
				reach,
				Math.hypot(
					list.positions[v * 3] as number,
					list.positions[v * 3 + 1] as number,
					list.positions[v * 3 + 2] as number,
				),
			);
		expect(levels[0]?.map((level) => level.cards)).toEqual([200, 100, 50]);
		for (const level of levels[0] ?? []) {
			expect(level.indices.length).toBe(level.cards * 6);
			const p = (v: number, k: number) => level.positions[v * 3 + k] as number;
			for (let card = 0; card < level.cards; card++) {
				// The fourth corner lies in the plane of the other three.
				const [a, b, c, d] = [0, 1, 2, 3].map((v) => card * 4 + v) as [
					number,
					number,
					number,
					number,
				];
				const e1 = [0, 1, 2].map((k) => p(b, k) - p(a, k));
				const e2 = [0, 1, 2].map((k) => p(c, k) - p(a, k));
				const n = [
					(e1[1] as number) * (e2[2] as number) - (e1[2] as number) * (e2[1] as number),
					(e1[2] as number) * (e2[0] as number) - (e1[0] as number) * (e2[2] as number),
					(e1[0] as number) * (e2[1] as number) - (e1[1] as number) * (e2[0] as number),
				];
				const off = [0, 1, 2].reduce((sum, k) => sum + (p(d, k) - p(a, k)) * (n[k] as number), 0);
				expect(Math.abs(off) / Math.hypot(...n)).toBeLessThan(1e-4);
			}
			for (let v = 0; v < level.positions.length / 3; v++) {
				const distance = Math.hypot(
					level.positions[v * 3] as number,
					level.positions[v * 3 + 1] as number,
					level.positions[v * 3 + 2] as number,
				);
				// A corner stands within a card of one of its patch's cards' middles, and a card's lean
				// spans no more than its patch's cards along their facing, so a corner reaches at most
				// the crown's depth past the farthest card's edge.
				expect(distance).toBeLessThanOrEqual(reach + DEPTH);
			}
		}
	});

	test('gives each card the mean normal and color of its patch, and every other stream its nearest vertex', () => {
		// A sheet of four by four cards, each tilted its own way, makes one patch for one group card.
		const random = randomStream(3);
		const sheet = cardsAt(
			Array.from({ length: 16 }, (_, k) => [
				((k % 4) - 1.5) * CARD,
				(Math.floor(k / 4) - 1.5) * CARD,
				0,
			]),
			Array.from({ length: 16 }, () => {
				const [turn, tilt] = [(random() - 0.5) * 0.3, (random() - 0.5) * 0.3];
				return [Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), Math.cos(turn) * Math.cos(tilt)];
			}),
			{ rule: -1 },
		);
		const list: CardList = {
			...sheet,
			color: { values: Float32Array.from({ length: 16 * 4 * 4 }, () => random()), size: 4 },
		};
		const level = cardGroupLevels([list], [leafTexture()], levelsOf(16)).levels[0]?.[0];
		if (!level) throw new Error('no level');
		expect(level.cards).toBe(1);
		const count = list.positions.length / 3;
		const mean = (values: Float32Array, size: number, c: number) => {
			let sum = 0;
			for (let v = 0; v < count; v++) sum += values[v * size + c] as number;
			return sum / count;
		};
		const normal = [0, 1, 2].map((c) => mean(list.normals as Float32Array, 3, c));
		const length = Math.hypot(...normal);
		for (let v = 0; v < 4; v++) {
			for (let c = 0; c < 3; c++)
				expect(level.normals?.[v * 3 + c]).toBeCloseTo((normal[c] as number) / length, 4);
			for (let c = 0; c < 4; c++)
				expect(level.colors?.[v * 4 + c]).toBeCloseTo(
					mean((list.color as { values: Float32Array }).values, 4, c),
					4,
				);
			// The tangent lies square to the normal and keeps the cards' handedness.
			const tangent = [0, 1, 2].map((c) => level.tangents?.[v * 4 + c] as number);
			expect(Math.hypot(...tangent)).toBeCloseTo(1, 4);
			expect(
				tangent.reduce((sum, t, c) => sum + t * (level.normals?.[v * 3 + c] as number), 0),
			).toBeCloseTo(0, 4);
			expect(level.tangents?.[v * 4 + 3]).toBe(-1);
			// The source is the card vertex nearest the corner.
			const source = level.sources[v] as number;
			const gap = (other: number) =>
				Math.hypot(
					...[0, 1, 2].map(
						(c) =>
							(list.positions[other * 3 + c] as number) - (level.positions[v * 3 + c] as number),
					),
				);
			for (let other = 0; other < count; other++)
				expect(gap(source)).toBeLessThanOrEqual(gap(other));
		}
	});

	test("paints each cell until it covers the share that the leaf picture covers, scaled to the full crown's cover", () => {
		const color = leafTexture();
		const { maps, layout, cover } = cardGroupLevels([crown()], [color], levelsOf(2, 4, 8));
		const image = maps[0];
		if (!image) throw new Error('no texture');
		layout.levels.forEach(({ x, y, side }, k) => {
			const factor = cover[k]?.factor ?? 1;
			const cells = levelCells(1, k === 0, true);
			for (let cell = 0; cell < CARD_GROUP_CELLS; cell++) {
				const [cx, cy] = [x + (cell % 4) * side, y + Math.floor(cell / 4) * side];
				let covered = 0;
				for (let py = cy; py < cy + side; py++)
					for (let px = cx; px < cx + side; px++)
						if ((image.data[(py * image.width + px) * 4 + 3] as number) >= 128) covered += 1;
				const share = covered / (side * side);
				// An own cell holds the picture once; a group cell its share times the level's scale.
				const wanted = cells.own.includes(cell) ? DISC_SHARE : DISC_SHARE * factor;
				expect(share).toBeGreaterThan(wanted * 0.8);
				expect(share).toBeLessThan(wanted * 1.3);
			}
		});
		// Every texel, covered or not, takes the leaf's color, so the mip levels keep no dark fringe.
		for (let i = 0; i < image.width * image.height; i++)
			for (let c = 0; c < 3; c++)
				expect(
					Math.abs((image.data[i * 4 + c] as number) - (LEAF[c] as number)),
				).toBeLessThanOrEqual(1);
	});

	test('turns a normal map with each copy, and copies other maps as they are', () => {
		const color = leafTexture();
		const data: CardMap = { ...tippedNormals(color.width, color.height), kind: 'data' };
		const { maps } = cardGroupLevels(
			[crown()],
			[color, tippedNormals(color.width, color.height), data],
			levelsOf(4),
		);
		const [image, normal, other] = maps;
		if (!image || !normal || !other) throw new Error('no texture');
		const angles: number[] = [];
		const tips: number[] = [];
		for (let i = 0; i < image.width * image.height; i++) {
			if ((image.data[i * 4 + 3] as number) < 255) continue;
			const x = (normal.data[i * 4] as number) / 127.5 - 1;
			const y = (normal.data[i * 4 + 1] as number) / 127.5 - 1;
			tips.push(Math.hypot(x, y));
			angles.push(Math.atan2(y, x));
			expect([...other.data.subarray(i * 4, i * 4 + 4)]).toEqual([204, 128, 230, 255]);
		}
		// The tipped normal keeps its tip, turned in the texture's plane. Where copies overlap at their
		// edges, the blend of two turns is a little shorter.
		tips.sort((a, b) => a - b);
		expect(tips[Math.floor(tips.length / 2)]).toBeCloseTo(0.6, 1);
		for (const tip of tips) expect(tip).toBeGreaterThan(0.3);
		const mean = angles.reduce((sum, a) => sum + a, 0) / angles.length;
		const spread = Math.sqrt(angles.reduce((sum, a) => sum + (a - mean) ** 2, 0) / angles.length);
		// The copies turn by about thirty degrees either way.
		expect(Math.abs(mean)).toBeLessThan(0.2);
		expect(spread).toBeGreaterThan(0.25);
		expect(spread).toBeLessThan(0.75);
	});

	test('gives each texture rectangle cells of its own, and a patch a cell of its most common one', () => {
		const list = crown([
			[0, 0, 0.5, 1],
			[0.5, 0, 1, 1],
		]);
		const { levels, layout } = cardGroupLevels([list], [leafTexture()], levelsOf(2));
		const level = levels[0]?.[0];
		const grid = layout.levels[0];
		if (!level || !grid) throw new Error('no level');
		const cells = new Set<number>();
		for (let card = 0; card < level.cards; card++) {
			const u = (level.uvs[card * 8] as number) * layout.width;
			const v = (level.uvs[card * 8 + 1] as number) * layout.height;
			cells.add(Math.round((v - grid.y) / grid.side) * 4 + Math.round((u - grid.x) / grid.side));
		}
		// Both halves of the cells draw: the first rectangle's eight and the second's eight.
		expect([...cells].some((cell) => cell < 8)).toBe(true);
		expect([...cells].some((cell) => cell >= 8)).toBe(true);
		// With patches of one card, each rectangle keeps a cell of its own, the first of its share.
		expect(levelCells(2, true, true)).toEqual({
			own: [0, 8],
			groups: [
				[1, 7],
				[9, 7],
			],
			mixed: false,
		});
		expect(levelCells(2, false, true).groups).toEqual([
			[0, 8],
			[8, 8],
		]);
		expect(levelCells(1, true, false)).toEqual({ own: [0], groups: [[1, 0]], mixed: false });
		// More classes than cells of their own mix them in every group cell.
		expect(levelCells(5, false, true).groups[3]).toEqual([0, CARD_GROUP_CELLS]);
		expect(levelCells(5, true, true)).toMatchObject({ own: [0, 1, 2, 3, 4], mixed: true });
		expect(levelCells(5, true, true).groups[0]).toEqual([5, CARD_GROUP_CELLS - 5]);
		expect(levelCells(9, true, true).own.every((cell) => cell < 0)).toBe(true);
	});

	test('draws a patch of one card as that card, with its own picture and normals', () => {
		const list = crown(undefined, { colors: true });
		const { levels, layout, maps } = cardGroupLevels([list], [leafTexture()], levelsOf(1));
		const level = levels[0]?.[0];
		const grid = layout.levels[0];
		const image = maps[0];
		if (!level || !grid || !image) throw new Error('no level');
		expect(level.cards).toBe(CARDS);
		const own = levelCells(1, true, false).own[0] as number;
		const [ox, oy] = [grid.x + (own % 4) * grid.side, grid.y + Math.floor(own / 4) * grid.side];
		for (let card = 0; card < level.cards; card++) {
			// The card draws the own cell, corner to corner.
			const us = [0, 1, 2, 3].map((v) => (level.uvs[(card * 4 + v) * 2] as number) * layout.width);
			const vs = [0, 1, 2, 3].map(
				(v) => (level.uvs[(card * 4 + v) * 2 + 1] as number) * layout.height,
			);
			expect(Math.min(...us)).toBeCloseTo(ox, 3);
			expect(Math.max(...us)).toBeCloseTo(ox + grid.side, 3);
			expect(Math.min(...vs)).toBeCloseTo(oy, 3);
			expect(Math.max(...vs)).toBeCloseTo(oy + grid.side, 3);
			for (let v = 0; v < 4; v++) {
				// Each corner lies on the corner of the full card that it takes its streams from.
				const source = level.sources[card * 4 + v] as number;
				for (let c = 0; c < 3; c++) {
					expect(level.positions[(card * 4 + v) * 3 + c]).toBeCloseTo(
						list.positions[source * 3 + c] as number,
						4,
					);
					expect(level.normals?.[(card * 4 + v) * 3 + c]).toBe(
						list.normals?.[source * 3 + c] as number,
					);
				}
				expect(level.colors?.[(card * 4 + v) * 4]).toBe(list.color?.values[source * 4] as number);
			}
		}
		// The own cell holds the leaf picture once, at its share.
		let covered = 0;
		for (let py = oy; py < oy + grid.side; py++)
			for (let px = ox; px < ox + grid.side; px++)
				if ((image.data[(py * image.width + px) * 4 + 3] as number) >= 128) covered += 1;
		expect(covered / (grid.side * grid.side)).toBeCloseTo(DISC_SHARE, 1);
	});

	test('gives each level cells of about two texels for each pixel where it starts to draw', () => {
		// A card of 1.5 at one group card for every 1.5 cards spans 61 pixels where its error of 0.03
		// spans one, and at every 5 and 0.07, 48: cells of 128 texels each.
		const island: CardLevel[] = [
			{ every: 1.5, error: 0.03 },
			{ every: 5, error: 0.07 },
		];
		expect(cardGroupSides(512, 1.5, island)).toEqual([128, 128]);
		// The sides keep to half the largest rectangle, the least cell, and the level above's.
		expect(
			cardGroupSides(512, 1, [
				{ every: 2, error: 0 },
				{ every: 4, error: 0.001 },
				{ every: 8, error: 0.05 },
				{ every: 16, error: 1 },
			]),
		).toEqual([256, 256, 128, CARD_GROUP_MIN_CELL]);
		expect(
			cardGroupSides(64, 1, [
				{ every: 2, error: 0.001 },
				{ every: 4, error: 0.0001 },
			]),
		).toEqual([32, 32]);
		expect(
			cardGroupSides(1024, 1, [
				{ every: 2, error: 0.1 },
				{ every: 4, error: 0.01 },
			]),
		).toEqual([32, 32]);
		// Levels that would take more texels than the cap give up texels from the coarsest level of
		// the largest cells first.
		expect(cardGroupSides(4096, 1, levelsOf(2, 4))).toEqual([
			CARD_GROUP_MAX_CELL,
			CARD_GROUP_MAX_CELL,
		]);
		expect(cardGroupSides(4096, 1, levelsOf(2, 4, 8))).toEqual([512, 256, 256]);
		for (const count of [3, 6, 12]) {
			const sides = cardGroupSides(
				4096,
				1,
				levelsOf(...Array.from({ length: count }, (_, k) => 2 ** (k + 1))),
			);
			const { width, height } = cardGroupLayout(sides);
			expect(width * height).toBeLessThanOrEqual(CARD_GROUP_TEXELS);
			for (let k = 1; k < sides.length; k++)
				expect(sides[k]).toBeLessThanOrEqual(sides[k - 1] as number);
		}
	});

	test("lays each level's cells out in one texture of powers of two, with no overlap", () => {
		const layout = cardGroupLayout([256, 128, 64, 32, CARD_GROUP_MIN_CELL]);
		expect(layout.levels.map(({ side }) => side)).toEqual([256, 128, 64, 32, CARD_GROUP_MIN_CELL]);
		// The grids do not overlap, and the texture's sides are powers of two.
		const taken = new Set<number>();
		for (const { x, y, side } of layout.levels)
			for (let py = y; py < y + side * 4; py += 32)
				for (let px = x; px < x + side * 4; px += 32) {
					const key = py * layout.width + px;
					expect(taken.has(key)).toBe(false);
					taken.add(key);
					expect(px + 32).toBeLessThanOrEqual(layout.width);
					expect(py + 32).toBeLessThanOrEqual(layout.height);
				}
		expect(Math.log2(layout.width) % 1).toBe(0);
		expect(Math.log2(layout.height) % 1).toBe(0);
	});

	test('gives the same levels and textures from the same input and seed', () => {
		const run = (seed: number) =>
			cardGroupLevels([crown(undefined, { colors: true })], [leafTexture()], levelsOf(1.5, 4), {
				seed,
			});
		const [a, b, c] = [run(3), run(3), run(4)];
		expect(Buffer.from(a.maps[0]?.data ?? []).equals(Buffer.from(b.maps[0]?.data ?? []))).toBe(
			true,
		);
		expect(a.levels[0]?.[0]?.positions).toEqual(b.levels[0]?.[0]?.positions as Float32Array);
		expect(Buffer.from(a.maps[0]?.data ?? []).equals(Buffer.from(c.maps[0]?.data ?? []))).toBe(
			false,
		);
	});

	test('measures each level through its mip levels up to the next one, while the crown spans enough pixels', () => {
		// The first level draws until one and a half times its switch distance, where the second starts.
		const { cover } = cardGroupLevels(
			[crown()],
			[leafTexture()],
			[
				{ every: 2, error: 0.01 },
				{ every: 4, error: 0.015 },
			],
		);
		expect(cover.map(({ distant }) => distant.map(({ times }) => times))).toEqual([
			[1, 1.5],
			[1, 1.5, 2],
		]);
		for (const { full, distant } of cover)
			for (const { level } of distant) {
				expect(level.side / full.side).toBeGreaterThan(1 - CARD_GROUP_DISTANT_TOLERANCE);
				expect(level.above / full.above).toBeGreaterThan(1 - CARD_GROUP_DISTANT_TOLERANCE);
			}
		// Where a pixel spans a tenth of the crown, the crown draws as a few pixels.
		const far = cardGroupLevels([crown()], [leafTexture()], [{ every: 4, error: 0.1 }]);
		expect(far.cover[0]?.distant).toEqual([]);
	});

	test('refuses a level of fewer than one card for each group card', () => {
		expect(() => cardGroupLevels([crown()], [leafTexture()], levelsOf(0.5))).toThrow(RangeError);
	});

	test("meets the full crown's cover, on average within a twentieth", () => {
		const { cover } = cardGroupLevels([crown()], [leafTexture()], levelsOf(2, 4, 8));
		for (const { full, after } of cover)
			expect(Math.abs((after.side + after.above) / (full.side + full.above) - 1)).toBeLessThan(
				0.05,
			);
	});

	test('keeps a flat crown of cards that face up as covered from the side as the full crown', () => {
		// Group cards that faced their patch's mean would face up and show their edges from the side.
		const list = flatCrown();
		const texture = leafTexture();
		const { levels, maps } = cardGroupLevels(
			[list],
			[texture],
			[
				{ every: 1.5, error: 0.004 },
				{ every: 4, error: 0.008 },
				{ every: 10, error: 0.016 },
			],
		);
		const image = maps[0];
		if (!image) throw new Error('no texture');
		for (const rise of [0, Math.PI / 6]) {
			const full = coverFrom(fullOf(list), texture, rise, 2.6);
			for (const level of levels[0] ?? []) {
				const own = coverFrom(levelOf(level), image, rise, 2.6);
				expect(Math.abs(own / full - 1)).toBeLessThan(0.05);
			}
		}
	});
	test('keeps the whole area of a sheet of cards, of a row of pairs and of a lone card', () => {
		// Touching cards facing out of the picture, as a spray of leaves. The sheet's patches lie along
		// its rows, as pairs and threes; the row's are two pairs.
		for (const [across, down, each] of [
			[16, 4, null],
			[4, 1, 2],
			[1, 1, 1],
		] as const) {
			const middles = Array.from({ length: across * down }, (_, k) => [
				((k % across) - (across - 1) / 2) * CARD,
				(Math.floor(k / across) - (down - 1) / 2) * CARD,
				0,
			]);
			const level = cardGroupLevels([cardsAt(middles, [[0, 0, 1]])], [leafTexture()], levelsOf(2))
				.levels[0]?.[0];
			if (!level) throw new Error('no level');
			const p = (v: number, k: number) => level.positions[v * 3 + k] as number;
			for (let card = 0; card < level.cards; card++) {
				let area = 0;
				for (let v = 0; v < 4; v++) {
					const [a, b] = [card * 4 + v, card * 4 + ((v + 1) % 4)];
					area += (p(a, 0) * p(b, 1) - p(b, 0) * p(a, 1)) / 2;
				}
				// A group card keeps the area of the two cards that it stands for, and a card of its own
				// keeps its own: the cards hold up every corner.
				const cards = Math.abs(area) / (CARD * CARD);
				expect([1, 2].some((whole) => Math.abs(cards - whole) < 1e-3)).toBe(true);
				if (each) expect(cards).toBeCloseTo(each, 3);
			}
		}
	});

	test('keeps a clear gap between two layers of cards at every level', () => {
		const list = twoLayers();
		const texture = leafTexture();
		const { levels, maps } = cardGroupLevels([list], [texture], levelsOf(2, 4, 8, 16));
		const image = maps[0];
		if (!image) throw new Error('no texture');
		expect(gapFilled(fullOf(list), texture)).toBeLessThan(0.01);
		// A group card keeps to its patch's layer, so it neither stands in the gap nor spans it.
		for (const level of levels[0] ?? [])
			expect(gapFilled(levelOf(level), image)).toBeLessThan(0.05);
	});

	test("gives each group card the handedness that the file's tangents follow", () => {
		// The middle card faces against the other two, so the group card faces against it.
		for (const rule of [1, -1]) {
			const list = cardsAt(
				[
					[-CARD, 0, 0],
					[0, 0, 0],
					[CARD, 0, 0],
				],
				[
					[0, 0, -1],
					[0, 0, 1],
					[0, 0, -1],
				],
				{ rule },
			);
			const level = cardGroupLevels([list], [leafTexture()], levelsOf(3)).levels[0]?.[0];
			if (!level?.tangents || !level.normals) throw new Error('no tangents');
			expect(level.cards).toBe(1);
			// dP/dv of the card's first triangle, from its corners and texture coordinates.
			const [a, b, c] = [0, 1, 2].map((i) => level.indices[i] as number) as [
				number,
				number,
				number,
			];
			const p = (v: number, k: number) => level.positions[v * 3 + k] as number;
			const t = (v: number, k: number) => level.uvs[v * 2 + k] as number;
			const [du1, dv1, du2, dv2] = [
				t(b, 0) - t(a, 0),
				t(b, 1) - t(a, 1),
				t(c, 0) - t(a, 0),
				t(c, 1) - t(a, 1),
			];
			const dpdv = [0, 1, 2].map(
				(k) => ((p(c, k) - p(a, k)) * du1 - (p(b, k) - p(a, k)) * du2) / (du1 * dv2 - du2 * dv1),
			);
			const n = [0, 1, 2].map((k) => level.normals?.[k] as number);
			const tangent = [0, 1, 2].map((k) => level.tangents?.[k] as number);
			const cross = [
				(n[1] as number) * (tangent[2] as number) - (n[2] as number) * (tangent[1] as number),
				(n[2] as number) * (tangent[0] as number) - (n[0] as number) * (tangent[2] as number),
				(n[0] as number) * (tangent[1] as number) - (n[1] as number) * (tangent[0] as number),
			];
			const side = cross.reduce((sum, value, k) => sum + value * (dpdv[k] as number), 0);
			for (let v = 0; v < 4; v++) expect(level.tangents[v * 4 + 3]).toBe(rule * Math.sign(side));
		}
	});

	test("turns a normal map's directions the way each copy turns", () => {
		// Red grows along the picture's u and green along its v, and the normal map tips every normal
		// along u, so in every copy the normal tips the way red grows.
		const side = 64;
		const color = new Uint8Array(side * side * 4);
		const normals = new Uint8Array(side * side * 4);
		for (let y = 0; y < side; y++)
			for (let x = 0; x < side; x++) {
				const inside = Math.hypot(x - 31.5, y - 31.5) < 30;
				const [red, green] = [x, y].map((t) => Math.round((t / (side - 1)) * 255));
				color.set([red as number, green as number, 64, inside ? 255 : 0], (y * side + x) * 4);
				normals.set([204, 128, 230, 255], (y * side + x) * 4);
			}
		const { maps } = cardGroupLevels(
			[crown([[0, 0, 1, 1]])],
			[
				{ width: side, height: side, data: color, kind: 'color' },
				{ width: side, height: side, data: normals, kind: 'normal' },
			],
			levelsOf(4),
		);
		const [image, normal] = maps;
		if (!image || !normal) throw new Error('no texture');
		const w = image.width;
		let [counted, along, mirrored] = [0, 0, 0];
		for (let y = 1; y < image.height - 1; y++)
			for (let x = 1; x < w - 1; x++) {
				const i = y * w + x;
				if ([i, i - 1, i + 1, i - w, i + w].some((j) => (image.data[j * 4 + 3] as number) < 255))
					continue;
				const slope = (k: number) => [
					(image.data[(i + 1) * 4 + k] as number) - (image.data[(i - 1) * 4 + k] as number),
					(image.data[(i + w) * 4 + k] as number) - (image.data[(i - w) * 4 + k] as number),
				];
				const [gx, gy] = slope(0) as [number, number];
				const [vx, vy] = slope(1) as [number, number];
				const [red, green] = [Math.hypot(gx, gy), Math.hypot(vx, vy)];
				// Inside one copy, the green slope is the red one turned a quarter turn. Where copies
				// meet, the slopes jump, so those texels say nothing of a copy's turn.
				if (red < 6 || green < 0.7 * red || green > 1.4 * red) continue;
				if (Math.abs(gx * vx + gy * vy) / (red * green) > 0.2) continue;
				// A copy turns the picture and never mirrors it.
				if (gx * vy - gy * vx < 0) {
					mirrored += 1;
					continue;
				}
				// A normal map's y points up the picture, against the rows.
				const nx = (normal.data[i * 4] as number) / 127.5 - 1;
				const ny = -((normal.data[i * 4 + 1] as number) / 127.5 - 1);
				counted += 1;
				if ((gx * nx + gy * ny) / (red * Math.hypot(nx, ny)) > 0.9) along += 1;
			}
		// Copies that turned the normals the other way, or not at all, give far fewer.
		expect(counted).toBeGreaterThan(1000);
		expect(mirrored / counted).toBeLessThan(0.02);
		expect(along / counted).toBeGreaterThan(0.95);
	});

	test('refuses cards with a position that is not finite, cards that repeat their texture, and atlases of many pictures', () => {
		const texture = leafTexture(32, 16);
		const reason = (list: CardList) => groupsOrReason([list], [texture], levelsOf(2));
		const lost = crown();
		lost.positions[5] = Number.NaN;
		expect(reason(lost)).toContain('finite');
		// A fence or a tiled panel: each card shows the texture eight times across.
		expect(reason(crown([[0, 0, 8, 1]]))).toContain('repeats');
		// Each card shows its own part of an atlas.
		const windows = Array.from(
			{ length: CARDS },
			(_, k) =>
				[
					((k % 32) * 32) / 1024,
					(Math.floor(k / 32) * 32) / 512,
					((k % 32) * 32 + 32) / 1024,
					(Math.floor(k / 32) * 32 + 32) / 512,
				] as const,
		);
		expect(reason(crown(windows))).toContain(`more than ${CARD_GROUP_RECTANGLES}`);
	});

	test('refuses a picket fence, whose group cards cannot cover as the pickets do', () => {
		// The pickets stand apart in one row, so even a group card's whole area covers less than the
		// pickets that it stands for.
		const reason = coverOrRefusal(
			fence(),
			PICKET,
			[
				{ every: 2, error: 0.05 },
				{ every: 4, error: 0.1 },
			],
			3.2,
		);
		expect(reason).toContain('one card for every 2 covers at most');
	});

	test("keeps grass's cover within the tolerance at each level, or refuses the grass", () => {
		coverOrRefusal(grass(), BLADE, levelsOf(2, 4, 8), 1.5, 512);
	});

	test('keeps a copy of a large picture at no more than twice the largest cell', () => {
		// Cells of the least side: a card of 0.2 at one group card for every 4 cards spans 16 pixels
		// where an error of 0.05 spans one.
		const picture = leafTexture(16, 16);
		const { layout, sourceTexels } = cardGroupLevels(
			[crown([[0, 0, 1, 1]])],
			[
				picture,
				tippedNormals(picture.width, picture.height),
				{ ...tippedNormals(picture.width, picture.height), kind: 'data' },
			],
			[{ every: 4, error: 0.05 }],
		);
		expect(layout.levels[0]?.side).toBe(CARD_GROUP_MIN_CELL);
		// Each map holds one copy of twice the cell's side, and its halvings, which add a third.
		const twice = 2 * CARD_GROUP_MIN_CELL;
		expect(sourceTexels).toBeLessThanOrEqual(3 * Math.ceil((twice * twice * 4) / 3));
	});

	test('keeps the copies of many large pictures within a budget', () => {
		// Sixty-four pictures of 256 texels with two maps take more than the budget at the size that
		// the cells ask for, so the copies halve until they fit.
		const atlas = leafTexture(64, 64);
		const rects = Array.from(
			{ length: 64 },
			(_, k) =>
				[
					((k % 8) * 256) / 2048,
					(Math.floor(k / 8) * 256) / 2048,
					((k % 8) * 256 + 256) / 2048,
					(Math.floor(k / 8) * 256 + 256) / 2048,
				] as const,
		);
		const whole = 2 * 64 * Math.ceil((256 * 256 * 4) / 3);
		expect(whole).toBeGreaterThan(CARD_GROUP_SOURCE_TEXELS);
		const { layout, sourceTexels } = cardGroupLevels(
			[crown(rects)],
			[atlas, tippedNormals(atlas.width, atlas.height)],
			[{ every: 4, error: 0.008 }],
		);
		expect(layout.levels[0]?.side).toBe(128);
		expect(sourceTexels).toBeGreaterThan(0);
		expect(sourceTexels).toBeLessThanOrEqual(CARD_GROUP_SOURCE_TEXELS);
	});

	test('patches a long, flat hedge of thousands of cards within seconds', () => {
		const random = randomStream(3);
		const points = new Float32Array(8000 * 3);
		const facings = new Float32Array(8000 * 3);
		for (let k = 0; k < 8000; k++) {
			points.set([random() * 40, random() * 2, random()], k * 3);
			facings.set([0, 0, 1], k * 3);
		}
		const started = performance.now();
		const owner = cardPatches(points, 4000, facings);
		// The grids' cells follow the hedge's spread on each axis, so each holds a few cards: the
		// patching takes a fraction of a second, where cubes of the longest side took seconds.
		expect(performance.now() - started).toBeLessThan(3000);
		expect(new Set(owner).size).toBeGreaterThan(3800);
	});
});

describe('mip levels that keep a cut-out cover', () => {
	test("keep each level's cut-out cover, which a box filter's levels lose", () => {
		const picture = needlePicture();
		const own = texelCover(picture);
		const levels = cardCoverMips(picture, 0.5);
		expect(levels.map(({ width, height }) => [width, height])).toEqual([
			[32, 32],
			[16, 16],
			[8, 8],
			[4, 4],
			[2, 2],
			[1, 1],
		]);
		// Each level of at least two blocks a side covers the share of texels that the picture's own
		// texels cover, where a box filter's first level already loses most of it.
		for (const level of levels.slice(0, 3))
			expect(Math.abs(cutoutCover(level) - own)).toBeLessThan(0.03);
		expect(cutoutCover(boxLevel(picture))).toBeLessThan(own / 2);
	});

	test('weigh the colors of each level by their alpha, in linear light', () => {
		// One red texel among clear black ones keeps its red, and two sRGB grays mix as light.
		const red = cardCoverMips(
			{ width: 2, height: 2, data: Uint8Array.from([255, 0, 0, 255, ...new Array(12).fill(0)]) },
			0.5,
		);
		expect([...(red[0]?.data.subarray(0, 3) ?? [])]).toEqual([255, 0, 0]);
		const grays = cardCoverMips(
			{
				width: 2,
				height: 1,
				data: Uint8Array.from([0, 0, 0, 255, 255, 255, 255, 255]),
			},
			0.5,
		);
		// The mean of black and white light is sRGB 188.
		expect(grays[0]?.data[0]).toBe(188);
	});
});
