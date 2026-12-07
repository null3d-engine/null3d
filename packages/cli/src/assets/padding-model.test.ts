import { afterAll, describe, expect, it, setDefaultTimeout, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { KHRTextureBasisu, KHRTextureTransform } from '@gltf-transform/extensions';
import jpeg from 'jpeg-js';
import { ktx2Header, transcodeLevel } from '../../../../tests/lib/basis-transcoder.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { main } from '../cli.js';
import { encodePng } from '../png.js';
import { encodePixels, keyValue, PADDING_KEY } from './encoder.js';
import { encodeOnce, encoderPool } from './encoder-pool.js';
import { srgbToLinear } from './images.js';
import { centerMask, WRAP } from './padding.js';
import { DEFAULT_OPTIONS, optimizeModel } from './pipeline.js';
import { reportLines } from './report.js';

// Texture encodes take seconds each on a busy machine or a CI runner of four cores.
setDefaultTimeout(scaledBudget(60_000));

const pool = encoderPool(4);
const encode = encodeOnce((job) => pool.encode(job));
const scratch = mkdtempSync(join(tmpdir(), 'null3d-padding-'));
afterAll(async () => {
	await pool.close();
	rmSync(scratch, { recursive: true, force: true });
});

/** The side of the test's textures. */
const SIDE = 256;

/**
 * A UV island: a square from `[u, v]`, `size` wide, with its color in each map. With `wide`, a
 * rectangle `wide` across and `size` tall.
 */
interface Island {
	u: number;
	v: number;
	size: number;
	wide?: number;
	color: number[];
}

/**
 * Two islands apart on a texture whose gutter is black: about 80% of the texture. Their colors
 * are close, since ETC1S gives each block of 4 x 4 texels one line of colors, and a small level
 * whose block held two far colors would lose them to the format and not to the gutter.
 */
const ISLANDS: Island[] = [
	{ u: 0.125, v: 0.125, size: 0.25, color: [230, 150, 70, 255] },
	{ u: 0.5, v: 0.5, size: 0.375, color: [200, 170, 100, 255] },
];

/** The share of the texture's texels outside the islands. */
const GUTTER = 1 - ISLANDS.reduce((sum, { size }) => sum + size * size, 0);

/** 1 for each texel of the full-size texture that an island covers. */
const islandMask = (islands: Island[]) => {
	const mask = new Uint8Array(SIDE * SIDE);
	for (const { u, v, size } of islands)
		for (let y = v * SIDE; y < (v + size) * SIDE; y++)
			for (let x = u * SIDE; x < (u + size) * SIDE; x++) mask[y * SIDE + x] = 1;
	return mask;
};

/** The pixels of the islands, each in its color, on a black gutter. */
function islandPixels(
	islands: Island[],
	color?: number[],
	{ side = SIDE, striped = false }: { side?: number; striped?: boolean } = {},
) {
	const data = new Uint8Array(side * side * 4);
	for (let i = 0; i < side * side; i++) data.set([0, 0, 0, 255], i * 4);
	for (const island of islands)
		for (let y = island.v * side; y < (island.v + island.size) * side; y++)
			for (let x = island.u * side; x < (island.u + island.size) * side; x++) {
				const base = color ?? island.color;
				// Stripes four texels wide, detail that compression moves by many steps.
				const shade = striped && Math.floor(x / 4) % 2 === 1 ? 0.6 : 1;
				data.set(
					base.map((v, c) => (c < 3 ? Math.round(v * shade) : v)),
					(y * side + x) * 4,
				);
			}
	return { width: side, height: side, data };
}

/** A PNG of the islands, each in its color, on a black gutter. */
const islandPng = (islands: Island[], color?: number[]) =>
	({ bytes: encodePng(islandPixels(islands, color)), mimeType: 'image/png' }) as const;

/** A KTX2 file of the islands on a black gutter, as another tool may have written it. */
const islandKtx2 = async (
	islands: Island[],
	kind: 'color' | 'data' | 'normal',
	codec: 'etc1s' | 'uastc',
	color?: number[],
) =>
	({
		bytes: await encodePixels(islandPixels(islands, color), kind, codec),
		mimeType: 'image/ktx2',
	}) as const;

/**
 * A PNG file with a text chunk after its header: the same pixels in other bytes, as each export of
 * a model may write its own file of one picture.
 */
function withText(png: Uint8Array, text: string) {
	const body = new TextEncoder().encode(`Comment\0${text}`);
	const chunk = new Uint8Array(12 + body.length);
	const view = new DataView(chunk.buffer);
	view.setUint32(0, body.length);
	chunk.set(new TextEncoder().encode('tEXt'), 4);
	chunk.set(body, 8);
	let crc = 0xffffffff;
	for (const byte of chunk.subarray(4, 8 + body.length)) {
		crc ^= byte;
		for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
	}
	view.setUint32(8 + body.length, (crc ^ 0xffffffff) >>> 0);
	// The signature and the header chunk.
	const header = 33;
	return Uint8Array.from([...png.subarray(0, header), ...chunk, ...png.subarray(header)]);
}

/** An image file and its type. */
interface ImageFile {
	bytes: Uint8Array;
	mimeType: string;
}

/**
 * A texture transform of a quarter turn, as the engine applies it: rotate, then scale, then
 * offset. A model that takes one reads the base color map through its second UV set.
 */
interface Transform {
	offset: [number, number];
	scale: [number, number];
}

/**
 * The coordinates that a quarter-turn transform moves onto `[u, v]`, from the engine's
 * `u' = sx * v + ox` and `v' = -sy * u + oy`.
 */
const untransformed = ({ offset: [ox, oy], scale: [sx, sy] }: Transform, u: number, v: number) => [
	(oy - v) / sy,
	(u - ox) / sx,
];

/**
 * Writes a model of one quad for each island, whose texture coordinates cover the island, with a
 * material that reads the given maps, and returns its path. With `files`, the model is a glTF
 * file whose buffer and images are files beside it, which the reader gives as Node buffers.
 */
async function writeModel(
	name: string,
	islands: Island[],
	maps: { base: ImageFile; normal?: ImageFile; orm?: ImageFile },
	transform?: Transform,
	{ files = false }: { files?: boolean } = {},
) {
	const doc = new Document();
	const buffer = doc.createBuffer();
	if (Object.values(maps).some((map) => map.mimeType === 'image/ktx2'))
		doc.createExtension(KHRTextureBasisu).setRequired(true);
	const positions: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	islands.forEach(({ u, v, size, wide = size }, k) => {
		const x = k * 2;
		positions.push(x, 0, 0, x + 1, 0, 0, x, 1, 0, x + 1, 1, 0);
		const corners = [u, v + size, u + wide, v + size, u, v, u + wide, v];
		for (let c = 0; c < 8; c += 2)
			uvs.push(
				...(transform
					? untransformed(transform, corners[c]!, corners[c + 1]!)
					: [corners[c]!, corners[c + 1]!]),
			);
		indices.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4 + 2, k * 4 + 1, k * 4 + 3);
	});
	const accessor = (
		type: 'VEC3' | 'VEC2' | 'SCALAR',
		array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
	) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
	const texture = (map: string, { bytes, mimeType }: ImageFile) =>
		doc
			.createTexture(map)
			.setImage(bytes)
			.setMimeType(mimeType)
			.setURI(files ? `${name}-${map}.${mimeType.split('/')[1]}` : '');
	const material = doc.createMaterial('islands').setBaseColorTexture(texture('base', maps.base));
	if (transform) {
		const info = material.getBaseColorTextureInfo();
		info?.setTexCoord(1);
		info?.setExtension(
			'KHR_texture_transform',
			doc
				.createExtension(KHRTextureTransform)
				.createTransform()
				.setRotation(Math.PI / 2)
				.setOffset(transform.offset)
				.setScale(transform.scale),
		);
	}
	if (maps.normal) material.setNormalTexture(texture('normal', maps.normal));
	if (maps.orm) material.setMetallicRoughnessTexture(texture('orm', maps.orm));
	const primitive = doc
		.createPrimitive()
		.setAttribute('POSITION', accessor('VEC3', Float32Array.from(positions)))
		.setAttribute('TEXCOORD_0', accessor('VEC2', Float32Array.from(uvs)))
		.setAttribute('TEXCOORD_1', accessor('VEC2', Float32Array.from(uvs)))
		.setIndices(accessor('SCALAR', Uint16Array.from(indices)))
		.setMaterial(material);
	const mesh = doc.createMesh('quads').addPrimitive(primitive);
	doc.createScene().addChild(doc.createNode('quads').setMesh(mesh));
	const io = new NodeIO().registerExtensions([KHRTextureBasisu, KHRTextureTransform]);
	if (files) {
		const path = join(scratch, `${name}.gltf`);
		buffer.setURI(`${name}.bin`);
		await io.write(path, doc);
		return path;
	}
	const path = join(scratch, `${name}.glb`);
	writeFileSync(path, await io.writeBinary(doc));
	return path;
}

/** The output file of the texture that the record names. */
function textureFile(model: Awaited<ReturnType<typeof optimizeModel>>, name: string) {
	const record = model.report.textures.find((t) => t.name === name);
	if (!record) throw new Error(`no texture ${name}`);
	return { record, ktx2: model.files.get(record.uri.split('/').at(-1) as string) as Uint8Array };
}

/** A texel's brightness: its red, green and blue added up as linear values from 0 to 1 each. */
const brightness = (rgb: ArrayLike<number>, srgb: boolean) =>
	[0, 1, 2].reduce((sum, c) => sum + (srgb ? srgbToLinear(rgb[c]!) / 65535 : rgb[c]! / 255), 0);

/**
 * The darkest texel of each mip level among the texels that cover any part of an island, at the
 * smallest levels every texel, against the darkest island: 1 when it is as bright as that island.
 * A texel below one half shows as a dark seam.
 */
async function darkestOverIslands(ktx2: Uint8Array, islands: Island[]) {
	const { levels } = ktx2Header(ktx2);
	const mask = islandMask(islands);
	const darkest: number[] = [];
	for (let level = 0; level < levels; level++) {
		const { out, srgb } = await transcodeLevel(ktx2, level);
		const island = Math.min(...islands.map(({ color }) => brightness(color, srgb)));
		const side = Math.max(1, SIDE >> level);
		const block = SIDE / side;
		let least = Number.POSITIVE_INFINITY;
		for (let y = 0; y < side; y++)
			for (let x = 0; x < side; x++) {
				let touches = false;
				for (let by = 0; by < block && !touches; by++)
					for (let bx = 0; bx < block && !touches; bx++)
						touches = mask[(y * block + by) * SIDE + x * block + bx] === 1;
				if (!touches) continue;
				least = Math.min(least, brightness(out.subarray((y * side + x) * 4), srgb) / island);
			}
		darkest.push(least);
	}
	return darkest;
}

/**
 * The brightness against the island's below which a texel shows as a seam. A texel that averages
 * an island with black gutter falls far below it; compression alone moves a texel by about a
 * tenth.
 */
const DARK = 0.8;

/**
 * The largest change of any channel of a texel inside an island at the full-size level, against
 * the island's source color. The texels near the island's edge, which block compression mixes
 * with the gutter's, are left out.
 */
async function islandColorChange(ktx2: Uint8Array, islands: Island[]) {
	const { out } = await transcodeLevel(ktx2, 0);
	const inset = 4;
	let most = 0;
	for (const { u, v, size, color } of islands)
		for (let y = v * SIDE + inset; y < (v + size) * SIDE - inset; y++)
			for (let x = u * SIDE + inset; x < (u + size) * SIDE - inset; x++)
				for (let c = 0; c < 3; c++)
					most = Math.max(most, Math.abs(out[(y * SIDE + x) * 4 + c]! - color[c]!));
	return most;
}

/** One island over the whole texture, as a tiling texture has. */
const WHOLE: Island[] = [{ u: 0, v: 0, size: 1, color: [200, 120, 40, 255] }];

/** The islands with one color for a map that gives every island the same value. */
const colored = (color: number[]) => ISLANDS.map((island) => ({ ...island, color }));

const NORMAL = [128, 128, 255, 255];
const ORM = [255, 200, 200, 255];
const pngModel = writeModel('islands', ISLANDS, {
	base: islandPng(ISLANDS),
	normal: islandPng(ISLANDS, NORMAL),
	orm: islandPng(ISLANDS, ORM),
});
const padded = pngModel.then((path) => optimizeModel(path, DEFAULT_OPTIONS, encode));
const unpadded = pngModel.then((path) =>
	optimizeModel(path, { ...DEFAULT_OPTIONS, texturePadding: 0 }, encode),
);

/** An island over texels `[x0, y0]` to `[x1, y1]`, with edges inside texels. */
const rect = (
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	color: number[],
	side = SIDE,
): Island => ({
	u: x0 / side,
	v: y0 / side,
	wide: (x1 - x0) / side,
	size: (y1 - y0) / side,
	color,
});

/** The texels whose centers an island covers, each in its island's color, on black. */
function centered(
	islands: Island[],
	paint = (_x: number, _y: number, c: number[]) => c,
	side = SIDE,
) {
	const data = new Uint8Array(side * side * 4);
	for (let y = 0; y < side; y++)
		for (let x = 0; x < side; x++) {
			const island = islands.find(
				({ u, v, size, wide = size }) =>
					x + 0.5 > u * side &&
					x + 0.5 < (u + wide) * side &&
					y + 0.5 > v * side &&
					y + 0.5 < (v + size) * side,
			);
			data.set(island ? [...paint(x, y, island.color), 255] : [0, 0, 0, 255], (y * side + x) * 4);
		}
	return { width: side, height: side, data };
}

/** The two triangles of each island's quad, as `writeModel` draws them, for the island masks. */
const quadGroup = (islands: Island[]) => ({
	wrapS: WRAP.repeat,
	wrapT: WRAP.repeat,
	uvs: Float32Array.from(
		islands.flatMap(({ u, v, size, wide = size }) => {
			const [c0, c1, c2, c3] = [
				[u, v + size],
				[u + wide, v + size],
				[u, v],
				[u + wide, v],
			];
			return [c0, c1, c2, c2, c1, c3].flat() as number[];
		}),
	),
});

/** The mean red, green and blue value of the top level's texels that `select` picks. */
async function meanOver(ktx2: Uint8Array, select: (x: number, y: number) => boolean) {
	const { out } = await transcodeLevel(ktx2, 0);
	let sum = 0;
	let count = 0;
	for (let y = 0; y < SIDE; y++)
		for (let x = 0; x < SIDE; x++)
			if (select(x, y)) {
				for (let c = 0; c < 3; c++) sum += out[(y * SIDE + x) * 4 + c]!;
				count += 3;
			}
	return sum / count;
}

describe('texture padding', () => {
	it('leaves no dark texel over an island at any mip level, in every map', async () => {
		const model = await padded;
		for (const [name, islands] of [
			['base', ISLANDS],
			['normal', colored(NORMAL)],
			['orm', colored(ORM)],
		] as const) {
			const { ktx2 } = textureFile(model, name);
			const darkest = await darkestOverIslands(ktx2, islands);
			expect(darkest).toHaveLength(9);
			for (const value of darkest) expect(value).toBeGreaterThan(DARK);
			// The smallest level, a single texel, averages the whole texture.
			expect(darkest.at(-1)).toBeGreaterThan(DARK);
		}
	});

	it('is what removes the seam: without it the smallest levels are dark', async () => {
		const { ktx2 } = textureFile(await unpadded, 'base');
		const darkest = await darkestOverIslands(ktx2, ISLANDS);
		expect(darkest.at(-1)).toBeLessThan(DARK);
	});

	it('pads the black texels that an island edge covers only in part', async () => {
		// Quads that reach part way into the black texels past each island's right and bottom edge,
		// as quantized texture coordinates or an edge inside a texel do.
		const reach = 0.4 / SIDE;
		const quads = ISLANDS.map((island) => ({ ...island, size: island.size + reach }));
		const path = await writeModel('partial-edges', quads, { base: islandPng(ISLANDS) });
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		const { record, ktx2 } = textureFile(model, 'base');
		const { out } = await transcodeLevel(ktx2, 0);
		let black = 0;
		for (let i = 0; i < SIDE * SIDE * 4; i += 4)
			if (out[i] === 0 && out[i + 1] === 0 && out[i + 2] === 0) black++;
		expect(black).toBe(0);
		expect(record.gutter).toBeCloseTo(GUTTER, 6);
	});

	/**
	 * Optimizes the islands with the right edge of one moved past the 16-bit step below the
	 * centers of a column of texels, by a share of a step. Gives the edge's column as floats and
	 * once rounded to the 16 bits that the output stores. Also gives the column's texels in the
	 * output, along the island's rows, that are at most half as bright as the island.
	 */
	async function besideEdge(name: string, index: number, column: number, past: number) {
		const steps = 65535;
		const edge = (Math.floor(((column + 0.5) / SIDE) * steps) + past) / steps;
		const island = ISLANDS[index] as Island;
		const quads = ISLANDS.map((other) =>
			other === island ? { ...island, wide: edge - island.u } : other,
		);
		const path = await writeModel(name, quads, { base: islandPng(ISLANDS) });
		const { ktx2 } = textureFile(await optimizeModel(path, DEFAULT_OPTIONS, encode), 'base');
		const { out, srgb } = await transcodeLevel(ktx2, 0);
		const bright = brightness(island.color, srgb);
		const dark = [];
		for (let y = island.v * SIDE + 4; y < (island.v + island.size) * SIDE - 4; y++) {
			const t = (y * SIDE + column) * 4;
			if (brightness(out.subarray(t, t + 3), srgb) <= bright / 2) dark.push(y);
		}
		return { float: edge * SIDE, stored: (Math.round(edge * steps) / steps) * SIDE, dark };
	}

	it('marks the islands at the texture coordinates that the output stores', async () => {
		// The second island's right edge lies past the centers of the next column of texels as
		// floats, and short of them once rounded. That column is black in the source. The output's
		// triangles do not cover its centers, so the fill must give it the island's color.
		const { float, stored, dark } = await besideEdge('rounded-edge', 1, 224, 0.4);
		expect(float).toBeGreaterThan(224.5);
		expect(stored).toBeLessThan(224.5);
		expect(dark).toEqual([]);
	});

	it('fills a black column whose centers only the rounded island edge covers', async () => {
		// The first island's right edge lies short of the centers of the next column as floats,
		// and past them once rounded. That column is black in the source, outside the source's own
		// island. The output's triangles cover its centers, so the fill must give it the island's
		// color.
		const { float, stored, dark } = await besideEdge('rounded-edge-out', 0, 96, 0.55);
		expect(float).toBeLessThan(96.5);
		expect(stored).toBeGreaterThan(96.5);
		expect(dark).toEqual([]);
	});

	it('pads around the islands that the triangles cover before simplification', async () => {
		// Halving the sample's triangles moves the outlines of its islands along their seams. A
		// model in a run pads around the islands that the run's read finds before any
		// simplification, so a model alone must too.
		const path = join(
			import.meta.dir,
			'../../../../tests/pages/assets/models/sources/khronos/IridescenceSuzanne/IridescenceSuzanne.glb',
		);
		const noise = async (simplify: number) =>
			textureFile(await optimizeModel(path, { ...DEFAULT_OPTIONS, simplify }, encode), 'noise')
				.record.uri;
		expect(await noise(0.5)).toBe(await noise(1));
	});

	it('keeps the color of a thin dark island, whose texels all lie on its edge', async () => {
		// A dark stripe 1.4 texels wide between white islands, in a JPEG: no texel of the stripe has
		// all four corners covered.
		const WHITE = [230, 230, 230];
		const stripe = [
			rect(8.3, 8.3, 100.7, 240.7, WHITE),
			rect(110.3, 8.3, 111.7, 240.7, [24, 24, 24]),
			rect(120.3, 8.3, 240.7, 240.7, WHITE),
		];
		const bytes = new Uint8Array(jpeg.encode(centered(stripe), 95).data);
		const path = await writeModel('dark-stripe', stripe, {
			base: { bytes, mimeType: 'image/jpeg' },
		});
		const { ktx2 } = textureFile(await optimizeModel(path, DEFAULT_OPTIONS, encode), 'base');
		const inStripe = (x: number, y: number) => (x === 110 || x === 111) && y >= 9 && y <= 239;
		expect(await meanOver(ktx2, inStripe)).toBeLessThan(60);
	});

	it('keeps a black outline that paints the edge texels of a bright island', async () => {
		const grey = [rect(10.3, 10.3, 40.7, 50.7, [150, 150, 150])];
		const onOutline = (x: number, y: number) =>
			(x === 10 || x === 40 || y === 10 || y === 50) && x >= 10 && x <= 40 && y >= 10 && y <= 50;
		const outlined = centered(grey, (x, y, c) => (onOutline(x, y) ? [0, 0, 0] : c));
		const path = await writeModel('black-outline', grey, {
			base: { bytes: encodePng(outlined), mimeType: 'image/png' },
		});
		const { ktx2 } = textureFile(await optimizeModel(path, DEFAULT_OPTIONS, encode), 'base');
		expect(await meanOver(ktx2, onOutline)).toBeLessThan(40);
	});

	it('leaves no black between islands when the texture changes size', async () => {
		// A 60 x 60 source, which the texture grows to 64 x 64, whose island edge texels a black
		// outline paints. The outline's texels keep their colors, and none of them is put back
		// where no triangle covers a texel's center at the new size.
		const SOURCE = 60;
		const grey = [rect(8.3, 8.3, 30.7, 50.7, [150, 150, 150], SOURCE)];
		const outline = (x: number, y: number) => x === 8 || x === 30 || y === 8 || y === 50;
		const pixels = centered(grey, (x, y, c) => (outline(x, y) ? [0, 0, 0] : c), SOURCE);
		const path = await writeModel('grown-outline', grey, {
			base: { bytes: encodePng(pixels), mimeType: 'image/png' },
		});
		const { ktx2 } = textureFile(await optimizeModel(path, DEFAULT_OPTIONS, encode), 'base');
		const { out } = await transcodeLevel(ktx2, 0);
		expect(out.length).toBe(64 * 64 * 4);
		const centers = centerMask([quadGroup(grey)], 64, 64);
		let black = 0;
		for (let t = 0; t < 64 * 64; t++)
			if (centers[t] === 0 && out[t * 4] === 0 && out[t * 4 + 1] === 0 && out[t * 4 + 2] === 0)
				black++;
		expect(black).toBe(0);
	});

	it('reports the padding and the share of the texture that is gutter', async () => {
		const model = await padded;
		const { record } = textureFile(model, 'base');
		expect(record.padding).toBe(8);
		expect(record.gutter).toBeCloseTo(GUTTER, 6);
		expect(model.report.texturePadding).toMatchObject({ texels: 8, unpadded: [] });
		expect(model.report.texturePadding.gutter).toBeCloseTo(GUTTER, 6);
		expect(reportLines(model.report).join('\n')).toContain(
			`  texture padding: 8 texels of ring, then the rest filled; ${(100 * GUTTER).toFixed(1)}% of the source texels lay between UV islands`,
		);
		const none = textureFile(await unpadded, 'base').record;
		expect(none).toMatchObject({ padding: 0, gutter: null });
		expect((await unpadded).report.texturePadding).toEqual({
			texels: 0,
			gutter: null,
			unpadded: [],
		});
	});

	it('encodes a KTX2 input with a gutter again, with its gutter filled', async () => {
		const { ktx2 } = textureFile(await unpadded, 'base');
		const path = await writeModel('ktx2-islands', ISLANDS, {
			base: { bytes: ktx2, mimeType: 'image/ktx2' },
		});
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		const out = textureFile(model, 'base');
		expect(out.record).toMatchObject({ kind: 'color', codec: 'etc1s', padding: 8 });
		expect(out.record.gutter).toBeCloseTo(GUTTER, 6);
		for (const value of await darkestOverIslands(out.ktx2, ISLANDS))
			expect(value).toBeGreaterThan(DARK);
		// Without padding, the tool keeps the file as it is.
		const kept = await optimizeModel(path, { ...DEFAULT_OPTIONS, texturePadding: 0 }, encode);
		const same = textureFile(kept, 'base');
		expect(same.record.kind).toBe('kept');
		expect(Buffer.from(same.ktx2).equals(Buffer.from(ktx2))).toBe(true);
	});

	it('keeps a KTX2 input whose islands cover the whole texture byte for byte', async () => {
		const source = await writeModel('whole', WHOLE, { base: islandPng(WHOLE) });
		const { ktx2 } = textureFile(await optimizeModel(source, DEFAULT_OPTIONS, encode), 'base');
		const path = await writeModel('ktx2-whole', WHOLE, {
			base: { bytes: ktx2, mimeType: 'image/ktx2' },
		});
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		const out = textureFile(model, 'base');
		expect(out.record).toMatchObject({ kind: 'kept', padding: 0, gutter: null });
		expect(Buffer.from(out.ktx2).equals(Buffer.from(ktx2))).toBe(true);
	});

	it('fills the gutter past a ring of one texel too, at every mip level', async () => {
		const model = await optimizeModel(
			await pngModel,
			{ ...DEFAULT_OPTIONS, texturePadding: 1 },
			encode,
		);
		const { ktx2, record } = textureFile(model, 'base');
		expect(record.padding).toBe(1);
		for (const value of await darkestOverIslands(ktx2, ISLANDS))
			expect(value).toBeGreaterThan(DARK);
	});

	it('keeps its own padded output byte for byte when it optimizes it again', async () => {
		const { ktx2 } = textureFile(await padded, 'base');
		expect(keyValue(ktx2, PADDING_KEY)).toBe('8');
		const path = await writeModel('again', ISLANDS, {
			base: { bytes: ktx2, mimeType: 'image/ktx2' },
		});
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		const out = textureFile(model, 'base');
		expect(out.record).toMatchObject({ kind: 'kept', padding: 8 });
		expect(model.report.texturePadding.unpadded).toEqual([]);
		expect(Buffer.from(out.ktx2).equals(Buffer.from(ktx2))).toBe(true);
	});

	it('keeps each KTX2 page of a model whose images are files beside it whole', async () => {
		// The reader gives such images as Node buffers, and a buffer's slice shares its memory, so
		// a thread's job must take a copy and leave the model's own image whole.
		const model = await padded;
		const ktx2Of = (name: string) =>
			({ bytes: textureFile(model, name).ktx2, mimeType: 'image/ktx2' }) as const;
		const maps = { base: ktx2Of('base'), normal: ktx2Of('normal'), orm: ktx2Of('orm') };
		const path = await writeModel('kept-files', ISLANDS, maps, undefined, { files: true });
		const again = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		for (const [name, { bytes }] of Object.entries(maps)) {
			const out = textureFile(again, name);
			expect(out.record).toMatchObject({ kind: 'kept' });
			expect(Buffer.from(out.ktx2).equals(Buffer.from(bytes))).toBe(true);
		}
	});

	it('bakes the metal-rough map of a model whose KTX2 images are files beside it', async () => {
		// Each map's gutter is black, so each encodes again. The normal map's job goes to a thread
		// before the metal-rough map's, which carries the same normal map file for its bake.
		const path = await writeModel(
			'bake-files',
			ISLANDS,
			{
				base: await islandKtx2(ISLANDS, 'color', 'etc1s'),
				normal: await islandKtx2(ISLANDS, 'normal', 'uastc', NORMAL),
				orm: await islandKtx2(ISLANDS, 'data', 'uastc', ORM),
			},
			undefined,
			{ files: true },
		);
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		expect(textureFile(model, 'orm').record.baked).toBe(true);
		expect(model.report.unbaked).toEqual([]);
	});

	it('keeps its own baked metal-rough map on a second run, still counted as baked', async () => {
		const model = await padded;
		const ktx2Of = (name: string) =>
			({ bytes: textureFile(model, name).ktx2, mimeType: 'image/ktx2' }) as const;
		expect(textureFile(model, 'orm').record.baked).toBe(true);
		const path = await writeModel('baked-again', ISLANDS, {
			base: ktx2Of('base'),
			normal: ktx2Of('normal'),
			orm: ktx2Of('orm'),
		});
		const again = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		expect(textureFile(again, 'orm').record).toMatchObject({
			kind: 'kept',
			baked: true,
			padding: 8,
		});
		expect(again.report.unbaked).toEqual([]);
		expect(again.report.texturePadding.unpadded).toEqual([]);
		// Without padding the tool keeps every KTX2 map, and still counts the baked one as baked.
		const unpadded = await optimizeModel(path, { ...DEFAULT_OPTIONS, texturePadding: 0 }, encode);
		expect(textureFile(unpadded, 'orm').record).toMatchObject({ kind: 'kept', baked: true });
		expect(unpadded.report.unbaked).toEqual([]);
	});

	it('keeps its own output of a detailed ETC1S texture byte for byte too', async () => {
		const source = await writeModel('striped', ISLANDS, {
			base: {
				bytes: encodePng(islandPixels(ISLANDS, undefined, { striped: true })),
				mimeType: 'image/png',
			},
		});
		const { ktx2, record } = textureFile(
			await optimizeModel(source, DEFAULT_OPTIONS, encode),
			'base',
		);
		expect(record).toMatchObject({ codec: 'etc1s', padding: 8 });
		const path = await writeModel('striped-again', ISLANDS, {
			base: { bytes: ktx2, mimeType: 'image/ktx2' },
		});
		const out = textureFile(await optimizeModel(path, DEFAULT_OPTIONS, encode), 'base');
		expect(out.record.kind).toBe('kept');
		expect(Buffer.from(out.ktx2).equals(Buffer.from(ktx2))).toBe(true);
	});

	it('shrinks a larger source from its islands alone, with no dark texel at any level', async () => {
		const path = await writeModel('large', ISLANDS, {
			base: {
				bytes: encodePng(islandPixels(ISLANDS, undefined, { side: SIDE * 4 })),
				mimeType: 'image/png',
			},
		});
		const model = await optimizeModel(path, { ...DEFAULT_OPTIONS, maxTextureSize: SIDE }, encode);
		const { ktx2, record } = textureFile(model, 'base');
		expect(record).toMatchObject({ width: SIDE, sourceWidth: SIDE * 4, padding: 8 });
		expect(record.gutter).toBeCloseTo(GUTTER, 6);
		for (const value of await darkestOverIslands(ktx2, ISLANDS))
			expect(value).toBeGreaterThan(DARK);
	});

	it('keeps the format of a KTX2 input that it encodes again', async () => {
		const path = await writeModel('etc1s-normal', ISLANDS, {
			base: islandPng(ISLANDS),
			normal: await islandKtx2(ISLANDS, 'normal', 'etc1s', NORMAL),
		});
		const model = await optimizeModel(path, { ...DEFAULT_OPTIONS, textureQuality: 'high' }, encode);
		expect(textureFile(model, 'normal').record).toMatchObject({
			kind: 'normal',
			codec: 'etc1s',
			padding: 8,
		});
	});

	it('names a material whose KTX2 metal-rough map it keeps without the roughness bake', async () => {
		const path = await writeModel('kept-bake', WHOLE, {
			base: islandPng(WHOLE),
			normal: islandPng(WHOLE, NORMAL),
			orm: await islandKtx2(WHOLE, 'data', 'uastc', ORM),
		});
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		expect(textureFile(model, 'orm').record).toMatchObject({ kind: 'kept', baked: false });
		expect(model.report.unbaked).toEqual([
			{ material: 'islands', reason: expect.stringContaining('keeps its KTX2 metal-rough map') },
		]);
	});

	it('pads one image read with other islands into a file of its own', async () => {
		const other: Island[] = [{ u: 0.25, v: 0.0625, size: 0.5, color: [230, 150, 70, 255] }];
		const path = await writeModel('other-islands', other, { base: islandPng(ISLANDS) });
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		expect(textureFile(model, 'base').record.uri).not.toBe(
			textureFile(await padded, 'base').record.uri,
		);
	});

	it("keeps each island's own color where a rotated, stretched transform of the second UV set puts it", async () => {
		// Colors far enough apart that an island filled from the other one fails the color check,
		// and close enough that one compressed block of the smallest levels holds both.
		const islands: Island[] = [
			{ ...ISLANDS[0]!, color: [220, 90, 50, 255] },
			{ ...ISLANDS[1]!, color: [150, 150, 60, 255] },
		];
		const path = await writeModel(
			'transformed',
			islands,
			{ base: islandPng(islands) },
			{
				offset: [0.1, 0.9],
				scale: [2, 0.5],
			},
		);
		const model = await optimizeModel(path, { ...DEFAULT_OPTIONS, textureQuality: 'high' }, encode);
		const { ktx2, record } = textureFile(model, 'base');
		expect(record).toMatchObject({ codec: 'uastc', padding: 8 });
		// The rotation's cosine is not quite 0, so an island edge may take one more row of texels.
		expect(record.gutter).toBeCloseTo(GUTTER, 2);
		expect(await islandColorChange(ktx2, islands)).toBeLessThan(12);
		for (const value of await darkestOverIslands(ktx2, islands))
			expect(value).toBeGreaterThan(DARK);
	});

	it('pads one picture once for the levels of a run whose triangles differ, and names the models that share it', async () => {
		// The levels of one model as a simplifier makes them: the same picture, each level with
		// its own file of it, and islands that shrink or drop as the triangles go.
		const [small, large] = ISLANDS as [Island, Island];
		const levels: Island[][] = [ISLANDS, [{ ...small, size: small.size / 2 }, large], [large]];
		const input = join(scratch, 'levels');
		const output = join(scratch, 'levels-out');
		mkdirSync(input, { recursive: true });
		const picture = encodePng(islandPixels(ISLANDS));
		const paths = await Promise.all(
			levels.map((islands, k) =>
				writeModel(`level${k}`, islands, {
					base: { bytes: withText(picture, `level ${k}`), mimeType: 'image/png' },
				}),
			),
		);
		for (const [k, path] of paths.entries())
			writeFileSync(join(input, `level${k}.glb`), readFileSync(path));
		// Each model alone pads the picture around its own islands, into a file of its own.
		const alone = await Promise.all(
			paths.map(async (path) =>
				textureFile(await optimizeModel(path, DEFAULT_OPTIONS, encode), 'base'),
			),
		);
		expect(new Set(alone.map(({ record }) => record.uri)).size).toBe(3);
		const log = spyOn(console, 'log').mockImplementation(() => {});
		const report = join(scratch, 'levels-report.json');
		let lines: unknown[];
		try {
			expect(await main(['assets', 'optimize', input, output, '--report', report])).toBe(0);
		} finally {
			lines = log.mock.calls.flat();
			log.mockRestore();
		}
		const files = readdirSync(join(output, 'textures'));
		expect(files).toHaveLength(1);
		const file = `textures/${files[0]}`;
		const models = ['level0.glb', 'level1.glb', 'level2.glb'];
		expect(lines).toContain(`texture ${file} shared by 3 models: ${models.join(', ')}`);
		const json = JSON.parse(readFileSync(report, 'utf8'));
		expect(json.sharedTextures).toEqual([{ file, models }]);
		// The file pads around the islands of every level, so each keeps its own texels and none
		// shows a dark texel at any mip level.
		const ktx2 = readFileSync(join(output, file));
		for (const islands of levels)
			for (const value of await darkestOverIslands(ktx2, islands))
				expect(value).toBeGreaterThan(DARK);
		expect(
			json.models.map((m: { textures: { gutter: number }[] }) => m.textures[0]!.gutter),
		).toEqual(models.map(() => expect.closeTo(GUTTER, 6)));
	});
});
