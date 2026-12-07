import { afterAll, afterEach, describe, expect, it, setDefaultTimeout, spyOn } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Document, type TextureInfo } from '@gltf-transform/core';
import {
	EXTMeshoptCompression,
	EXTTextureWebP,
	KHRTextureTransform,
} from '@gltf-transform/extensions';
import jpeg from 'jpeg-js';
import { writeMeshoptCopies } from '../../../../tests/lib/meshopt-names.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { webpHeader } from '../../../../tests/pages/lib/image-headers.ts';
import { samplePath } from '../../../../tools/lib/samples.ts';
import { run as assets } from '../assets.js';
import { decodePngRgba, encodePng } from '../png.js';
import { encodePixels } from './encoder.js';
import type { PadImageRecord } from './pad.js';
import { DARK_LIMIT, ENCODE_NOISE, type ImageFormat } from './padding.js';
import { glTFIO } from './pipeline.js';
import type { TextureAuditReport } from './texture-audit.js';
import { auditReach, firstLevel } from './texture-audit-image.js';

// The optimizer's runs encode KTX2 files on worker threads, which takes seconds on a busy machine
// or a CI runner of four cores.
setDefaultTimeout(scaledBudget(60_000));

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
});

const scratch = mkdtempSync(join(tmpdir(), 'null3d-texture-audit-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
	error.mockRestore();
});

/** The side of the test's textures. */
const SIDE = 64;
const TEXELS = SIDE * SIDE;

/** A rectangle of texels: its first column and row, and the column and row past its last. */
type Rect = [number, number, number, number];

/** The texels of a rectangle. */
const area = ([x0, y0, x1, y1]: Rect) => (x1 - x0) * (y1 - y0);

/**
 * The chair's atlas, with its islands packed close as the captain's chairs' were: the seat and
 * the back two texels apart, the arm ten texels below the seat, and the leg sixteen texels below
 * the back. Their texels are 900, 960, 400 and 168: 2,428 in all, and 1,668 between them.
 */
const SEAT: Rect = [0, 0, 30, 30];
const BACK: Rect = [32, 0, 64, 30];
const ARM: Rect = [0, 40, 20, 60];
const LEG: Rect = [50, 46, 62, 60];
const PARTS: [string, Rect][] = [
	['seat', SEAT],
	['back', BACK],
	['arm', ARM],
	['leg', LEG],
];
const ISLAND_TEXELS = 2428;
const GUTTER_TEXELS = TEXELS - ISLAND_TEXELS;

/**
 * The texels around the leg that its author painted in its color by hand: all within 15 texels
 * of it, the columns from 35 and the rows from 31. No other island lies there, so they are the
 * 29 x 33 texels of that corner less the leg's own 168: 789. The nearest black lies 16 texels
 * from the leg, which the samples of mip level 4 are the first to read.
 */
const LEG_PAINT: Rect = [35, 31, 64, 64];
const PAINTED = area(LEG_PAINT) - area(LEG);

/** The pure black texels between the islands. */
const BLACK_TEXELS = GUTTER_TEXELS - PAINTED;

/**
 * The texels that a padding of 8 fills: those within 8 texels of an island. The seat's and the
 * back's reach join into the rows 0 to 37 across the texture, 64 x 38; the arm's adds the columns
 * 0 to 27 of the rows 38 to 63, 28 x 26; and the leg's the columns 42 to 63 of those rows, 22 x
 * 26. With the islands, that is 3,732 texels.
 */
const PADDED_TEXELS = 64 * 38 + 28 * 26 + 22 * 26;

/**
 * The texels that the islands' colors cover now: the islands, and the texels within 8 texels of
 * them that are not stray. The paint covers 607 of the latter: the leg's ring, its 22 x 26 texels
 * less the leg's 168, and the rows 31 to 37 of the back's ring from column 35, 29 x 7. Of that
 * paint, 72 texels are stray, where only the back, or the seat and the back, lie near their
 * squares: row 31, and row 32 from column 36, 57 texels; and the columns 35 to 39 of the rows 33 to
 * 35, 15 texels. Seven texels of black are not stray, where paint fills half or more of their
 * squares: column 34 of row 32, and the columns 32 to 34 of the rows 36 and 37. That is 2,970.
 */
const COVERED_TEXELS =
	ISLAND_TEXELS + 22 * 26 - area(LEG) + 29 * 7 - (29 + 28 + 5 * 3) + (1 + 3 * 2);

const COLORS: Record<string, number[]> = {
	seat: [200, 60, 60, 255],
	back: [60, 200, 60, 255],
	arm: [60, 60, 200, 255],
	leg: [200, 200, 60, 255],
	tyre: [20, 20, 20, 255],
	first: [220, 140, 60, 255],
	second: [60, 140, 220, 255],
};

/** True when a texel lies in a rectangle. */
const inside = (x: number, y: number, [x0, y0, x1, y1]: Rect) =>
	x >= x0 && x < x1 && y >= y0 && y < y1;

/**
 * An atlas whose islands take their parts' colors, with paint of a part's color over a rectangle
 * of the space between them, and the rest `space`, opaque pure black by default.
 */
function atlasPixels(parts: [string, Rect][], paint?: [string, Rect], space = [0, 0, 0, 255]) {
	const data = new Uint8Array(TEXELS * 4);
	for (let y = 0; y < SIDE; y++)
		for (let x = 0; x < SIDE; x++) {
			const part = parts.find(([, rect]) => inside(x, y, rect))?.[0];
			const painted = paint && inside(x, y, paint[1]) ? paint[0] : undefined;
			data.set(COLORS[part ?? painted ?? ''] ?? space, (y * SIDE + x) * 4);
		}
	return { width: SIDE, height: SIDE, data };
}

/** The four corners of a quad's texture coordinates, for a rectangle of texels. */
const quadUvs = ([x0, y0, x1, y1]: Rect) => [x0, y1, x1, y1, x0, y0, x1, y0].map((v) => v / SIDE);

/**
 * A quad whose first texture coordinate set holds the corners `uvs`, and whose second holds the
 * corners `second`, the first set's by default.
 */
function quad(doc: Document, uvs: number[], second = uvs) {
	const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
	const accessor = (
		type: 'VEC3' | 'VEC2' | 'SCALAR',
		array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
	) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
	return doc
		.createPrimitive()
		.setAttribute('POSITION', accessor('VEC3', Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0)))
		.setAttribute('TEXCOORD_0', accessor('VEC2', Float32Array.from(uvs)))
		.setAttribute('TEXCOORD_1', accessor('VEC2', Float32Array.from(second)))
		.setIndices(accessor('SCALAR', Uint16Array.of(0, 1, 2, 2, 1, 3)));
}

/** Adds a mesh of one primitive to a document's scene, under a node of the mesh's name. */
function addMesh(doc: Document, name: string, primitive: ReturnType<typeof quad>) {
	const scene = doc.getRoot().listScenes()[0] ?? doc.createScene();
	const mesh = doc.createMesh(name).addPrimitive(primitive);
	scene.addChild(doc.createNode(`chair-${name}`).setMesh(mesh));
}

/** Writes a model as a binary glTF file in the scratch folder. */
async function writeModel(name: string, doc: Document) {
	const path = join(scratch, `${name}.glb`);
	writeFileSync(path, await (await glTFIO()).writeBinary(doc));
	return path;
}

/** glTF's wrap modes of a sampler. */
type WrapMode = ReturnType<TextureInfo['getWrapS']>;
const REPEAT: WrapMode = 10497;
const CLAMP_TO_EDGE: WrapMode = 33071;
const MIRRORED_REPEAT: WrapMode = 33648;

/**
 * Clamps a slot's sampler at the texture's border, so no sample and no distance crosses it.
 * glTF's default sampler repeats the texture.
 */
function clamped(info: TextureInfo | null) {
	info?.setWrapS(CLAMP_TO_EDGE).setWrapT(CLAMP_TO_EDGE);
}

/**
 * The chair: one mesh for each island, each a quad drawn with one material, which reads the
 * atlas as its base color map through the first texture coordinate set.
 */
function chair(image: { bytes: Uint8Array; mimeType: string }) {
	const doc = new Document();
	doc.createBuffer();
	if (image.mimeType === 'image/webp') doc.createExtension(EXTTextureWebP).setRequired(true);
	const atlas = doc.createTexture('atlas').setImage(image.bytes).setMimeType(image.mimeType);
	const material = doc.createMaterial('chair').setBaseColorTexture(atlas);
	clamped(material.getBaseColorTextureInfo());
	for (const [name, rect] of PARTS) {
		const primitive = quad(doc, quadUvs(rect)).setMaterial(material);
		addMesh(doc, name, primitive);
	}
	return doc;
}

/** The chair's atlas as a PNG: its islands in their colors, the leg's paint, and black. */
const chairPng = () => ({
	bytes: encodePng(atlasPixels(PARTS, ['leg', LEG_PAINT])),
	mimeType: 'image/png',
});

/**
 * Gives each texel outside the parts the color of its nearest part texel, as a padding that
 * dilates the islands' edges outward gives it. A texel as near to two parts takes the one that the
 * walk reaches first.
 */
function dilated(pixels: ReturnType<typeof atlasPixels>, parts: [string, Rect][]) {
	const from = new Int32Array(TEXELS).fill(-1);
	let ring: number[] = [];
	for (let t = 0; t < TEXELS; t++)
		if (parts.some(([, rect]) => inside(t % SIDE, Math.floor(t / SIDE), rect))) {
			from[t] = t;
			ring.push(t);
		}
	while (ring.length > 0) {
		const next: number[] = [];
		for (const t of ring)
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const x = (t % SIDE) + dx;
					const y = Math.floor(t / SIDE) + dy;
					if (x < 0 || y < 0 || x >= SIDE || y >= SIDE || from[y * SIDE + x] !== -1) continue;
					from[y * SIDE + x] = from[t] ?? -1;
					next.push(y * SIDE + x);
				}
		ring = next;
	}
	for (let t = 0; t < TEXELS; t++) {
		const source = (from[t] ?? t) * 4;
		pixels.data.copyWithin(t * 4, source, source + 4);
	}
	return pixels;
}

/** Pure red, green and blue. */
const PRIMARIES = [
	[255, 0, 0, 255],
	[0, 255, 0, 255],
	[0, 0, 255, 255],
];

/** Squares of 6 texels, 2 apart, 8 to a row and 8 rows, which fill the texture as it repeats. */
const SQUARES = Array.from(
	{ length: 64 },
	(_, k): Rect => [(k % 8) * 8, Math.floor(k / 8) * 8, (k % 8) * 8 + 6, Math.floor(k / 8) * 8 + 6],
);

/**
 * A model of one mesh for each square, which reads a texture of the squares in the colors that
 * `color` gives each by its row and column, over `space`, opaque pure black by default. Its
 * sampler repeats the texture, a PNG unless `jpegQuality` asks for a JPEG. With `rim`, each
 * square's triangles lie `rim.inset` texels inside it, so they leave out the centers of its outer
 * ring of texels, which hold `rim.color`.
 */
function squares(
	rects: Rect[],
	color: (row: number, column: number) => number[],
	{
		space = [0, 0, 0, 255],
		jpegQuality,
		rim,
	}: { space?: number[]; jpegQuality?: number; rim?: { inset: number; color: number[] } } = {},
) {
	const data = new Uint8Array(TEXELS * 4);
	for (let t = 0; t < TEXELS; t++) data.set(space, t * 4);
	const doc = new Document();
	doc.createBuffer();
	const atlas = doc.createTexture('squares').setMimeType(jpegQuality ? 'image/jpeg' : 'image/png');
	const material = doc.createMaterial('squares').setBaseColorTexture(atlas);
	for (const rect of rects) {
		const [x0, y0, x1, y1] = rect;
		const value = color(y0 / 8, x0 / 8);
		for (let y = y0; y < y1; y++)
			for (let x = x0; x < x1; x++) {
				const edge = x === x0 || y === y0 || x === x1 - 1 || y === y1 - 1;
				data.set(rim && edge ? rim.color : value, (y * SIDE + x) * 4);
			}
		const d = rim?.inset ?? 0;
		const uvs = quadUvs([x0 + d, y0 + d, x1 - d, y1 - d]);
		addMesh(doc, `square-${y0 / 8}-${x0 / 8}`, quad(doc, uvs).setMaterial(material));
	}
	const image = { width: SIDE, height: SIDE, data };
	atlas.setImage(
		jpegQuality ? new Uint8Array(jpeg.encode(image, jpegQuality).data) : encodePng(image),
	);
	return doc;
}

/** Numbers from 0 to 1 that a seed fixes, so a run of random colors repeats. */
function seeded(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
}

/** Runs an asset command with the arguments, and returns its exit code and what it printed. */
async function run(command: string, ...args: string[]) {
	const code = await assets([command, ...args]);
	return {
		code,
		out: log.mock.calls.map((call) => String(call[0])).join('\n'),
		err: error.mock.calls.map((call) => String(call[0])).join('\n'),
	};
}

/** Runs `assets texture-audit` on a model with a report, and returns the run and the report. */
async function audit(path: string, ...args: string[]) {
	const report = join(scratch, `report-${Math.random().toString(36).slice(2)}.json`);
	const result = await run('texture-audit', path, '--report', report, ...args);
	const json: TextureAuditReport | undefined =
		result.code === 0 || result.code === 1 ? JSON.parse(readFileSync(report, 'utf8')) : undefined;
	log.mockClear();
	error.mockClear();
	return { ...result, json };
}

/** The meshes of each island at risk of a texture of a report, by island number. */
const atRisk = (json: TextureAuditReport | undefined, texture = 0) =>
	Object.fromEntries(
		(json?.textures[texture]?.islands ?? [])
			.filter((island) => island.atRisk)
			.map((island) => [island.island, island.meshes]),
	);

describe('assets texture-audit', () => {
	it('names the islands that black beside them puts at risk, with their distances and shares', async () => {
		const path = await writeModel('chair', chair(chairPng()));
		const { code, out, json } = await audit(path);
		expect(code).toBe(1);
		const texture = json?.textures[0];
		expect(texture).toMatchObject({
			name: 'atlas',
			mimeType: 'image/png',
			kind: 'color',
			width: SIDE,
			height: SIDE,
			levels: 7,
			readers: [{ material: 'chair', slot: 'baseColorTexture', set: 0, transform: false }],
			reach: { level: 3, texels: 12 },
			atRisk: 3,
		});
		expect(texture?.unmeasured).toBeUndefined();
		expect(texture?.gutter).toBeCloseTo(GUTTER_TEXELS / TEXELS, 12);
		expect(texture?.gutterBlack).toBeCloseTo(BLACK_TEXELS / GUTTER_TEXELS, 12);
		expect(texture?.gutterNearBlack).toBeCloseTo(BLACK_TEXELS / GUTTER_TEXELS, 12);
		expect(texture?.covered?.now).toBeCloseTo(COVERED_TEXELS / TEXELS, 12);
		expect(texture?.covered?.padded).toBeCloseTo(PADDED_TEXELS / TEXELS, 12);
		// The islands in the order of their first texels, row by row: the seat and the back in row
		// 0, the arm in row 40 and the leg in row 46. The leg's nearest black lies past the paint,
		// 16 texels away, past the 12 texels that the levels up to 3 read, so it has no seam.
		expect(json?.textures[0]?.islands).toEqual([
			{
				island: 1,
				meshes: ['seat'],
				texels: area(SEAT),
				box: { min: [0, 0], max: [29, 29] },
				nearest: { island: 2, gap: 2 },
				seam: { distance: 1, level: 0 },
				atRisk: true,
			},
			{
				island: 2,
				meshes: ['back'],
				texels: area(BACK),
				box: { min: [32, 0], max: [63, 29] },
				nearest: { island: 1, gap: 2 },
				seam: { distance: 1, level: 0 },
				atRisk: true,
			},
			{
				island: 3,
				meshes: ['arm'],
				texels: area(ARM),
				box: { min: [0, 40], max: [19, 59] },
				nearest: { island: 1, gap: 10 },
				seam: { distance: 1, level: 0 },
				atRisk: true,
			},
			{
				island: 4,
				meshes: ['leg'],
				texels: area(LEG),
				box: { min: [50, 46], max: [61, 59] },
				nearest: { island: 2, gap: 16 },
				seam: null,
				atRisk: false,
			},
		]);
		expect(json).toMatchObject({
			texturePadding: 8,
			atRisk: 3,
			pass: false,
			meshes: {
				seat: ['chair-seat'],
				back: ['chair-back'],
				arm: ['chair-arm'],
				leg: ['chair-leg'],
			},
		});
		const lines = out.split('\n');
		expect(lines[0]).toEndWith(
			'chair.glb: 1 texture, 3 islands at risk of seams, with --texture-padding 8',
		);
		expect(lines[1]).toBe(
			`  atlas (color map, PNG, 64 x 64, 7 mip levels; chair baseColorTexture, set 0): 4 islands; 40.723% of its texels between islands, 52.698% of them pure black and 52.698% near black; 72.510% covered by the islands' colors, 91.113% after --texture-padding 8; 0.000% of its island texels dark; 3 islands at risk through mip level 3`,
		);
		expect(lines.slice(2, 5)).toEqual([
			'    island 1 of seat (chair-seat): 900 texels; u 0 to 0.4688, v 0 to 0.4688; other color 1 texel away, from mip level 0; island 2 2 texels apart',
			'    island 2 of back (chair-back): 960 texels; u 0.5 to 1, v 0 to 0.4688; other color 1 texel away, from mip level 0; island 1 2 texels apart',
			'    island 3 of arm (chair-arm): 400 texels; u 0 to 0.3125, v 0.625 to 0.9375; other color 1 texel away, from mip level 0; island 1 10 texels apart',
		]);
		expect(lines[5]).toBe(
			'    closest islands: 1 and 2, 2 texels apart; 3 and 1, 10 texels apart; 4 and 2, 16 texels apart',
		);
	});

	it('checks the mip levels that the padding keeps a texel wide', async () => {
		const path = await writeModel('chair-reach', chair(chairPng()));
		// A ring of 16 texels stays a texel wide down to level 4, whose samples read the black
		// past the leg's paint.
		const wide = await audit(path, '--texture-padding', '16');
		expect(wide.json?.textures[0]?.reach).toEqual({ level: 4, texels: 24 });
		expect(atRisk(wide.json)).toEqual({ 1: ['seat'], 2: ['back'], 3: ['arm'], 4: ['leg'] });
		// A ring of 15 stays a texel wide down to level 3 only.
		const narrow = await audit(path, '--texture-padding', '15');
		expect(narrow.json?.textures[0]?.reach).toEqual({ level: 3, texels: 12 });
		expect(atRisk(narrow.json)).toEqual({ 1: ['seat'], 2: ['back'], 3: ['arm'] });
		expect([1, 2, 3, 4, 7, 8, 15, 16].map((padding) => auditReach(padding, 7).level)).toEqual([
			0, 1, 1, 2, 2, 3, 3, 4,
		]);
		expect([0, 1, 2, 3, 4, 5].map((level) => auditReach(2 ** level, 7).texels)).toEqual([
			1, 3, 6, 12, 24, 48,
		]);
		expect(auditReach(16, 2)).toEqual({ level: 1, texels: 3 });
		expect([1, 2, 3, 4, 6, 7, 12, 13, 24, 25].map(firstLevel)).toEqual([
			0, 1, 1, 2, 2, 3, 3, 4, 4, 5,
		]);
		// A post of the leg's color on a texture of that color, with one black square of 8 texels,
		// the square of level 3 at columns and rows 32 to 39 of rows 48 to 55. The black's nearest
		// texel lies 12 texels from a post from column 51, the farthest that level 3 reads, and 13
		// from a post a texel to the right, past level 3.
		const post = async (
			column: number,
			bytes?: (pixels: ReturnType<typeof atlasPixels>) => Promise<Uint8Array>,
			paintFrom = 40,
		) => {
			const pixels = atlasPixels([], undefined, COLORS.leg as number[]);
			for (let y = 48; y < 56; y++)
				for (let x = 32; x < paintFrom; x++) pixels.data.set([0, 0, 0, 255], (y * SIDE + x) * 4);
			const doc = new Document();
			doc.createBuffer();
			const image = bytes ? await bytes(pixels) : encodePng(pixels);
			const atlas = doc
				.createTexture('post')
				.setImage(image)
				.setMimeType(bytes ? 'image/ktx2' : 'image/png');
			const material = doc.createMaterial('post').setBaseColorTexture(atlas);
			clamped(material.getBaseColorTextureInfo());
			addMesh(doc, 'post', quad(doc, quadUvs([column, 40, column + 8, 64])).setMaterial(material));
			const name = `post-${column}-${paintFrom}-${bytes ? 'ktx2' : 'png'}`;
			return (await audit(await writeModel(name, doc))).json?.textures[0];
		};
		expect((await post(51))?.islands[0]).toMatchObject({
			seam: { distance: 12, level: 3 },
			atRisk: true,
		});
		expect((await post(52))?.islands[0]).toMatchObject({ seam: null, atRisk: false });
		// Paint of the post's color over the square's nearest column leaves the square's mean
		// dark, which level 3 blends into the post all the same.
		const painted = await post(51, undefined, 39);
		expect(painted?.islands[0]).toMatchObject({ seam: { distance: 12, level: 3 }, atRisk: true });
		// A KTX2 file of one level has no level past the top to check, so black 12 texels out is
		// past its reach.
		const single = await post(51, (pixels) => encodePixels(pixels, 'color', 'uastc', false));
		expect(single).toMatchObject({ levels: 1, reach: { level: 0, texels: 1 } });
		expect(single?.islands[0]).toMatchObject({ seam: null, atRisk: false });
	});

	it('counts a texel that two islands touch but neither covers as the space between them', async () => {
		// The seat's quad ends a third of the way into column 30, and the back's starts past its
		// middle, so the center of column 30 lies in neither. Its author painted it in the seat's
		// color, but it is still one texel between the two islands, as the padding counts it.
		const doc = new Document();
		doc.createBuffer();
		const pixels = atlasPixels([
			['seat', [0, 0, 31, 30]],
			['back', [31, 0, 64, 30]],
		]);
		const atlas = doc.createTexture('tight').setImage(encodePng(pixels)).setMimeType('image/png');
		const material = doc.createMaterial('tight').setBaseColorTexture(atlas);
		clamped(material.getBaseColorTextureInfo());
		const seat: Rect = [0, 0, 30.3, 30];
		const back: Rect = [30.7, 0, 64, 30];
		addMesh(doc, 'seat', quad(doc, quadUvs(seat)).setMaterial(material));
		addMesh(doc, 'back', quad(doc, quadUvs(back)).setMaterial(material));
		const { code, json } = await audit(await writeModel('tight', doc));
		expect(code).toBe(1);
		// The space between the islands is column 30 of the first 30 rows, in the seat's color, and
		// the 34 rows below them, all black.
		expect(json?.textures[0]?.gutterBlack).toBeCloseTo((34 * SIDE) / (34 * SIDE + 30), 12);
		expect(
			json?.textures[0]?.islands.map(({ meshes, texels, nearest, seam, atRisk }) => ({
				meshes,
				texels,
				nearest,
				seam,
				atRisk,
			})),
		).toEqual([
			{
				meshes: ['seat'],
				texels: 900,
				nearest: { island: 2, gap: 1 },
				seam: { distance: 1, level: 0 },
				atRisk: true,
			},
			{
				meshes: ['back'],
				texels: 990,
				nearest: { island: 1, gap: 1 },
				seam: { distance: 1, level: 0 },
				atRisk: true,
			},
		]);
	});

	it('names an island after a mesh whose thin triangles beside it cover no texel center', async () => {
		// The trim's quad runs down the seat's right edge, two fifths of a texel wide, so it
		// touches column 30 and covers none of its centers. Its texels stay space between the
		// islands, and its middles lie one texel from the seat.
		const doc = chair(chairPng());
		const material = doc.getRoot().listMaterials()[0] ?? null;
		addMesh(doc, 'trim', quad(doc, quadUvs([30, 0, 30.4, 30])).setMaterial(material));
		const { json } = await audit(await writeModel('chair-trim', doc));
		const texture = json?.textures[0];
		expect(texture?.islands.map((island) => island.meshes)).toEqual([
			['seat', 'trim'],
			['back'],
			['arm'],
			['leg'],
		]);
		expect(json?.meshes.trim).toEqual(['chair-trim']);
		expect(texture?.gutter).toBeCloseTo(GUTTER_TEXELS / TEXELS, 12);
		expect(texture?.gutterBlack).toBeCloseTo(BLACK_TEXELS / GUTTER_TEXELS, 12);
	});

	it('measures across the border of a texture whose sampler repeats it', async () => {
		/** The islands of an atlas of parts whose sampler wraps as given, each part a mesh. */
		async function wrappedIslands(
			name: string,
			parts: [string, Rect][],
			wrap: WrapMode,
			paint?: [string, Rect],
		) {
			const doc = new Document();
			doc.createBuffer();
			const pixels = atlasPixels(parts, paint);
			const atlas = doc.createTexture(name).setImage(encodePng(pixels)).setMimeType('image/png');
			const material = doc.createMaterial(name).setBaseColorTexture(atlas);
			material.getBaseColorTextureInfo()?.setWrapS(wrap).setWrapT(wrap);
			for (const [part, rect] of parts)
				addMesh(doc, part, quad(doc, quadUvs(rect)).setMaterial(material));
			return (await audit(await writeModel(name, doc))).json?.textures[0]?.islands;
		}
		const left: Rect = [0, 0, 10, 10];
		/** The nearest other island of each of two islands, at a texture's left and right edges. */
		const edges = async (name: string, right: Rect, wrap: WrapMode) =>
			(
				await wrappedIslands(
					name,
					[
						['seat', left],
						['back', right],
					],
					wrap,
				)
			)?.map((island) => island.nearest?.gap);
		/** The nearest black of an island at the left edge, with black along the right edge alone. */
		const blackBeyond = async (name: string, wrap: WrapMode) =>
			(await wrappedIslands(name, [['seat', left]], wrap, ['seat', [0, 0, 62, 64]]))?.[0]?.seam;
		// Around the border, column 61 steps to 62, 63 and then 0: two texels lie between.
		expect(await edges('repeat', [54, 0, 62, 10], REPEAT)).toEqual([2, 2]);
		// Inside the texture, columns 10 to 53 lie between. A mirrored sampler reads the border
		// texel again past the border, so it crosses nothing either.
		expect(await edges('clamp', [54, 0, 62, 10], CLAMP_TO_EDGE)).toEqual([44, 44]);
		expect(await edges('mirror', [54, 0, 62, 10], MIRRORED_REPEAT)).toEqual([44, 44]);
		// Islands that touch across the border stay two, with no texel between them.
		expect(await edges('touch', [54, 0, 64, 10], REPEAT)).toEqual([0, 0]);
		// Black in columns 62 and 63 lies one texel from column 0 around the border. Inside the
		// texture it lies 53 texels from column 9, past the audit's reach, so it is no seam there.
		expect(await blackBeyond('black-repeat', REPEAT)).toEqual({ distance: 1, level: 0 });
		expect(await blackBeyond('black-clamp', CLAMP_TO_EDGE)).toBeNull();
	});

	/**
	 * Checks that a padded chair has no black between its islands, and no island at risk through
	 * the levels that its ring keeps a texel wide.
	 */
	async function expectPadded(path: string, ring = 8) {
		const after = await audit(path, '--texture-padding', String(ring));
		expect(after.code).toBe(0);
		expect(after.out).toContain('no island at risk of seams');
		expect(after.json).toMatchObject({ atRisk: 0, pass: true });
		const texture = after.json?.textures[0];
		expect(texture?.unmeasured).toBeUndefined();
		expect(texture?.islands.map((island) => [island.texels, island.nearest, island.seam])).toEqual([
			[area(SEAT), { island: 2, gap: 2 }, null],
			[area(BACK), { island: 1, gap: 2 }, null],
			[area(ARM), { island: 1, gap: 10 }, null],
			[area(LEG), { island: 2, gap: 16 }, null],
		]);
		expect(texture?.gutterBlack).toBe(0);
		expect(texture?.covered?.now).toBe(texture?.covered?.padded ?? 0);
		return texture;
	}

	/**
	 * Checks that an unpadded chair whose encode was lossy has the seat, the back and the arm at
	 * risk, with black beside each. The encode lifts part of the black off 0, but leaves it near
	 * black, and the padding would cover more of the texture. A lossy file's blocks hold the
	 * texels that the audit judges together, so how many more depends on the codec.
	 */
	async function expectBare(path: string) {
		const before = await audit(path);
		expect(before.code).toBe(1);
		const texture = before.json?.textures[0];
		expect(texture?.unmeasured).toBeUndefined();
		expect(texture).toMatchObject({ width: SIDE, height: SIDE, levels: 7 });
		expect(texture?.gutterNearBlack).toBeCloseTo(BLACK_TEXELS / GUTTER_TEXELS, 12);
		expect(atRisk(before.json)).toEqual({ 1: ['seat'], 2: ['back'], 3: ['arm'] });
		expect(texture?.islands.map((island) => [island.texels, island.nearest, island.seam])).toEqual([
			[area(SEAT), { island: 2, gap: 2 }, { distance: 1, level: 0 }],
			[area(BACK), { island: 1, gap: 2 }, { distance: 1, level: 0 }],
			[area(ARM), { island: 1, gap: 10 }, { distance: 1, level: 0 }],
			[area(LEG), { island: 2, gap: 16 }, null],
		]);
		expect(texture?.covered?.now ?? 1).toBeLessThan(texture?.covered?.padded ?? 0);
		return texture;
	}

	/**
	 * Pads a model's one image with `assets pad`, and checks that the pad's report gives the
	 * audit's figures for the image before its fill, and that the pad writes the image again when
	 * the audit says the padding would raise its covered share. Returns the padded model's path,
	 * and whether the pad wrote the image again.
	 */
	async function padAgrees(input: string) {
		const texture = (await audit(input)).json?.textures[0];
		const output = join(dirname(input), 'padded', basename(input));
		const report = `${output}.json`;
		expect((await run('pad', input, output, '--report', report)).code).toBe(0);
		log.mockClear();
		error.mockClear();
		const pad: { models: { images: PadImageRecord[] }[] } = JSON.parse(
			readFileSync(report, 'utf8'),
		);
		const image = pad.models[0]?.images[0];
		expect(image?.gutter).toBe(texture?.gutter ?? -1);
		expect(image?.gutterBlack?.before).toBe(texture?.gutterBlack ?? -1);
		expect(image?.gutterNearBlack?.before).toBe(texture?.gutterNearBlack ?? -1);
		if ((texture?.covered?.padded ?? 0) > (texture?.covered?.now ?? 0))
			expect(image?.padded).toBe(true);
		return { output, padded: image?.padded };
	}

	it('reads the KTX2 files of assets optimize, and finds nothing at risk once it pads them', async () => {
		const path = await writeModel('chair-source', chair(chairPng()));
		// Each image padded with a ring has nothing at risk through the levels that its ring keeps
		// a texel wide. Whether `assets pad`, with its ring of 8, writes each image again: it keeps
		// an image that the tool padded with a ring as wide. It writes one padded with a narrower
		// ring again, though no black lies in it, since its ring copies the islands' edges where
		// the narrower pad left averages of farther islands.
		const runs = [
			{ folder: 'etc1s-bare', args: ['--texture-padding', '0'], ring: 0, repad: true },
			{
				folder: 'uastc-bare',
				args: ['--texture-padding', '0', '--texture-quality', 'high'],
				ring: 0,
				repad: true,
			},
			{ folder: 'etc1s-8', args: [], ring: 8, repad: false },
			{ folder: 'uastc-8', args: ['--texture-quality', 'high'], ring: 8, repad: false },
			{ folder: 'etc1s-1', args: ['--texture-padding', '1'], ring: 1, repad: true },
			{ folder: 'etc1s-2', args: ['--texture-padding', '2'], ring: 2, repad: true },
		];
		for (const { folder, args, ring, repad } of runs) {
			const out = join(scratch, folder);
			expect((await run('optimize', path, out, ...args)).code).toBe(0);
			log.mockClear();
			error.mockClear();
			expect(readdirSync(join(out, 'textures')).every((file) => file.endsWith('.ktx2'))).toBe(true);
			const model = join(out, 'chair-source.glb');
			const texture = await (ring > 0 ? expectPadded(model, ring) : expectBare(model));
			expect(texture?.mimeType).toBe('image/ktx2');
			expect((await padAgrees(model)).padded).toBe(repad);
		}
	});

	it('reads no rise of the covered share in a real model that assets optimize padded', async () => {
		// The Knight of the sample content holds one color map of 1,024 texels. The optimizer pads
		// it with its ring of 8 and marks it, so the pad keeps it, and the audit agrees.
		const out = join(scratch, 'knight');
		const knight = samplePath('sources/characters/kaykit-knight/Knight.glb');
		expect((await run('optimize', knight, out)).code).toBe(0);
		log.mockClear();
		error.mockClear();
		const model = join(out, 'Knight.glb');
		const { code, json } = await audit(model);
		expect([code, json?.atRisk]).toEqual([0, 0]);
		const texture = json?.textures[0];
		expect(texture?.mimeType).toBe('image/ktx2');
		expect(texture?.covered?.padded).toBe(texture?.covered?.now ?? -1);
		expect((await padAgrees(model)).padded).toBe(false);
	});

	it(
		'fills a real model with the dark limit of the codec that the optimizer writes',
		async () => {
			// SheenChair's occlusion page encodes as ETC1S, whose dark limit is 40. A fill with the PNG
			// limit leaves islands at risk on it. ToyCar's maps include a UASTC normal map.
			for (const [folder, name] of [
				['sources/khronos/SheenChair/glTF-Binary', 'SheenChair.glb'],
				['sources/khronos/ToyCar/glTF-Binary', 'ToyCar.glb'],
			] as const) {
				const out = join(scratch, name.replace('.glb', '').toLowerCase());
				expect((await run('optimize', samplePath(`${folder}/${name}`), out)).code).toBe(0);
				log.mockClear();
				error.mockClear();
				const { code, json } = await audit(join(out, name));
				expect([name, json?.atRisk]).toEqual([name, 0]);
				expect(code).toBe(0);
			}
		},
		scaledBudget(180_000),
	);

	it('finds nothing at risk in the PNG and JPEG files that assets pad writes', async () => {
		const pngPath = await writeModel('chair-png', chair(chairPng()));
		const jpegPath = await writeModel(
			'chair-jpeg',
			chair({
				bytes: new Uint8Array(jpeg.encode(atlasPixels(PARTS, ['leg', LEG_PAINT]), 95).data),
				mimeType: 'image/jpeg',
			}),
		);
		// The JPEG's encode leaves its black near black, which the fill of a lossy file replaces.
		expect((await expectBare(jpegPath))?.mimeType).toBe('image/jpeg');
		for (const input of [pngPath, jpegPath]) {
			const { output } = await padAgrees(input);
			await expectPadded(output);
			// The pad's own output needs no second pad.
			expect((await padAgrees(output)).padded).toBe(false);
		}
	});

	it('finds nothing at risk in a normal map that assets pad filled with normals unlike its islands', async () => {
		// The columns of each island lean far to one side and then the other, and point out by the
		// same amount. The fill gives a gutter texel the renormalized mean of the normals beside
		// it, which points out much more than any of them. Only the audit's own fill of the
		// output tells that blue from a stray color.
		const lean = [
			[253, 128, 153, 255],
			[2, 128, 153, 255],
		];
		const data = new Uint8Array(TEXELS * 4);
		for (let t = 0; t < TEXELS; t++) data[t * 4 + 3] = 255;
		const doc = new Document();
		doc.createBuffer();
		const atlas = doc.createTexture('weave').setMimeType('image/png');
		const material = doc.createMaterial('weave').setNormalTexture(atlas);
		clamped(material.getNormalTextureInfo());
		for (const [name, rect] of PARTS) {
			const [x0, y0, x1, y1] = rect;
			for (let y = y0; y < y1; y++)
				for (let x = x0; x < x1; x++) data.set(lean[x % 2] as number[], (y * SIDE + x) * 4);
			addMesh(doc, name, quad(doc, quadUvs(rect)).setMaterial(material));
		}
		atlas.setImage(encodePng({ width: SIDE, height: SIDE, data }));
		const { output, padded } = await padAgrees(await writeModel('weave', doc));
		expect(padded).toBe(true);
		const image = (await (await glTFIO()).read(output)).getRoot().listTextures()[0]?.getImage();
		const filled = decodePngRgba(image ?? new Uint8Array(), 'weave');
		let blue = 0;
		for (let t = 0; t < TEXELS; t++)
			if (!PARTS.some(([, rect]) => inside(t % SIDE, Math.floor(t / SIDE), rect)))
				blue = Math.max(blue, filled.data[t * 4 + 2] ?? 0);
		expect(blue).toBe(255);
		const { code, json } = await audit(output);
		expect(json?.textures[0]?.islands).toHaveLength(4);
		expect(json).toMatchObject({ atRisk: 0, pass: true });
		expect(code).toBe(0);
	});

	it('takes the islands of every slot that reads a texture, each through its own set and transform', async () => {
		const doc = new Document();
		doc.createBuffer();
		const transforms = doc.createExtension(KHRTextureTransform);
		const atlas = doc
			.createTexture('shared')
			.setImage(
				encodePng(
					atlasPixels([
						['first', SEAT],
						['second', [40, 40, 56, 56]],
					]),
				),
			)
			.setMimeType('image/png');
		const first = doc.createMaterial('first').setBaseColorTexture(atlas);
		const second = doc.createMaterial('second').setEmissiveTexture(atlas);
		clamped(first.getBaseColorTextureInfo());
		clamped(second.getEmissiveTextureInfo());
		// The second material reads its second set, a unit square, through a transform that turns
		// it a quarter, shrinks it to 16 texels a side and moves it to column and row 40. The
		// transform would carry its first set onto the first island, and without the transform
		// that set lies off the texture, so a name read from the first set would fall on the wrong
		// island or on none.
		second
			.getEmissiveTextureInfo()
			?.setTexCoord(1)
			.setExtension(
				'KHR_texture_transform',
				transforms
					.createTransform()
					.setRotation(Math.PI / 2)
					.setScale([16 / SIDE, 16 / SIDE])
					.setOffset([40 / SIDE, 56 / SIDE]),
			);
		addMesh(doc, 'first', quad(doc, quadUvs(SEAT)).setMaterial(first));
		addMesh(
			doc,
			'second',
			quad(doc, [2, -1, 2.5, -1, 2, -1.5, 2.5, -1.5], [0, 1, 1, 1, 0, 0, 1, 0]).setMaterial(second),
		);
		const { code, json } = await audit(await writeModel('shared', doc));
		expect(code).toBe(1);
		expect(json?.textures).toHaveLength(1);
		expect(json?.textures[0]?.readers).toEqual([
			{ material: 'first', slot: 'baseColorTexture', set: 0, transform: false },
			{ material: 'second', slot: 'emissiveTexture', set: 1, transform: true },
		]);
		// The seat's island ends at column and row 29, and the second's starts at 40: eleven
		// steps on each axis, so ten texels lie between them.
		expect(
			json?.textures[0]?.islands.map(({ meshes, texels, box, nearest }) => ({
				meshes,
				texels,
				box,
				nearest,
			})),
		).toEqual([
			{
				meshes: ['first'],
				texels: 900,
				box: { min: [0, 0], max: [29, 29] },
				nearest: { island: 2, gap: 10 },
			},
			{
				meshes: ['second'],
				texels: 256,
				box: { min: [40, 40], max: [55, 55] },
				nearest: { island: 1, gap: 10 },
			},
		]);
		expect(atRisk(json)).toEqual({ 1: ['first'], 2: ['second'] });
	});

	it('leaves black beside a dark island alone, since the fill would keep it dark', async () => {
		const doc = new Document();
		doc.createBuffer();
		const atlas = doc
			.createTexture('tyre')
			.setImage(encodePng(atlasPixels([['tyre', SEAT]])))
			.setMimeType('image/png');
		const material = doc.createMaterial('tyre').setBaseColorTexture(atlas);
		addMesh(doc, 'tyre', quad(doc, quadUvs(SEAT)).setMaterial(material));
		const { code, json } = await audit(await writeModel('tyre', doc));
		expect(code).toBe(0);
		const texture = json?.textures[0];
		expect(texture?.gutterBlack).toBe(1);
		expect(texture?.islands).toEqual([
			{
				island: 1,
				meshes: ['tyre'],
				texels: area(SEAT),
				box: { min: [0, 0], max: [29, 29] },
				nearest: null,
				seam: null,
				atRisk: false,
			},
		]);
		expect(texture?.covered?.now).toBe(texture?.covered?.padded ?? 0);
	});

	it('names the bright island beside a dark one, and not the dark one, over the same black', async () => {
		// The fill turns the black between the two islands toward the seat's color past the
		// middle, and that black lies within the tyre's reach. The tyre's own edge is dark, so the
		// black next to it shows no seam.
		const doc = new Document();
		doc.createBuffer();
		const parts: [string, Rect][] = [
			['tyre', SEAT],
			['seat', [40, 0, 64, 30]],
		];
		const atlas = doc
			.createTexture('pair')
			.setImage(encodePng(atlasPixels(parts)))
			.setMimeType('image/png');
		const material = doc.createMaterial('pair').setBaseColorTexture(atlas);
		clamped(material.getBaseColorTextureInfo());
		for (const [name, rect] of parts)
			addMesh(doc, name, quad(doc, quadUvs(rect)).setMaterial(material));
		const { code, json } = await audit(await writeModel('pair', doc));
		expect(code).toBe(1);
		expect(json?.textures[0]?.islands).toEqual([
			{
				island: 1,
				meshes: ['tyre'],
				texels: area(SEAT),
				box: { min: [0, 0], max: [29, 29] },
				nearest: { island: 2, gap: 10 },
				seam: null,
				atRisk: false,
			},
			{
				island: 2,
				meshes: ['seat'],
				texels: 24 * 30,
				box: { min: [40, 0], max: [63, 29] },
				nearest: { island: 1, gap: 10 },
				seam: { distance: 1, level: 0 },
				atRisk: true,
			},
		]);
	});

	it("passes a gutter that another tool padded by copying the islands' edges", async () => {
		// Each texel between the islands takes the color of its nearest island texel, as a
		// dilation pads. Where two islands' copies meet, the fill would average them instead, but
		// both colors are the islands' own. The PNG keeps the copies as they are, and the ETC1S
		// file moves them by its block error.
		const pixels = dilated(atlasPixels(PARTS), PARTS);
		const files = [
			{ name: 'png', bytes: encodePng(pixels), mimeType: 'image/png' },
			{
				name: 'etc1s',
				bytes: await encodePixels(pixels, 'color', 'etc1s'),
				mimeType: 'image/ktx2',
			},
		];
		for (const { name, bytes, mimeType } of files) {
			const { code, json } = await audit(
				await writeModel(`chair-dilated-${name}`, chair({ bytes, mimeType })),
			);
			expect(code).toBe(0);
			expect(json).toMatchObject({ atRisk: 0, pass: true });
			const texture = json?.textures[0];
			expect(texture?.covered?.now).toBe(texture?.covered?.padded ?? 0);
		}
	});

	it('names the islands beside a gutter of another color, as beside black', async () => {
		// A magenta gutter shows on every island's edge as black would. None of it is black, and
		// the padding would cover the whole ring.
		const path = await writeModel(
			'chair-magenta',
			chair({
				bytes: encodePng(atlasPixels(PARTS, undefined, [255, 0, 255, 255])),
				mimeType: 'image/png',
			}),
		);
		const { code, json } = await audit(path);
		expect(code).toBe(1);
		expect(atRisk(json)).toEqual({ 1: ['seat'], 2: ['back'], 3: ['arm'], 4: ['leg'] });
		const texture = json?.textures[0];
		expect(texture?.gutterBlack).toBe(0);
		expect(texture?.covered?.now).toBeCloseTo(ISLAND_TEXELS / TEXELS, 12);
		expect(texture?.covered?.padded).toBeCloseTo(PADDED_TEXELS / TEXELS, 12);
	});

	it('names the islands of a data map over a black gutter', async () => {
		const doc = chair(chairPng());
		const material = doc.getRoot().listMaterials()[0];
		const atlas = material?.getBaseColorTexture() ?? null;
		material?.setBaseColorTexture(null).setOcclusionTexture(atlas);
		clamped(material?.getOcclusionTextureInfo() ?? null);
		const { code, json } = await audit(await writeModel('chair-occlusion', doc));
		expect(code).toBe(1);
		expect(json?.textures[0]).toMatchObject({
			kind: 'data',
			readers: [{ material: 'chair', slot: 'occlusionTexture', set: 0, transform: false }],
		});
		expect(atRisk(json)).toEqual({ 1: ['seat'], 2: ['back'], 3: ['arm'] });
	});

	it('names the islands of pure red, green and blue over black, and over white', async () => {
		// Each channel of the black and of the white lies within the islands' own, but the one is
		// darker and the other brighter than all of them, which no blend of their colors is.
		for (const space of [
			[0, 0, 0, 255],
			[255, 255, 255, 255],
		]) {
			const doc = squares(SQUARES, (row, column) => PRIMARIES[(row + column) % 3] as number[], {
				space,
			});
			const { code, json } = await audit(await writeModel(`primaries-${space[0]}`, doc));
			expect(code).toBe(1);
			expect(json).toMatchObject({ atRisk: 64 });
		}
	});

	it('finds nothing at risk in an atlas of far colors that assets optimize padded', async () => {
		// Each square's color lies far from its neighbors'. The codecs move the blocks where two
		// squares' rings meet the most.
		const palette = [
			...PRIMARIES,
			[255, 255, 0, 255],
			[0, 255, 255, 255],
			[255, 0, 255, 255],
			[0, 0, 0, 255],
			[255, 255, 255, 255],
		];
		const doc = squares(
			SQUARES,
			(row, column) => palette[(row * 3 + column) % palette.length] as number[],
		);
		const path = await writeModel('far-colors', doc);
		for (const args of [[], ['--texture-quality', 'high']]) {
			const out = join(scratch, `far-colors-${args.length}`);
			expect((await run('optimize', path, out, ...args)).code).toBe(0);
			log.mockClear();
			error.mockClear();
			const { code, json } = await audit(join(out, 'far-colors.glb'));
			expect(json?.textures[0]?.islands).toHaveLength(64);
			expect(code).toBe(0);
			expect(json).toMatchObject({ atRisk: 0, pass: true });
		}
	});

	it("counts near black up to the format's dark limit, in the reports of both commands", async () => {
		// A gutter of 20 of 255 lies above the dark limit of a PNG and within that of a JPEG.
		const pixels = atlasPixels(PARTS, ['leg', LEG_PAINT], [20, 20, 20, 255]);
		const png = await writeModel(
			'gray-png',
			chair({ bytes: encodePng(pixels), mimeType: 'image/png' }),
		);
		const jpg = await writeModel(
			'gray-jpeg',
			chair({ bytes: new Uint8Array(jpeg.encode(pixels, 95).data), mimeType: 'image/jpeg' }),
		);
		expect((await audit(png)).json?.textures[0]?.gutterNearBlack).toBe(0);
		await padAgrees(png);
		expect((await audit(jpg)).json?.textures[0]?.gutterNearBlack).toBeGreaterThan(
			(0.9 * BLACK_TEXELS) / GUTTER_TEXELS,
		);
		await padAgrees(jpg);
	});

	it('names bright squares over black and no dark ones, in each format, and none once padded', async () => {
		// Random squares over black. A dark square's channels lie at most its format's dark limit,
		// so the fill keeps the black beside it, and the audit, whose noise is at least that limit,
		// names nothing. A bright square's sum of red, green and blue lies more than twice the
		// widened sum above black, so the audit names every one until assets pad fills the space.
		const random = seeded(452);
		const formats: [ImageFormat, string[]][] = [
			['png', []],
			['jpeg', []],
			['etc1s', ['--texture-padding', '0']],
			['uastc', ['--texture-padding', '0', '--texture-quality', 'high']],
		];
		for (const [format, args] of formats) {
			const darkest = DARK_LIMIT[format];
			const brightest = 6 * ENCODE_NOISE[format];
			const dark = () => [0, 1, 2].map(() => Math.floor(random() * (darkest + 1)));
			const bright = () => {
				for (;;) {
					const color = [0, 1, 2].map(() => Math.floor(random() * 256));
					if (color.reduce((sum, v) => sum + v, 0) > brightest) return color;
				}
			};
			for (const [shade, pick, before] of [
				['dark', dark, 0],
				['bright', bright, SQUARES.length],
			] as const) {
				const colors = SQUARES.map(() => [...pick(), 255]);
				const doc = squares(SQUARES, (row, column) => colors[row * 8 + column] as number[], {
					jpegQuality: format === 'jpeg' ? 95 : undefined,
				});
				let path = await writeModel(`random-${shade}-${format}`, doc);
				if (args.length > 0) {
					const out = join(scratch, `random-${shade}-${format}`);
					expect((await run('optimize', path, out, ...args)).code).toBe(0);
					log.mockClear();
					error.mockClear();
					path = join(out, basename(path));
				}
				const audited = await audit(path);
				expect(audited.json?.textures[0]?.mimeType).toBe(
					format === 'png' ? 'image/png' : format === 'jpeg' ? 'image/jpeg' : 'image/ktx2',
				);
				expect([format, shade, audited.json?.atRisk]).toEqual([format, shade, before]);
				const { output } = await padAgrees(path);
				const padded = await audit(output);
				expect([format, shade, padded.json?.atRisk, padded.code]).toEqual([format, shade, 0, 0]);
			}
		}
	});

	it("gives a lossy file's near-black rim its island's color, in the pad, the optimizer and the audit", async () => {
		// Each square's triangles leave out the centers of its outer ring of texels, which hold a
		// gray above a PNG's dark limit and within a lossy format's. In a JPEG or KTX2 file the gray
		// counts as dark: the fill gives the ring the square's color, and so does the audit's own
		// fill, so the black beyond puts every square at risk until a pad fills it.
		const gray = DARK_LIMIT.png + 4;
		const rimmed = (jpegQuality?: number) =>
			squares(SQUARES, () => [180, 180, 180, 255], {
				jpegQuality,
				rim: { inset: 0.6, color: [gray, gray, gray, 255] },
			});
		const jpegPath = await writeModel('rim-jpeg', rimmed(100));
		const pngPath = await writeModel('rim-png', rimmed());
		const sources: [string, string][] = [['jpeg', jpegPath]];
		for (const [codec, args] of [
			['etc1s', []],
			['uastc', ['--texture-quality', 'high']],
		] as const) {
			const out = join(scratch, `rim-${codec}`);
			expect((await run('optimize', pngPath, out, '--texture-padding', '0', ...args)).code).toBe(0);
			log.mockClear();
			error.mockClear();
			sources.push([codec, join(out, 'rim-png.glb')]);
		}
		for (const [name, path] of sources) {
			expect([name, (await audit(path)).json?.atRisk]).toEqual([name, SQUARES.length]);
			const { output } = await padAgrees(path);
			expect([name, (await audit(output)).json?.atRisk]).toEqual([name, 0]);
		}
		// The optimizer pads the JPEG as it encodes it.
		const out = join(scratch, 'rim-optimized');
		expect((await run('optimize', jpegPath, out)).code).toBe(0);
		log.mockClear();
		error.mockClear();
		expect((await audit(join(out, 'rim-jpeg.glb'))).json?.atRisk).toBe(0);
	});

	it('counts fully transparent black, whose color filtering still blends into an island', async () => {
		const doc = new Document();
		doc.createBuffer();
		const atlas = doc
			.createTexture('cut-out')
			.setImage(encodePng(atlasPixels([['seat', SEAT]], undefined, [0, 0, 0, 0])))
			.setMimeType('image/png');
		const material = doc.createMaterial('cut-out').setBaseColorTexture(atlas);
		clamped(material.getBaseColorTextureInfo());
		addMesh(doc, 'seat', quad(doc, quadUvs(SEAT)).setMaterial(material));
		const { code, json } = await audit(await writeModel('cut-out', doc));
		expect(code).toBe(1);
		const texture = json?.textures[0];
		expect(texture?.gutterBlack).toBe(1);
		expect(texture?.islands).toEqual([
			{
				island: 1,
				meshes: ['seat'],
				texels: area(SEAT),
				box: { min: [0, 0], max: [29, 29] },
				nearest: null,
				seam: { distance: 1, level: 0 },
				atRisk: true,
			},
		]);
	});

	it('gives the islands of an image that it cannot decode, and fails since it cannot check them', async () => {
		const path = await writeModel(
			'chair-webp',
			chair({ bytes: webpHeader(SIDE, SIDE, 'lossless'), mimeType: 'image/webp' }),
		);
		const { code, out, json } = await audit(path);
		// The islands' distances come from the size in the image's header. Without its pixels the
		// audit cannot say whether an island is at risk, so the texture fails it.
		expect(code).toBe(1);
		expect(json).toMatchObject({ atRisk: 0, unread: 1, pass: false });
		const texture = json?.textures[0];
		expect(texture).toMatchObject({
			mimeType: 'image/webp',
			width: SIDE,
			height: SIDE,
			levels: 7,
			unmeasured: 'the tool reads PNG, JPEG and Basis Universal KTX2 images, not image/webp',
			gutterBlack: null,
			covered: null,
			atRisk: 0,
			unread: true,
		});
		expect(texture?.gutter).toBeCloseTo(GUTTER_TEXELS / TEXELS, 12);
		expect(texture?.islands.map((island) => [island.meshes, island.nearest, island.seam])).toEqual([
			[['seat'], { island: 2, gap: 2 }, null],
			[['back'], { island: 1, gap: 2 }, null],
			[['arm'], { island: 1, gap: 10 }, null],
			[['leg'], { island: 2, gap: 16 }, null],
		]);
		expect(out.split('\n')[0]).toEndWith(
			'chair-webp.glb: 1 texture (1 not read), no island at risk of seams, with --texture-padding 8',
		);
		expect(out).toContain(
			'pixels not read, since the tool reads PNG, JPEG and Basis Universal KTX2 images, not image/webp',
		);
		expect(out).toContain('closest islands: 1 and 2, 2 texels apart');
	});

	it('reads a model that requires KHR_meshopt_compression as it reads its EXT copy', async () => {
		const doc = chair(chairPng());
		doc.createExtension(EXTMeshoptCompression).setRequired(true);
		const { older, newer } = writeMeshoptCopies(
			await (await glTFIO()).writeBinary(doc),
			join(scratch, 'chair-meshopt'),
		);
		const ext = await audit(older);
		const khr = await audit(newer);
		expect(khr.code).toBe(1);
		expect(khr.code).toBe(ext.code);
		expect({ ...khr.json, model: '' }).toEqual({ ...ext.json, model: '' });
		expect(atRisk(khr.json)).toEqual({ 1: ['seat'], 2: ['back'], 3: ['arm'] });
	});

	it('lists a texture that no triangle reads', async () => {
		const doc = chair(chairPng());
		doc
			.createTexture('spare')
			.setImage(encodePng(atlasPixels([])))
			.setMimeType('image/png');
		doc.createMaterial('spare').setOcclusionTexture(doc.getRoot().listTextures()[1] ?? null);
		const { json, out } = await audit(await writeModel('chair-spare', doc));
		expect(json?.textures[1]).toMatchObject({
			name: 'spare',
			kind: 'data',
			unmeasured: 'no triangle reads it',
			islands: [],
			atRisk: 0,
		});
		expect(out).toContain(
			'  spare (data map, PNG; spare occlusionTexture, set 0): no triangle reads it',
		);
	});

	it.each([
		[[], 'it takes one model file, not 0 arguments'],
		[['chair.obj'], 'it reads .glb and .gltf models, not "chair.obj"'],
		[
			['chair.glb', '--texture-padding', '0'],
			'--texture-padding takes a whole number of texels from 1, such as 8, not "0"',
		],
		[
			['chair.glb', '--texture-padding', '2.5'],
			'--texture-padding takes a whole number of texels from 1',
		],
		[['chair.glb', '--report', 'out.txt'], '--report must name a .json file, not "out.txt"'],
	])('refuses %j', async (args, message) => {
		const { code, err } = await run('texture-audit', ...args);
		expect(code).toBe(1);
		expect(err).toContain(message);
	});

	it('reports shading painted into a base color map, and gates its share', async () => {
		// The space takes the islands' own color, so no texel between them would show as a seam.
		const lit = await audit(
			await writeModel(
				'lit',
				squares(SQUARES, () => [200, 120, 60, 255], { space: [200, 120, 60, 255] }),
			),
		);
		expect(lit.json?.textures[0]?.dark).toBe(0);
		expect(lit.json?.pass).toBe(true);
		const painted = async (name: string, jpegQuality?: number) => {
			const doc = squares(SQUARES, () => [50, 40, 30, 255], {
				space: [50, 40, 30, 255],
				jpegQuality,
			});
			return audit(await writeModel(name, doc));
		};
		const dark = await painted('painted');
		expect(dark.json?.textures[0]?.dark).toBeGreaterThan(0.9);
		expect(dark.out).toContain('shading may be painted into the color map');
		const gated = await run(
			'texture-audit',
			await writeModel(
				'painted-gate',
				squares(SQUARES, () => [50, 40, 30, 255], { space: [50, 40, 30, 255] }),
			),
			'--fail-dark-share',
			'0.5',
		);
		expect(gated.code).toBe(1);
		expect(gated.err).toContain('over the dark share limit');
		const loose = await painted('painted-jpeg', 90);
		expect(loose.json?.textures[0]?.dark).toBeGreaterThan(0.2);
		// A mask cuts the island's texels out, so their dark paint is not shown and does not count.
		const doc = squares(SQUARES, () => [50, 40, 30, 0], { space: [50, 40, 30, 255] });
		for (const material of doc.getRoot().listMaterials())
			material.setAlphaMode('MASK').setAlphaCutoff(0.5);
		const cut = await audit(await writeModel('cut-out', doc));
		expect(cut.json?.textures[0]?.dark).toBe(0);
	});

	it('prints its help', async () => {
		const { code, out } = await run('texture-audit', '--help');
		expect(code).toBe(0);
		expect(out).toStartWith('Usage: bunx @null3d/cli assets texture-audit <model.glb|model.gltf>');
	});
});
