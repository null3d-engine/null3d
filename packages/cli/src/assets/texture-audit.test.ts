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
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { webpHeader } from '../../../../tests/pages/lib/image-headers.ts';
import { run as assets } from '../assets.js';
import { encodePng } from '../png.js';
import type { PadImageRecord } from './pad.js';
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
 * from the leg, as far as the samples of mip level 4 read.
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
 * them that hold paint, not black. The paint covers the leg's ring, its 22 x 26 texels less the
 * leg's 168, and the rows 31 to 37 of the back's ring from column 35, 29 x 7: 3,035 in all.
 */
const COVERED_TEXELS = ISLAND_TEXELS + 22 * 26 - area(LEG) + 29 * 7;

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
			reach: { level: 3, texels: 15 },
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
		// 16 texels away, which only mip level 4 and the levels after it read.
		expect(json?.textures[0]?.islands).toEqual([
			{
				island: 1,
				meshes: ['seat'],
				texels: area(SEAT),
				box: { min: [0, 0], max: [29, 29] },
				nearest: { island: 2, gap: 2 },
				black: { distance: 1, level: 0 },
				atRisk: true,
			},
			{
				island: 2,
				meshes: ['back'],
				texels: area(BACK),
				box: { min: [32, 0], max: [63, 29] },
				nearest: { island: 1, gap: 2 },
				black: { distance: 1, level: 0 },
				atRisk: true,
			},
			{
				island: 3,
				meshes: ['arm'],
				texels: area(ARM),
				box: { min: [0, 40], max: [19, 59] },
				nearest: { island: 1, gap: 10 },
				black: { distance: 1, level: 0 },
				atRisk: true,
			},
			{
				island: 4,
				meshes: ['leg'],
				texels: area(LEG),
				box: { min: [50, 46], max: [61, 59] },
				nearest: { island: 2, gap: 16 },
				black: { distance: 16, level: 4 },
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
			'chair.glb: 1 texture, 3 islands at risk of dark seams, with --texture-padding 8',
		);
		expect(lines[1]).toBe(
			`  atlas (color map, PNG, 64 x 64, 7 mip levels; chair baseColorTexture, set 0): 4 islands; 40.723% of its texels between islands, 52.698% of them pure black and 52.698% near black; 74.097% covered by the islands' colors, 91.113% after --texture-padding 8; 3 islands at risk through mip level 3`,
		);
		expect(lines.slice(2, 5)).toEqual([
			'    island 1 of seat (chair-seat): 900 texels; u 0 to 0.4688, v 0 to 0.4688; black 1 texel away, from mip level 0; island 2 2 texels apart',
			'    island 2 of back (chair-back): 960 texels; u 0.5 to 1, v 0 to 0.4688; black 1 texel away, from mip level 0; island 1 2 texels apart',
			'    island 3 of arm (chair-arm): 400 texels; u 0 to 0.3125, v 0.625 to 0.9375; black 1 texel away, from mip level 0; island 1 10 texels apart',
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
		expect(wide.json?.textures[0]?.reach).toEqual({ level: 4, texels: 31 });
		expect(atRisk(wide.json)).toEqual({ 1: ['seat'], 2: ['back'], 3: ['arm'], 4: ['leg'] });
		// A ring of 15 stays a texel wide down to level 3 only.
		const narrow = await audit(path, '--texture-padding', '15');
		expect(narrow.json?.textures[0]?.reach).toEqual({ level: 3, texels: 15 });
		expect(atRisk(narrow.json)).toEqual({ 1: ['seat'], 2: ['back'], 3: ['arm'] });
		expect([1, 2, 3, 4, 7, 8, 15, 16].map((padding) => auditReach(padding, 7).level)).toEqual([
			0, 1, 1, 2, 2, 3, 3, 4,
		]);
		expect(auditReach(16, 2)).toEqual({ level: 1, texels: 3 });
		expect([1, 2, 3, 4, 15, 16].map(firstLevel)).toEqual([0, 1, 1, 2, 3, 4]);
		// Paint one texel narrower leaves black 15 texels from the leg, which level 3 reads.
		const near = await audit(
			await writeModel(
				'chair-near',
				chair({
					bytes: encodePng(atlasPixels(PARTS, ['leg', [36, 32, 64, 64]])),
					mimeType: 'image/png',
				}),
			),
		);
		expect(near.json?.textures[0]?.islands[3]).toMatchObject({
			black: { distance: 15, level: 3 },
			atRisk: true,
		});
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
		expect(
			json?.textures[0]?.islands.map(({ meshes, texels, nearest, black, atRisk }) => ({
				meshes,
				texels,
				nearest,
				black,
				atRisk,
			})),
		).toEqual([
			{
				meshes: ['seat'],
				texels: 900,
				nearest: { island: 2, gap: 1 },
				black: { distance: 1, level: 0 },
				atRisk: true,
			},
			{
				meshes: ['back'],
				texels: 990,
				nearest: { island: 1, gap: 1 },
				black: { distance: 1, level: 0 },
				atRisk: true,
			},
		]);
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
			(await wrappedIslands(name, [['seat', left]], wrap, ['seat', [0, 0, 62, 64]]))?.[0]?.black;
		// Around the border, column 61 steps to 62, 63 and then 0: two texels lie between.
		expect(await edges('repeat', [54, 0, 62, 10], REPEAT)).toEqual([2, 2]);
		// Inside the texture, columns 10 to 53 lie between. A mirrored sampler reads the border
		// texel again past the border, so it crosses nothing either.
		expect(await edges('clamp', [54, 0, 62, 10], CLAMP_TO_EDGE)).toEqual([44, 44]);
		expect(await edges('mirror', [54, 0, 62, 10], MIRRORED_REPEAT)).toEqual([44, 44]);
		// Islands that touch across the border stay two, with no texel between them.
		expect(await edges('touch', [54, 0, 64, 10], REPEAT)).toEqual([0, 0]);
		// Black in columns 62 and 63 lies one texel from column 0 around the border, and 53 texels
		// from column 9 inside the texture.
		expect(await blackBeyond('black-repeat', REPEAT)).toEqual({ distance: 1, level: 0 });
		expect(await blackBeyond('black-clamp', CLAMP_TO_EDGE)).toEqual({ distance: 53, level: 5 });
	});

	/** Checks that a padded chair has no black between its islands, and so no island at risk. */
	async function expectPadded(path: string) {
		const after = await audit(path);
		expect(after.code).toBe(0);
		expect(after.out).toContain('no island at risk of dark seams');
		expect(after.json).toMatchObject({ atRisk: 0, pass: true });
		const texture = after.json?.textures[0];
		expect(texture?.unmeasured).toBeUndefined();
		expect(texture?.islands.map((island) => [island.texels, island.nearest, island.black])).toEqual(
			[
				[area(SEAT), { island: 2, gap: 2 }, null],
				[area(BACK), { island: 1, gap: 2 }, null],
				[area(ARM), { island: 1, gap: 10 }, null],
				[area(LEG), { island: 2, gap: 16 }, null],
			],
		);
		expect(texture?.gutterBlack).toBe(0);
		expect(texture?.covered?.now).toBe(texture?.covered?.padded ?? 0);
		return texture;
	}

	/**
	 * Checks that an unpadded chair whose encode was lossy has the seat, the back and the arm at
	 * risk, with black beside each. The encode lifts part of the black off 0, but leaves it near
	 * black, within the noise that the fill of a lossy file counts as black. So the padding would
	 * cover the same 697 texels as in the PNG.
	 */
	async function expectBare(path: string) {
		const before = await audit(path);
		expect(before.code).toBe(1);
		const texture = before.json?.textures[0];
		expect(texture?.unmeasured).toBeUndefined();
		expect(texture).toMatchObject({ width: SIDE, height: SIDE, levels: 7 });
		expect(texture?.gutterNearBlack).toBeCloseTo(BLACK_TEXELS / GUTTER_TEXELS, 12);
		expect(atRisk(before.json)).toEqual({ 1: ['seat'], 2: ['back'], 3: ['arm'] });
		expect(texture?.islands.map((island) => [island.texels, island.nearest, island.black])).toEqual(
			[
				[area(SEAT), { island: 2, gap: 2 }, { distance: 1, level: 0 }],
				[area(BACK), { island: 1, gap: 2 }, { distance: 1, level: 0 }],
				[area(ARM), { island: 1, gap: 10 }, { distance: 1, level: 0 }],
				[area(LEG), { island: 2, gap: 16 }, { distance: 16, level: 4 }],
			],
		);
		const rise = (texture?.covered?.padded ?? 0) - (texture?.covered?.now ?? 0);
		expect(Math.round(rise * TEXELS)).toBe(PADDED_TEXELS - COVERED_TEXELS);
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
		// Whether `assets pad`, with its ring of 8, writes each image again. It keeps an image that
		// the tool padded with a ring as wide. It writes one padded with a narrower ring again,
		// though no black lies in it, since its ring copies the islands' edges where the narrower
		// pad left averages of nearby islands.
		const runs = [
			{ folder: 'etc1s-bare', args: ['--texture-padding', '0'], padded: false, repad: true },
			{
				folder: 'uastc-bare',
				args: ['--texture-padding', '0', '--texture-quality', 'high'],
				padded: false,
				repad: true,
			},
			{ folder: 'etc1s-8', args: [], padded: true, repad: false },
			{ folder: 'uastc-8', args: ['--texture-quality', 'high'], padded: true, repad: false },
			{ folder: 'etc1s-1', args: ['--texture-padding', '1'], padded: true, repad: true },
			{ folder: 'etc1s-2', args: ['--texture-padding', '2'], padded: true, repad: true },
		];
		for (const { folder, args, padded, repad } of runs) {
			const out = join(scratch, folder);
			expect((await run('optimize', path, out, ...args)).code).toBe(0);
			log.mockClear();
			error.mockClear();
			expect(readdirSync(join(out, 'textures')).every((file) => file.endsWith('.ktx2'))).toBe(true);
			const model = join(out, 'chair-source.glb');
			const texture = await (padded ? expectPadded(model) : expectBare(model));
			expect(texture?.mimeType).toBe('image/ktx2');
			expect((await padAgrees(model)).padded).toBe(repad);
		}
	});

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
		// it a quarter, shrinks it to 16 texels a side and moves it to column and row 40. Its first
		// set, a smaller square, would give an island of 8 x 8 texels there, and the square without
		// the transform the whole texture.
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
			quad(doc, [0, 0.5, 0.5, 0.5, 0, 0, 0.5, 0], [0, 1, 1, 1, 0, 0, 1, 0]).setMaterial(second),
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
				black: null,
				atRisk: false,
			},
		]);
		expect(texture?.covered?.now).toBe(texture?.covered?.padded ?? 0);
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
				black: { distance: 1, level: 0 },
				atRisk: true,
			},
		]);
	});

	it('gives the islands of an image that it cannot decode, from the size in its header', async () => {
		const path = await writeModel(
			'chair-webp',
			chair({ bytes: webpHeader(SIDE, SIDE, 'lossless'), mimeType: 'image/webp' }),
		);
		const { code, out, json } = await audit(path);
		expect(code).toBe(0);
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
		});
		expect(texture?.gutter).toBeCloseTo(GUTTER_TEXELS / TEXELS, 12);
		expect(texture?.islands.map((island) => [island.meshes, island.nearest, island.black])).toEqual(
			[
				[['seat'], { island: 2, gap: 2 }, null],
				[['back'], { island: 1, gap: 2 }, null],
				[['arm'], { island: 1, gap: 10 }, null],
				[['leg'], { island: 2, gap: 16 }, null],
			],
		);
		expect(out).toContain(
			'pixels not read, since the tool reads PNG, JPEG and Basis Universal KTX2 images, not image/webp',
		);
		expect(out).toContain('closest islands: 1 and 2, 2 texels apart');
	});

	it('reads a model that requires KHR_meshopt_compression as it reads its EXT copy', async () => {
		const doc = chair(chairPng());
		doc.createExtension(EXTMeshoptCompression).setRequired(true);
		const bytes = Buffer.from(await (await glTFIO()).writeBinary(doc));
		const older = join(scratch, 'chair-ext-meshopt.glb');
		const newer = join(scratch, 'chair-khr-meshopt.glb');
		writeFileSync(older, bytes);
		// The newer name has the older name's length, so the file's chunk lengths still hold.
		writeFileSync(
			newer,
			Buffer.from(
				bytes.toString('latin1').replaceAll('EXT_meshopt_compression', 'KHR_meshopt_compression'),
				'latin1',
			),
		);
		expect(readFileSync(newer).includes('EXT_meshopt_compression')).toBe(false);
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

	it('prints its help', async () => {
		const { code, out } = await run('texture-audit', '--help');
		expect(code).toBe(0);
		expect(out).toStartWith('Usage: bunx @null3d/cli assets texture-audit <model.glb|model.gltf>');
	});
});
