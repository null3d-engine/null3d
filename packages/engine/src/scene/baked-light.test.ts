import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	LIGHT_MAP_LONGEST_SIDE,
	requireFeatures,
	requireVersion,
} from '../../baked-light/payload.js';
import * as stats from '../../baked-light/stats.js';
import { directionSrgbBytes } from '../../baked-light/stats.js';
import {
	BAKED_LIGHT_FORMAT,
	type BakedLightMapFile,
	LIGHT_MAP_VERSION,
	type LightMapChecks,
	type LightMapMetadata,
	lightMapFileMemory,
	lightMapTextures,
	measuresPayloads,
	metadataWarnings,
	type OtherMemory,
	readBakedLight,
	readLightMapPayloads,
	writeBakedProbeGrid,
} from './baked-light';
import { Environment } from './environment';
import { FILE_LIMITS } from './file-limits';
import { toHalfFloat } from './half-float';
import { checkLightMapPayloads } from './light-map-checks';
import { bakeProbes, gridTexels, LightProbeGridData, packProbes } from './light-probes';
import type { RaycastBatchHits } from './queries';
import type { Scene } from './scene';
import type { Texture, Textures } from './textures';

const LIGHT = join(import.meta.dir, '../../../../tests/pages/assets/light');

/** A baked light file that a tool outside the engine wrote, as its text. */
const fixture = (name: string) => readFileSync(join(LIGHT, `${name}.json`), 'utf8');

/** The bytes of a payload that a light map's metadata names. */
function payload(name: string): ArrayBuffer {
	const bytes = readFileSync(join(LIGHT, name));
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** The message of the refusal that `text` causes, or a failure when it reads. */
function refusal(text: string): string {
	try {
		readBakedLight(text);
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error('the text was read as a baked light file');
}

/** The fixture's text with one member's value replaced, for a file with one fault. */
function changed(name: string, member: string, value: string): string {
	return fixture(name).replace(
		new RegExp(`("${member}": )(.*?)(,)?$`, 'm'),
		(_, head: string, _old: string, comma: string | undefined) => `${head}${value}${comma ?? ''}`,
	);
}

/** The bytes of some 32-bit floats, in the format's order, as base64. */
function floats(values: readonly number[]): string {
	const bytes = new Uint8Array(values.length * 4);
	const view = new DataView(bytes.buffer);
	for (let at = 0; at < values.length; at++) view.setFloat32(at * 4, values[at] as number, true);
	let text = '';
	for (const byte of bytes) text += String.fromCharCode(byte);
	return btoa(text);
}

test('reads a probe grid that a tool outside the engine baked', () => {
	const file = readBakedLight(fixture('probe-grid'));
	expect(file.kind).toBe('probe-grid');
	if (file.kind !== 'probe-grid') return;
	const { grid } = file;
	expect(Array.from(grid.origin)).toEqual([0, 1, 0]);
	expect(Array.from(grid.spacing)).toEqual([1, 1, 1]);
	expect(grid.counts).toEqual([2, 2, 2]);
	// The fixture holds one coefficient every eighth, from 0, in the order x fastest.
	expect(grid.coefficients.length).toBe(96);
	expect(grid.coefficients[0]).toBe(0);
	expect(grid.coefficients[1]).toBe(0.125);
	expect(grid.coefficients[95]).toBe(11.875);
});

test('reads the metadata of a split light map that a tool outside the engine baked', () => {
	const file = readBakedLight(fixture('light-map'));
	expect(file.kind).toBe('light-map');
	if (file.kind !== 'light-map') return;
	expect([file.width, file.height]).toEqual([2, 2]);
	expect(file.encoding).toBe('rgb8');
	expect(file.scale).toBe(1);
	// The direction's side comes from the metadata, and need not match the radiance's.
	expect([file.directionWidth, file.directionHeight]).toEqual([1, 1]);
	expect(file.radianceFile).toBe('radiance.bin');
	expect(file.directionFile).toBe('direction.bin');
});

test('reads a split light map’s payloads, with the direction at the direction level’s size', () => {
	const file = readBakedLight(fixture('light-map'));
	if (file.kind !== 'light-map') throw new Error('the file is not a light map');
	// A 2 x 2 radiance has a 1 x 1 direction level, which is the size of the file's payload.
	const map = readLightMapPayloads(file, payload('radiance.bin'), payload('direction.bin'), [1, 1]);
	expect(Array.from(map.radiance)).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
	expect(Array.from(map.direction ?? [])).toEqual([0, 127, 0]);
});

test('keeps the payloads’ rows in the file’s order', () => {
	const file = mapFile(2, 2, 'rgb8', true);
	// Two rows of two texels each. Row 0 holds the low values and row 1 the high values.
	const radiance = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	const direction = new Int8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	const map = readLightMapPayloads(file, radiance.buffer, direction.buffer);
	expect(Array.from(map.radiance)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	expect(Array.from(map.direction ?? [])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

/** A light map file of `width` x `height` texels, for the padding tests. */
function mapFile(
	width: number,
	height: number,
	encoding: 'rgb8' | 'rgba16float' = 'rgb8',
	direction = false,
	directionWidth = width,
	directionHeight = height,
): BakedLightMapFile {
	const metadata: LightMapMetadata = {
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width,
		height,
		encoding,
		radianceFile: 'radiance.bin',
	};
	return {
		kind: 'light-map',
		metadata,
		width,
		height,
		encoding,
		scale: 1,
		directionWidth,
		directionHeight,
		radianceFile: 'radiance.bin',
		directionFile: direction ? 'direction.bin' : undefined,
	};
}

test('padding extends a lit island’s edge into the unlit texels around it', () => {
	const file = mapFile(4, 4);
	const radiance = new Uint8Array(4 * 4 * 3);
	// One lit texel at column 1, row 1. The rest of the page is the unlit space, which is black.
	radiance.set([200, 100, 50], (1 * 4 + 1) * 3);
	const map = readLightMapPayloads(file, radiance.buffer, undefined, undefined, 1);
	const texel = (x: number, y: number) =>
		Array.from(map.radiance.subarray((y * 4 + x) * 3, (y * 4 + x) * 3 + 3));
	// Each of the eight neighbors takes the lit texel's value, and the corners of the page stay black.
	for (let y = 0; y < 3; y++)
		for (let x = 0; x < 3; x++) expect(texel(x, y)).toEqual([200, 100, 50]);
	expect(texel(3, 0)).toEqual([0, 0, 0]);
	expect(texel(0, 3)).toEqual([0, 0, 0]);
	expect(texel(3, 3)).toEqual([0, 0, 0]);
});

test('a ring texel averages the lit texels beside it', () => {
	const file = mapFile(5, 3);
	const radiance = new Uint8Array(5 * 3 * 3);
	radiance.set([100, 0, 0], (1 * 5 + 0) * 3);
	radiance.set([200, 0, 0], (1 * 5 + 2) * 3);
	const map = readLightMapPayloads(file, radiance.buffer, undefined, undefined, 1);
	const middle = (1 * 5 + 1) * 3;
	// The two lit texels are its only filled neighbors, so it takes their rounded average.
	expect(Array.from(map.radiance.subarray(middle, middle + 3))).toEqual([150, 0, 0]);
});

test('the padding is deterministic, and a ring of 0 keeps the file’s bytes', () => {
	const file = mapFile(3, 3);
	const radiance = new Uint8Array(3 * 3 * 3);
	radiance.set([12, 34, 56], 4 * 3);
	const first = readLightMapPayloads(file, radiance.buffer, undefined, undefined, 2);
	const second = readLightMapPayloads(file, radiance.buffer, undefined, undefined, 2);
	expect(Array.from(first.radiance)).toEqual(Array.from(second.radiance));
	const kept = readLightMapPayloads(file, radiance.buffer, undefined, undefined, 0);
	expect(Array.from(kept.radiance)).toEqual(Array.from(radiance));
});

test('a map with no unlit texel, or no lit one, keeps the payload', () => {
	const file = mapFile(2, 2);
	const lit = new Uint8Array(2 * 2 * 3).fill(7);
	const allLit = readLightMapPayloads(file, lit.buffer, undefined, undefined, 8).radiance;
	expect(Array.from(allLit)).toEqual(Array.from(lit));
	expect(allLit.buffer).toBe(lit.buffer);
	const unlit = new Uint8Array(2 * 2 * 3);
	const allUnlit = readLightMapPayloads(file, unlit.buffer, undefined, undefined, 8).radiance;
	expect(Array.from(allUnlit)).toEqual(Array.from(unlit));
	expect(allUnlit.buffer).toBe(unlit.buffer);
});

test('an rgba16float map pads its half floats', () => {
	const file = mapFile(3, 3, 'rgba16float');
	const radiance = new Uint8Array(3 * 3 * 8);
	const view = new DataView(radiance.buffer);
	const channels = [0x3c00, 0x3800, 0x3400, 0x3c00];
	for (let channel = 0; channel < channels.length; channel++)
		view.setUint16(4 * 8 + channel * 2, channels[channel] as number, true);
	const map = readLightMapPayloads(file, radiance.buffer, undefined, undefined, 1);
	const read = new DataView(map.radiance.buffer, map.radiance.byteOffset, map.radiance.byteLength);
	for (let texel = 0; texel < 9; texel++)
		for (let channel = 0; channel < channels.length; channel++)
			expect(read.getUint16(texel * 8 + channel * 2, true)).toBe(channels[channel] as number);
});

test('an rgba16float pad keeps a negative half float’s sign', () => {
	const file = mapFile(3, 3, 'rgba16float');
	const radiance = new Uint8Array(3 * 3 * 8);
	const view = new DataView(radiance.buffer);
	// A lit texel of red at -1 and alpha at 1, which the ring repeats without dropping the sign.
	view.setUint16(4 * 8, 0xbc00, true);
	view.setUint16(4 * 8 + 6, 0x3c00, true);
	const map = readLightMapPayloads(file, radiance.buffer, undefined, undefined, 1);
	const read = new DataView(map.radiance.buffer, map.radiance.byteOffset, map.radiance.byteLength);
	for (let texel = 0; texel < 9; texel++) expect(read.getUint16(texel * 8, true)).toBe(0xbc00);
});

test('the direction repeats a unit vector into the unlit texels around it', () => {
	const file = mapFile(4, 4, 'rgb8', true);
	const direction = new Int8Array(4 * 4 * 3);
	direction.set([0, 127, 0], (1 * 4 + 1) * 3);
	const map = readLightMapPayloads(file, new ArrayBuffer(48), direction.buffer, [4, 4], 2);
	const texel = (x: number, y: number) =>
		Array.from((map.direction as Int8Array).subarray((y * 4 + x) * 3, (y * 4 + x) * 3 + 3));
	for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) expect(texel(x, y)).toEqual([0, 127, 0]);
	// The direction's ring is half the radiance's, rounded up, so one ring reaches one texel out.
	expect(texel(3, 3)).toEqual([0, 0, 0]);
});

test('a direction payload larger than its level takes the ring that the level needs', () => {
	const file = mapFile(16, 16, 'rgb8', true);
	const direction = new Int8Array(16 * 16 * 3);
	direction.set([127, 0, 0], (8 * 16 + 8) * 3);
	// Eight radiance texels are four at the 8 x 8 level, which is eight at this 16 x 16 payload, and
	// reaches every texel. With a ring of four, the corners would keep their black and reach the
	// level's corners through the resample.
	const map = readLightMapPayloads(file, new ArrayBuffer(16 * 16 * 3), direction.buffer, [8, 8], 8);
	const out = map.direction as Int8Array;
	for (let at = 0; at < out.length; at += 3)
		expect([out[at], out[at + 1], out[at + 2]]).toEqual([127, 0, 0]);
});

test('a direction payload stretched in height pads by the larger side’s ring', () => {
	const file = {
		...mapFile(16, 16, 'rgb8', true),
		directionWidth: 8,
		directionHeight: 16,
	};
	const direction = new Int8Array(8 * 16 * 3);
	direction.set([127, 0, 0], (8 * 8 + 4) * 3);
	// The width is half the level and the height is twice it, so the height's scale sets the ring.
	// Eight texels reach every texel of the 8 x 16 payload; four would leave the top and bottom
	// black, and the resample would carry that to the 8 x 8 level.
	const map = readLightMapPayloads(file, new ArrayBuffer(16 * 16 * 3), direction.buffer, [8, 8], 8);
	const out = map.direction as Int8Array;
	for (let at = 0; at < out.length; at += 3)
		expect([out[at], out[at + 1], out[at + 2]]).toEqual([127, 0, 0]);
});

test('the direction’s ring is half the radiance’s', () => {
	const file = mapFile(9, 9, 'rgb8', true);
	const direction = new Int8Array(9 * 9 * 3);
	direction.set([127, 0, 0], (4 * 9 + 4) * 3);
	const map = readLightMapPayloads(file, new ArrayBuffer(9 * 9 * 3), direction.buffer, [9, 9], 8);
	// Eight radiance texels are four direction texels, which reach every texel of a 9 x 9 level.
	const padded = map.direction as Int8Array;
	for (let texel = 0; texel < 9 * 9; texel++)
		expect(Array.from(padded.subarray(texel * 3, texel * 3 + 3))).toEqual([127, 0, 0]);
});

test('a light map without a direction reads', () => {
	const text = fixture('light-map').replace(/,\n\t"directionFile": "[^"]*"/, '');
	const file = readBakedLight(text);
	if (file.kind !== 'light-map') throw new Error('the file is not a light map');
	expect(file.directionFile).toBeUndefined();
	const map = readLightMapPayloads(file, payload('radiance.bin'));
	expect(map.direction).toBeUndefined();
});

/** The address that the warning tests name. */
const ADDRESS = 'https://game.example/light/map.json';

/** What a development build's load checks, with padding off. */
const DEV_CHECKS: LightMapChecks = { report: false, dev: true, directionCheck: 'warn', padding: 0 };

/** The codes that a light map's payloads raise, with the reader's map of them. */
function payloadCodes(
	file: BakedLightMapFile,
	radiance: Uint8Array,
	direction: Int8Array | undefined,
	checks: Partial<LightMapChecks> = {},
) {
	const all = { ...DEV_CHECKS, ...checks };
	const level: [number, number] = [
		Math.max(1, Math.floor(file.width / 2)),
		Math.max(1, Math.floor(file.height / 2)),
	];
	const map = readLightMapPayloads(
		file,
		radiance.buffer as ArrayBuffer,
		direction?.buffer as ArrayBuffer | undefined,
		level,
		all.padding,
	);
	const result = checkLightMapPayloads(
		file,
		radiance.buffer as ArrayBuffer,
		direction?.buffer as ArrayBuffer | undefined,
		map,
		ADDRESS,
		all,
	);
	return { ...result, codes: result.warnings.map((warning) => warning.code) };
}

/** A 4 x 4 rgb8 radiance with every texel lit, but those that `dark` lists by index. */
function litRadiance(dark: readonly number[] = []): Uint8Array {
	const bytes = new Uint8Array(16 * 3).fill(90);
	for (const texel of dark) bytes.fill(0, texel * 3, texel * 3 + 3);
	return bytes;
}

/** A direction of `texels` texels, each the given axes. */
function uniformDirection(texels: number, x: number, y: number, z: number): Int8Array {
	const bytes = new Int8Array(texels * 3);
	for (let at = 0; at < bytes.length; at += 3) bytes.set([x, y, z], at);
	return bytes;
}

test("the metadata's type gives the format's marker and version", () => {
	// The public type spells both out, as the package exports neither constant; the type check
	// fails here when one of them changes.
	const format: LightMapMetadata['format'] = BAKED_LIGHT_FORMAT;
	const version: LightMapMetadata['version'] = LIGHT_MAP_VERSION;
	expect([format, version]).toEqual(['null3d.baked-light', 2]);
});

test('the metadata keeps every member that the reader does not know, frozen all through', () => {
	const text = JSON.stringify({
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width: 2,
		height: 2,
		encoding: 'rgb8',
		radianceFile: 'radiance.bin',
		sourceRoomSha256: 'ab'.repeat(32),
		proofOnly: true,
		bake: { samples: [64, 256], tool: { name: 'baker' } },
	});
	const file = readBakedLight(text);
	if (file.kind !== 'light-map') throw new Error('the file is not a light map');
	const { metadata } = file;
	expect(metadata.sourceRoomSha256).toBe('ab'.repeat(32));
	expect(metadata.proofOnly).toBe(true);
	expect(metadata.bake).toEqual({ samples: [64, 256], tool: { name: 'baker' } });
	const bake = metadata.bake as { samples: number[]; tool: object };
	for (const part of [metadata, bake, bake.samples, bake.tool])
		expect(Object.isFrozen(part)).toBe(true);
});

test('a metadata member named __proto__ stays a member and changes no prototype', () => {
	const text = `{"format":"null3d.baked-light","version":2,"kind":"light-map","width":1,"height":1,"encoding":"rgb8","radianceFile":"r.bin","__proto__":{"proofOnly":true,"polluted":1}}`;
	const file = readBakedLight(text);
	if (file.kind !== 'light-map') throw new Error('the file is not a light map');
	const { metadata } = file;
	expect(Object.getPrototypeOf(metadata)).toBe(Object.prototype);
	expect(Object.hasOwn(metadata, '__proto__')).toBe(true);
	expect(metadata.proofOnly).toBeUndefined();
	expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	expect(Object.isFrozen(Object.getOwnPropertyDescriptor(metadata, '__proto__')?.value)).toBe(true);
	// The member's proofOnly is not the metadata's own, so it raises no W1444.
	const memory = lightMapFileMemory(file, 0, false);
	const room = { engineRoomBytes: -1, textureBudgetBytes: 0 };
	const others = { engineBytes: 0, gpuBytes: 0 };
	expect(metadataWarnings(file, ADDRESS, memory, room, others)).toEqual([]);
});

test('metadata nested deeper than the call stack still freezes', () => {
	const depth = 20_000;
	const text = `{"format":"null3d.baked-light","version":2,"kind":"light-map","width":1,"height":1,"encoding":"rgb8","radianceFile":"r.bin","deep":${'['.repeat(depth)}${']'.repeat(depth)}}`;
	const file = readBakedLight(text);
	if (file.kind !== 'light-map') throw new Error('the file is not a light map');
	let inner = file.metadata.deep as unknown[];
	for (let level = 0; level < depth - 1; level++) inner = inner[0] as unknown[];
	expect(Object.isFrozen(inner)).toBe(true);
});

test('zero radiance texels that lit texels enclose raise W1440 in development, after the padding', () => {
	const file = mapFile(4, 4);
	// Texel 5 sits inside the page with lit texels on four sides; texel 0 is in the page's corner.
	const { codes, warnings } = payloadCodes(file, litRadiance([0, 5]), undefined);
	expect(codes).toEqual(['W1440']);
	expect(warnings[0]?.message).toStartWith(
		`light map ${ADDRESS}: 1 of 16 radiance texels are exactly zero in holes that lit texels enclose`,
	);
	// Zero texels joined to the page's edge are gutter.
	expect(payloadCodes(file, litRadiance([0, 1, 4]), undefined).codes).toEqual([]);
	// The padding fills a hole beside a lit texel, so the loaded map holds no zero.
	expect(payloadCodes(file, litRadiance([5]), undefined, { padding: 1 }).codes).toEqual([]);
	expect(payloadCodes(file, litRadiance(), undefined).codes).toEqual([]);
});

test('a release build raises the payload warnings only for a load that asks for the report', () => {
	const file = mapFile(4, 4, 'rgb8', true, 2, 2);
	const direction = uniformDirection(4, 0, 0, 0);
	const release = { dev: false };
	expect(payloadCodes(file, litRadiance([5]), direction, release)).toMatchObject({
		codes: [],
		report: undefined,
	});
	expect(
		payloadCodes(file, litRadiance([5]), direction, { ...release, report: true }).codes,
	).toEqual(['W1440', 'W1441']);
});

test('a zero direction under lit radiance raises W1441, and one under unlit radiance does not', () => {
	// The 4 x 4 radiance's direction level is 2 x 2; its first texel covers radiance texels 0, 1, 4
	// and 5.
	const file = mapFile(4, 4, 'rgb8', true, 2, 2);
	const direction = uniformDirection(4, 0, 127, 0);
	direction.fill(0, 0, 3);
	const lit = payloadCodes(file, litRadiance(), direction);
	expect(lit.codes).toEqual(['W1441']);
	expect(lit.warnings[0]?.message).toContain('1 of 4 texels of its 2 x 2 direction level');
	// The dark corner is gutter, joined to the page's edge, so it raises no W1440 either.
	expect(payloadCodes(file, litRadiance([0, 1, 4, 5]), direction).codes).toEqual([]);
});

test('W1441 counts a zero direction that half of a lit radiance texel lies under', () => {
	// The reviewer's case: a 5 x 1 map lit in its middle texel alone, whose direction level of
	// 2 x 1 texels holds a zero texel over the left half of the lit texel.
	const file = mapFile(5, 1, 'rgb8', true, 2, 1);
	const radiance = new Uint8Array(5 * 3);
	radiance.fill(90, 2 * 3, 3 * 3);
	const direction = new Int8Array([0, 0, 0, 0, 127, 0]);
	const result = payloadCodes(file, radiance, direction, { padding: 0, report: true });
	expect(result.codes).toEqual(['W1441']);
	expect(result.report?.loaded.direction?.zeroUnderLit).toBe(1);
});

test('a direction file of zero-length texels alone raises W1441 though no texel is lit', () => {
	const file = mapFile(4, 4, 'rgb8', true, 2, 2);
	const { codes, warnings } = payloadCodes(file, new Uint8Array(48), uniformDirection(4, 0, 0, 0), {
		directionCheck: 'warn',
	});
	expect(codes).toEqual(['W1441']);
	expect(warnings[0]?.message).toContain('holds only zero-length texels');
});

test('W1441 counts the zero directions that the resample makes from opposing ones', () => {
	// A 2 x 2 direction file for a 2 x 2 radiance resamples to a 1 x 1 level, and opposing x axes
	// blend to zero there.
	const file = mapFile(2, 2, 'rgb8', true, 2, 2);
	const direction = new Int8Array([-127, 0, 0, 127, 0, 0, -127, 0, 0, 127, 0, 0]);
	const { codes, report } = payloadCodes(file, new Uint8Array(12).fill(90), direction, {
		report: true,
	});
	expect(codes).toEqual(['W1441']);
	expect(report?.file.direction?.zero).toBe(0);
	expect(report?.loaded.direction).toMatchObject({ width: 1, height: 1, zero: 1, zeroUnderLit: 1 });
});

test('W1441 leaves out the zero directions that the padding fills, and counts those past its ring', () => {
	// A 16 x 2 radiance, lit all through, over a direction file at its 8 x 1 level: one set texel,
	// then seven zero ones. The direction's ring is half the radiance's, rounded up.
	const file = mapFile(16, 2, 'rgb8', true, 8, 1);
	const radiance = new Uint8Array(16 * 2 * 3).fill(90);
	const direction = new Int8Array(8 * 3);
	direction.set([0, 127, 0]);
	const zeroUnderLit = (padding: number) => {
		const { codes, report, warnings } = payloadCodes(file, radiance, direction, {
			padding,
			report: true,
		});
		return [codes, report?.loaded.direction?.zeroUnderLit, warnings[0]?.message ?? ''] as const;
	};
	const [codes, unpadded, message] = zeroUnderLit(0);
	expect(codes).toEqual(['W1441']);
	expect(unpadded).toBe(7);
	expect(message).toContain('7 of 8 texels of its 8 x 1 direction level');
	// A ring of 1 fills the next texel, and a ring of 4 the next four.
	expect(zeroUnderLit(2)[1]).toBe(6);
	expect(zeroUnderLit(8)[1]).toBe(3);
	// A ring that reaches every zero texel leaves none to count.
	expect(zeroUnderLit(14)[0]).toEqual([]);
});

test('the padding fills exactly the radiance texels that the figures count as zero', () => {
	// A 5 x 1 half-float radiance: lit, a negative zero, NaN, a zero with alpha 1, lit. A NaN texel
	// holds bits, so both count it as lit; a negative zero and a zero color count as zero.
	const file = mapFile(5, 1, 'rgba16float');
	const halves = new Uint16Array(5 * 4);
	halves.set([toHalfFloat(1), toHalfFloat(1), toHalfFloat(1), toHalfFloat(1)], 0);
	halves.set([0x8000, 0x8000, 0x8000, 0], 4);
	halves.set([0x7e00, 0x7e00, 0x7e00, toHalfFloat(1)], 8);
	halves.set([0, 0, 0, toHalfFloat(1)], 12);
	halves.set([toHalfFloat(1), toHalfFloat(1), toHalfFloat(1), toHalfFloat(1)], 16);
	const radiance = new Uint8Array(halves.buffer);
	const { report } = payloadCodes(file, radiance, undefined, { padding: 1, report: true });
	expect(report?.file.radiance.zero).toBe(2);
	expect(report?.loaded.radiance.zero).toBe(0);
	const map = readLightMapPayloads(file, radiance.buffer, undefined, [2, 1], 1);
	const padded = new Uint16Array(map.radiance.buffer, map.radiance.byteOffset, 20);
	const changed = [0, 1, 2, 3, 4].filter(
		(texel) =>
			padded[texel * 4] !== halves[texel * 4] || padded[texel * 4 + 3] !== halves[texel * 4 + 3],
	);
	expect(changed).toEqual([1, 3]);
});

test('direction texels that are not unit vectors raise W1442 from the file’s own texels', () => {
	const file = mapFile(4, 4, 'rgb8', true, 2, 2);
	const direction = uniformDirection(4, 0, 127, 0);
	direction.set([0, 100, 0], 3);
	const { codes, warnings } = payloadCodes(file, litRadiance(), direction);
	expect(codes).toEqual(['W1442']);
	expect(warnings[0]?.message).toContain(
		'1 of 4 texels of its direction file are not unit vectors',
	);
	expect(warnings[0]?.message).toContain('from 100.0 to 127.0 steps');
	// A length within two steps of a unit vector counts as one.
	direction.set([0, 125, 0], 3);
	expect(payloadCodes(file, litRadiance(), direction).codes).toEqual([]);
});

test('directionCheck error refuses a direction fault in every build, and off skips the checks', () => {
	const file = mapFile(4, 4, 'rgb8', true, 2, 2);
	const direction = uniformDirection(4, 0, 127, 0);
	direction.fill(0, 0, 3);
	for (const dev of [true, false])
		expect(() =>
			payloadCodes(file, litRadiance(), direction, { dev, directionCheck: 'error' }),
		).toThrow("directionCheck 'error' refused it for W1441: 1 of 4 texels");
	expect(payloadCodes(file, litRadiance([5]), direction, { directionCheck: 'off' }).codes).toEqual([
		'W1440',
	]);
	// A healthy direction passes the check.
	expect(
		payloadCodes(file, litRadiance(), uniformDirection(4, 0, 127, 0), { directionCheck: 'error' })
			.codes,
	).toEqual([]);
});

test('the report gives the files’ figures, the loaded figures and the memory', () => {
	const file = mapFile(4, 4, 'rgb8', true, 2, 2);
	const direction = uniformDirection(4, 0, 127, 0);
	const unpadded = payloadCodes(file, litRadiance(), direction, { report: true }).report;
	// A load that neither pads nor resamples measures its files once.
	expect(unpadded?.loaded).toBe(unpadded?.file);
	expect(unpadded?.file.radiance).toEqual({
		width: 4,
		height: 4,
		texels: 16,
		zero: 0,
		zeroShare: 0,
		enclosed: 0,
		minRadiance: stats.NEAR_BLACK_RADIANCE,
		nearBlack: 0,
		nearBlackShare: 0,
		dimmest: 0,
		dimmestShare: 0,
		nonFinite: 0,
	});
	expect(unpadded?.file.direction).toMatchObject({
		texels: 4,
		zero: 0,
		lengthMin: 127,
		offUnit: 0,
	});
	expect(unpadded?.memory).toMatchObject({ radianceLevelBytes: 64, directionLevelBytes: 16 });
	const padded = payloadCodes(file, litRadiance([15]), direction, {
		report: true,
		padding: 1,
	}).report;
	expect(padded?.file.radiance.zero).toBe(1);
	expect(padded?.loaded.radiance.zero).toBe(0);
	expect(padded?.loaded).not.toBe(padded?.file);
});

test('a proof-only map raises W1444, and a map past a memory limit raises W1445', () => {
	const room = { engineRoomBytes: -1, textureBudgetBytes: 0 };
	/** The warnings of a map's metadata, with what the engine's other light maps take. */
	const warn = (
		file: BakedLightMapFile,
		given: Partial<typeof room>,
		others: Partial<OtherMemory> = {},
	) =>
		metadataWarnings(
			file,
			ADDRESS,
			lightMapFileMemory(file, 8, false),
			{ ...room, ...given },
			{
				engineBytes: 0,
				gpuBytes: 0,
				...others,
			},
		);
	const file = mapFile(4, 4);
	expect(warn(file, {})).toEqual([]);
	const [warning] = warn({ ...file, metadata: { ...file.metadata, proofOnly: true } }, {});
	expect(warning?.code).toBe('W1444');
	expect(warning?.message).toStartWith(`proof-only light map; do not judge the venue: ${ADDRESS}`);
	// Only the value true marks a proof.
	for (const proofOnly of ['yes', 1, 'true', null, {}])
		expect(warn({ ...file, metadata: { ...file.metadata, proofOnly } }, {})).toEqual([]);
	// A 4096 x 4096 half-float map takes 128 MiB at level 0 and 32 MiB at level 1.
	const big = mapFile(4096, 4096, 'rgba16float', true, 2048, 2048);
	const MiB = 1024 * 1024;
	const engine = warn(big, { engineRoomBytes: 150 * MiB });
	expect(engine.map((each) => each.code)).toEqual(['W1445']);
	expect(engine[0]?.message).toContain(
		`light map ${ADDRESS}: its two levels need 160.0 MiB of engine memory, past the 150.0 MiB that the memory has left under its maximum`,
	);
	// The heap figure: the two files, 140 MiB; the padding's masks, copies and lists, 240 MiB; and
	// the buffer of both levels, 160 MiB.
	expect(engine[0]?.message).toContain(
		"The load also makes up to 540.0 MiB of arrays on the page's JavaScript heap",
	);
	// The budget drops no level of a light map, so it weighs the map's levels with the textures that
	// the engine holds at their fewest levels, and with the light maps that it is loading.
	const budget = warn(big, { textureBudgetBytes: 128 * MiB });
	expect(budget[0]?.message).toContain(
		'its levels take 160.0 MiB of GPU memory, past the texture memory budget of 128.0 MiB, which drops no level of a light map',
	);
	expect(warn(big, { textureBudgetBytes: 160 * MiB })).toEqual([]);
	// Two such maps each fit the Low preset's budget alone, and pass it together; so does one beside
	// a page's own data textures of as many bytes.
	expect(warn(big, { textureBudgetBytes: 256 * MiB })).toEqual([]);
	const second = warn(big, { textureBudgetBytes: 256 * MiB }, { gpuBytes: 160 * MiB });
	expect(second[0]?.message).toContain(
		'its levels take 160.0 MiB of GPU memory, and the textures that the engine holds, at the fewest levels that the budget can leave them, and the light maps that it is loading take 160.0 MiB more, 320.0 MiB in all, past the texture memory budget of 256.0 MiB',
	);
	// Room enough raises nothing, until other loads in flight fill it.
	expect(warn(big, { engineRoomBytes: 200 * MiB })).toEqual([]);
	const crowded = warn(big, { engineRoomBytes: 200 * MiB }, { engineBytes: 50 * MiB });
	expect(crowded[0]?.message).toContain(
		'its two levels need 160.0 MiB of engine memory, and other light-map loads hold 50.0 MiB more until their uploads end, 210.0 MiB in all, past the 200.0 MiB',
	);
	// A memory without a maximum, as a single-threaded page has, has no room to pass.
	expect(warn(big, { engineRoomBytes: -1 }, { engineBytes: 4096 * MiB })).toEqual([]);
	// Both limits passed name both in one warning.
	const both = warn(big, { engineRoomBytes: MiB, textureBudgetBytes: MiB });
	expect(both).toHaveLength(1);
	expect(both[0]?.message).toContain(
		'under its maximum, so the load can fail for lack of memory; its levels take',
	);
});

test('a write to the shared sRGB table changes no direction level that the engine writes', () => {
	// A 2 x 2 rgb8 map whose direction level holds one texel, all axes zero.
	const file = mapFile(2, 2, 'rgb8', true, 1, 1);
	const map = readLightMapPayloads(
		file,
		new Uint8Array(2 * 2 * 3).fill(60).buffer,
		new Int8Array(3).buffer,
		[1, 1],
		0,
	);
	const levels: Uint8Array[] = [];
	const textures = {
		fromDataLevels: ({ texels }: { texels: Uint8Array }) => {
			levels.push(texels.slice());
			return {};
		},
	} as unknown as Textures;
	lightMapTextures(textures, map, 1, 1, 0, 'test');
	directionSrgbBytes().fill(0);
	lightMapTextures(textures, map, 1, 1, 0, 'test');
	expect(levels[1]).toEqual(levels[0] as Uint8Array);
	// The direction level follows the radiance's four texels of four bytes. A zero axis takes the
	// byte nearest the middle of the range.
	const zero = directionSrgbBytes()[127] as number;
	expect(zero).toBeGreaterThan(0);
	expect([...(levels[1] as Uint8Array).subarray(16, 19)]).toEqual([zero, zero, zero]);
});

test('the memory estimate counts every array that the load makes, and the most each can take', () => {
	// One lit radiance texel and one lit direction texel leave every other texel to the padding,
	// whose ring of 1 leaves zero texels for the loaded figures. The direction file is not at its
	// level's size, so the load resamples it.
	const file = mapFile(8, 6, 'rgba16float', true, 5, 7);
	const radiance = new Uint8Array(8 * 6 * 8);
	radiance.set([0, 60, 0, 60, 0, 60, 0, 60], 9 * 8);
	const direction = new Int8Array(5 * 7 * 3);
	direction.set([0, 127, 0], 12 * 3);
	const checks: LightMapChecks = { report: true, dev: false, directionCheck: 'warn', padding: 1 };
	const textures = {
		fromData: () => ({}),
		fromDataLevels: () => ({}),
	} as unknown as Textures;
	const load = () => {
		const map = readLightMapPayloads(file, radiance.buffer, direction.buffer, [4, 3], 1);
		checkLightMapPayloads(file, radiance.buffer, direction.buffer, map, ADDRESS, checks);
		lightMapTextures(textures, map, 4, 3, 0, 'test');
	};
	// The first load makes the module's tables, which later loads share.
	load();
	const made = madeBytes(load);
	const memory = lightMapFileMemory(file, 1, measuresPayloads(file, checks));
	expect(made + radiance.length + direction.length).toBe(memory.hostBytes);
	// A load with more lit texels makes shorter lists of unlit texels, within the figure.
	radiance.fill(60);
	radiance.fill(0, 0, 8);
	expect(madeBytes(load) + radiance.length + direction.length).toBeLessThan(memory.hostBytes);
});

/**
 * The bytes of the arrays of numbers that `run` makes, read by wrapping the constructors of each
 * kind. A view of a buffer that exists makes no bytes.
 */
function madeBytes(run: () => void): number {
	const kinds = [
		'Uint8Array',
		'Int8Array',
		'Uint16Array',
		'Int32Array',
		'Uint32Array',
		'Float32Array',
		'Float64Array',
	] as const;
	const global = globalThis as unknown as Record<string, unknown>;
	const kept = kinds.map((kind) => global[kind]);
	let bytes = 0;
	for (const kind of kinds) {
		const made = global[kind] as Float64ArrayConstructor;
		global[kind] = new Proxy(made, {
			construct(target, args, newTarget) {
				if (typeof args[0] === 'number') bytes += args[0] * target.BYTES_PER_ELEMENT;
				return Reflect.construct(target, args, newTarget);
			},
		});
	}
	try {
		run();
	} finally {
		kinds.forEach((kind, at) => {
			global[kind] = kept[at];
		});
	}
	return bytes;
}

test('a direction of another size blends its axes at the direction level’s texels', () => {
	const text = JSON.stringify({
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width: 2,
		height: 2,
		encoding: 'rgb8',
		scale: 1,
		directionWidth: 2,
		directionHeight: 2,
		radianceFile: 'radiance.bin',
		directionFile: 'direction.bin',
	});
	const file = readBakedLight(text);
	if (file.kind !== 'light-map') throw new Error('the file is not a light map');
	// A 2 x 2 direction whose texels run from -127 to 127 along x becomes one texel at its center.
	const direction = new Int8Array([-127, 0, 0, 127, 0, 0, -127, 0, 0, 127, 0, 0]);
	const map = readLightMapPayloads(file, new ArrayBuffer(12), direction.buffer, [1, 1]);
	expect(Array.from(map.direction ?? [])).toEqual([0, 0, 0]);
});

test('a direction that matches the direction level keeps the file’s own texels', () => {
	const text = JSON.stringify({
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width: 4,
		height: 4,
		encoding: 'rgb8',
		scale: 1,
		directionWidth: 2,
		directionHeight: 2,
		radianceFile: 'radiance.bin',
		directionFile: 'direction.bin',
	});
	const file = readBakedLight(text);
	if (file.kind !== 'light-map') throw new Error('the file is not a light map');
	const direction = new Int8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	const map = readLightMapPayloads(file, new ArrayBuffer(48), direction.buffer, [2, 2]);
	expect(Array.from(map.direction ?? [])).toEqual(Array.from(direction));
});

test('the engine writes the fixture’s own text', () => {
	const file = readBakedLight(fixture('probe-grid'));
	if (file.kind !== 'probe-grid') throw new Error('the file is not a probe grid');
	expect(writeBakedProbeGrid(file.grid)).toBe(fixture('probe-grid'));
});

test('a grid that the engine bakes writes the format and reads back the same', () => {
	const scene = {
		raycastBatchFaces(
			_rays: Float32Array,
			_options: unknown,
			hits: RaycastBatchHits,
			backFacing: Uint8Array,
		) {
			hits.distances.fill(-1);
			backFacing.fill(0);
		},
	} as unknown as Scene;
	const sh = new Float32Array(27);
	sh.set([1, 2, 3]);
	const environment = new Environment(
		{ handle: 1 } as unknown as Texture,
		1,
		1,
		'rgb9e5ufloat',
		sh,
	);
	const grid = bakeProbes(scene, {
		box: { min: [0, 0, 0], max: [1, 1, 1] },
		spacing: 1,
		samples: 8,
		environment,
	}).finish();
	expect(grid.counts).toEqual([2, 2, 2]);
	const file = readBakedLight(writeBakedProbeGrid(grid));
	if (file.kind !== 'probe-grid') throw new Error('the text is not a probe grid');
	expect(Array.from(file.grid.origin)).toEqual(Array.from(grid.origin));
	expect(Array.from(file.grid.spacing)).toEqual(Array.from(grid.spacing));
	expect(file.grid.counts).toEqual(grid.counts);
	expect(Array.from(file.grid.coefficients)).toEqual(Array.from(grid.coefficients));
});

test('a grid with a live bounce says so in its file, and an older reader refuses it', () => {
	const file = readBakedLight(fixture('probe-grid'));
	if (file.kind !== 'probe-grid') throw new Error('the file is not a probe grid');
	expect(file.grid.liveBounce).toBe(false);
	const { origin, spacing, counts, coefficients, validity } = file.grid;
	// The sky by direction: a share, then how far it leans along three axes, down included.
	const sky = Float32Array.from({ length: validity.length * 4 }, (_, k) => (k % 4 ? -0.25 : 0.5));
	const live = writeBakedProbeGrid(
		new LightProbeGridData(origin, spacing, counts, coefficients, validity, sky, true),
	);
	const back = readBakedLight(live);
	if (back.kind !== 'probe-grid') throw new Error('the text is not a probe grid');
	expect(back.grid.liveBounce).toBe(true);
	expect(Array.from(back.grid.skyVisibility)).toEqual(Array.from(sky));
	expect(Array.from(back.grid.coefficients)).toEqual(Array.from(coefficients));
	// Its numbers are 16-bit floats, as the GPU keeps them.
	expect(atob(JSON.parse(live).coefficients).length).toBe(coefficients.length * 2);
	const third = back.grid.coefficients.map((value) => value / 3);
	const { counts: size, validity: open } = back.grid;
	const texels = (from: Float32Array) => {
		const [w, h, d] = gridTexels(size);
		const out = new Uint16Array(w * h * d * 4);
		packProbes(size, from, open, sky, out, toHalfFloat, true);
		return Array.from(out);
	};
	const again = readBakedLight(
		writeBakedProbeGrid(new LightProbeGridData(origin, spacing, size, third, open, sky, true)),
	);
	if (again.kind !== 'probe-grid') throw new Error('the text is not a probe grid');
	expect(texels(again.grid.coefficients)).toEqual(texels(third));
	// A reader without the feature draws no wrong light: it names the feature and stops.
	expect(() => requireFeatures(JSON.parse(live))).toThrow('"live-bounce"');
});

test('a live grid with fixed bounce writes and reads its second block', () => {
	const file = readBakedLight(fixture('probe-grid'));
	if (file.kind !== 'probe-grid') throw new Error('the file is not a probe grid');
	const { origin, spacing, counts, coefficients, validity } = file.grid;
	const probes = counts[0] * counts[1] * counts[2];
	const sky = new Float32Array(probes * 4).fill(0.25);
	const fixed = Float32Array.from({ length: probes * 12 }, (_, k) => (k % 5) * 0.25 - 0.5);
	const live = writeBakedProbeGrid(
		new LightProbeGridData(origin, spacing, counts, coefficients, validity, sky, true, fixed),
	);
	const parsed = JSON.parse(live);
	expect(parsed.requires).toEqual(['live-bounce', 'fixed-bounce', 'half-float']);
	expect(typeof parsed.fixedCoefficients).toBe('string');
	const back = readBakedLight(live);
	if (back.kind !== 'probe-grid') throw new Error('the text is not a probe grid');
	expect(back.grid.fixedCoefficients).toBeDefined();
	expect(Array.from(back.grid.fixedCoefficients!)).toEqual(Array.from(fixed));
	expect(Array.from(back.grid.coefficients)).toEqual(Array.from(coefficients));
	// Its texture uses the fixed layout, with the second block beside the probes.
	const [w, h, d] = gridTexels(counts, true);
	expect(back.grid.texels().length).toBe(w * h * d * 4);
	// A fixed block belongs to a live grid, and must be named in requires.
	const plain = writeBakedProbeGrid(
		new LightProbeGridData(origin, spacing, counts, coefficients, validity, sky, true),
	);
	expect(readBakedLight(plain).kind).toBe('probe-grid');
	// A plain grid refuses fixed coefficients at construction, at texture pack and at write.
	const plainSky = new Float32Array(probes);
	expect(
		() =>
			new LightProbeGridData(
				origin,
				spacing,
				counts,
				coefficients,
				validity,
				plainSky,
				false,
				fixed,
			),
	).toThrow('fixed coefficients');
	const mistaken = new LightProbeGridData(
		origin,
		spacing,
		counts,
		coefficients,
		validity,
		plainSky,
	);
	mistaken.fixedCoefficients = fixed;
	expect(() => mistaken.texels()).toThrow('fixed coefficients');
	expect(() => writeBakedProbeGrid(mistaken)).toThrow('fixed coefficients');
	expect(() =>
		writeBakedProbeGrid(
			new LightProbeGridData(
				origin,
				spacing,
				counts,
				coefficients,
				validity,
				sky,
				true,
				new Float32Array(probes * 12 - 1),
			),
		),
	).toThrow('fixed coefficients');
	const withoutFeature = live.replace('"fixed-bounce",', '');
	expect(() => readBakedLight(withoutFeature)).toThrow('fixedCoefficients');
	const withoutBlock = live.replace(/,\n\t"fixedCoefficients": "[^"]*"/, '');
	expect(() => readBakedLight(withoutBlock)).toThrow('no fixedCoefficients');
	const withoutLive = live.replace('"live-bounce",', '');
	expect(() => readBakedLight(withoutLive)).toThrow('without "live-bounce"');
});

test('a grid that holds later bounces names the feature, and an older file reads without it', () => {
	const file = readBakedLight(fixture('probe-grid'));
	if (file.kind !== 'probe-grid') throw new Error('the file is not a probe grid');
	expect(file.grid.laterBounces).toBe(false);
	file.grid.laterBounces = true;
	const text = writeBakedProbeGrid(file.grid);
	expect(JSON.parse(text).requires).toEqual(['later-bounces']);
	const back = readBakedLight(text);
	expect(back.kind === 'probe-grid' && back.grid.laterBounces).toBe(true);
	// The mark reaches the texture, which carries it to the scene.
	const textures = { fromVolumeData: () => ({}), remakesWith: () => {} } as unknown as Textures;
	const marked = (grid: LightProbeGridData) => grid.toTexture(textures).laterBounces;
	expect(marked(file.grid)).toBe(true);
	file.grid.laterBounces = false;
	expect(marked(file.grid)).toBe(false);
});

test('a version that the engine does not read is named', () => {
	expect(refusal(changed('probe-grid', 'version', '2'))).toBe(
		'its version is 2, and a probe grid takes version 1.',
	);
	expect(refusal(fixture('probe-grid').replace('"version": 1,', ''))).toBe('it has no version');
	expect(refusal(changed('light-map', 'version', '3'))).toBe(
		'its version is 3, and a light map takes version 2.',
	);
	expect(refusal(changed('light-map', 'version', '1'))).toBe(
		'its version is 1, and a light map takes version 2.',
	);
	expect(refusal(changed('light-map', 'version', '"2"'))).toBe(
		'its version is "2", and a light map takes version 2.',
	);
});

test('a version window reads its oldest and current majors, and refuses a neighbour', () => {
	const file = (version: number) => ({ version });
	// The next breaking change leaves the present major readable beside the new one.
	expect(() => requireVersion(file(3), 'a light map', 3, 2)).not.toThrow();
	expect(() => requireVersion(file(2), 'a light map', 3, 2)).not.toThrow();
	expect(() => requireVersion(file(1), 'a light map', 3, 2)).toThrow(
		'its version is 1, and a light map takes version 2 or 3.',
	);
	expect(() => requireVersion(file(4), 'a light map', 3, 2)).toThrow(
		'its version is 4, and a light map takes version 2 or 3.',
	);
	// A window wider than one step names its ends.
	expect(() => requireVersion(file(1), 'a light map', 4, 2)).toThrow(
		'its version is 1, and a light map takes versions 2 to 4.',
	);
});

test('a file that requires a feature this reader lacks is refused, and names it', () => {
	const withRequires = (requires: string) =>
		fixture('light-map').replace('"radianceFile"', `"requires": ${requires},\n\t"radianceFile"`);
	expect(refusal(withRequires('["a-new-member"]'))).toBe(
		'it requires the "a-new-member" feature, which this reader does not understand',
	);
	// An empty list, or no list, requires nothing.
	expect(readBakedLight(withRequires('[]')).kind).toBe('light-map');
	expect(readBakedLight(fixture('light-map')).kind).toBe('light-map');
	expect(refusal(withRequires('"a-new-member"'))).toBe(
		'its requires is "a-new-member", and it takes a list of feature names',
	);
	expect(refusal(withRequires('[1]'))).toBe('its requires holds 1, and every feature is a name');
});

test('a file of another kind or another format is named', () => {
	expect(refusal(changed('probe-grid', 'format', '"other"'))).toBe(
		'it is not a null3D baked light file: its format is "other", not "null3d.baked-light"',
	);
	expect(refusal(fixture('probe-grid').replace(/\t"format": "[^"]*",\n/, ''))).toBe(
		'it has no format member',
	);
	expect(refusal(changed('probe-grid', 'kind', '"mesh"'))).toBe(
		'its kind is "mesh"; it takes "probe-grid" or "light-map"',
	);
	expect(refusal('[]')).toBe('it does not hold a JSON object');
	expect(refusal('not json at all')).toStartWith('it is not JSON');
});

test('a file that stops early is named as cut short', () => {
	expect(refusal(fixture('probe-grid').slice(0, 120))).toBe(
		'its text stops before its JSON is complete, so the file is cut short',
	);
	expect(refusal(fixture('light-map').slice(0, 80))).toBe(
		'its text stops before its JSON is complete, so the file is cut short',
	);
});

test('a wrong element count is named with both counts', () => {
	// A grid whose coefficients hold one float fewer per probe than the counts need.
	expect(refusal(changed('probe-grid', 'coefficients', `"${floats([1, 2, 3])}"`))).toBe(
		'its coefficients hold 3 floats, and 2 x 2 x 2 probes of 12 need 96',
	);
	// A coefficient payload that is not a whole number of floats.
	const bytes = btoa(String.fromCharCode(1, 2, 3, 4, 5));
	expect(refusal(changed('probe-grid', 'coefficients', `"${bytes}"`))).toBe(
		'its coefficients hold 5 bytes, not a whole number of 4-byte floats',
	);
	// A light map's payload files must hold exactly the bytes that its metadata names.
	const file = readBakedLight(fixture('light-map'));
	if (file.kind !== 'light-map') throw new Error('the file is not a light map');
	expect(() => readLightMapPayloads(file, new ArrayBuffer(3))).toThrow(
		'its "radiance.bin" holds 3 bytes, and 2 x 2 texels of 3 bytes need 12',
	);
	expect(() => readLightMapPayloads(file, payload('radiance.bin'), new ArrayBuffer(6))).toThrow(
		'its "direction.bin" holds 6 bytes, and 1 x 1 texels of 3 bytes need 3',
	);
});

test('a payload that is not base64 is named', () => {
	expect(refusal(changed('probe-grid', 'coefficients', '"not base64!"'))).toBe(
		'its coefficients is not base64',
	);
	expect(refusal(fixture('probe-grid').replace(/,\n\t"coefficients": "[^"]*"/, ''))).toBe(
		'its coefficients is missing',
	);
});

test('a placement or a size that a grid cannot take is named', () => {
	expect(refusal(changed('probe-grid', 'counts', '[1, 2, 2]'))).toBe(
		'its counts give 1 probe along x, and a grid takes 2 or more',
	);
	expect(refusal(changed('probe-grid', 'counts', '[2, 3.5, 2]'))).toBe(
		'its counts are not three whole numbers',
	);
	expect(refusal(changed('probe-grid', 'counts', '[2, 2, 300]'))).toBe(
		'its counts give 300 probes along z, more than the 62 that a grid holds',
	);
	expect(refusal(changed('probe-grid', 'spacing', '[1, 0, 1]'))).toBe(
		'its spacing along y is 0, and it takes a number above 0',
	);
	expect(refusal(changed('probe-grid', 'origin', '[0, "up", 0]'))).toBe(
		'its origin is not three finite numbers',
	);
	expect(refusal(changed('light-map', 'width', '0'))).toBe(
		'its width is 0, and it takes a whole number of 1 or more',
	);
	expect(refusal(changed('light-map', 'height', '8192'))).toBe(
		'its height is 8192, more than the 4096 texels that a texture may have',
	);
	expect(refusal(changed('light-map', 'encoding', '"rgb16"'))).toBe(
		'its encoding is "rgb16"; it takes "rgb8" or "rgba16float"',
	);
	expect(refusal(changed('light-map', 'scale', '-1'))).toBe(
		'its scale is -1, and it takes a finite number of 0 or more',
	);
	expect(refusal(changed('light-map', 'directionWidth', '0'))).toBe(
		'its directionWidth is 0, and it takes a whole number of 1 or more',
	);
	expect(refusal(changed('light-map', 'radianceFile', '""'))).toBe(
		'its radianceFile is "", and it takes a file name',
	);
});

test("the asset tool's light-map reader refuses each file that the engine's loader refuses, with its message", () => {
	const refused = [
		changed('light-map', 'version', '3'),
		fixture('light-map').replace('"version": 2,', ''),
		changed('light-map', 'format', '"other"'),
		fixture('light-map').replace(/\t"format": "[^"]*",\n/, ''),
		changed('light-map', 'kind', '"mesh"'),
		fixture('probe-grid'),
		'[]',
		'not json at all',
		fixture('light-map').slice(0, 80),
		changed('light-map', 'width', '0'),
		changed('light-map', 'width', '2.5'),
		changed('light-map', 'height', '8192'),
		changed('light-map', 'encoding', '"rgb16"'),
		changed('light-map', 'scale', '-1'),
		changed('light-map', 'scale', '"1"'),
		changed('light-map', 'directionWidth', '0'),
		changed('light-map', 'directionHeight', '4097'),
		changed('light-map', 'radianceFile', '""'),
		changed('light-map', 'directionFile', '5'),
	];
	/** The message of the refusal that `read` gives for `text`. */
	const message = (read: (text: string) => unknown, text: string) => {
		try {
			read(text);
		} catch (error) {
			return (error as Error).message;
		}
		throw new Error(`the text was read: ${text.slice(0, 60)}`);
	};
	const messages = refused.map((text) => message((t) => readBakedLight(t, 'light-map'), text));
	expect(new Set(messages).size).toBe(refused.length);
	expect(refused.map((text) => message(stats.readLightMap, text))).toEqual(messages);
	// The two read a file that they take alike, with every member kept.
	const text = fixture('light-map');
	expect(stats.readLightMap(text)).toEqual(readBakedLight(text, 'light-map') as BakedLightMapFile);
	// The payloads go through one function, so a size fault is one refusal.
	expect(stats.readLightMapPayloads).toBe(readLightMapPayloads);
	expect<number>(LIGHT_MAP_LONGEST_SIDE).toBe(FILE_LIMITS.textureSide);
});

test('an rgba16float light map holds half floats', () => {
	const halves = new Uint8Array(2 * 2 * 8);
	const view = new DataView(halves.buffer);
	// Four texels of red at a half float of 1, green at 0.5, blue at 0.25 and alpha of 1.
	const red = 0x3c00;
	const green = 0x3800;
	const blue = 0x3400;
	const white = 0x3c00;
	for (let texel = 0; texel < 4; texel++)
		[red, green, blue, white].forEach((value, channel) => {
			view.setUint16(texel * 8 + channel * 2, value, true);
		});
	const file = readBakedLight(changed('light-map', 'encoding', '"rgba16float"'));
	if (file.kind !== 'light-map') throw new Error('the file is not a light map');
	const map = readLightMapPayloads(file, halves.buffer, payload('direction.bin'), [1, 1]);
	expect(map.radiance.length).toBe(32);
	expect(new DataView(map.radiance.buffer).getUint16(0, true)).toBe(red);
	expect(new DataView(map.radiance.buffer).getUint16(2, true)).toBe(green);
});

test('a grid file refuses a mask that does not cover every probe, or a value outside 0 to 1', () => {
	const written = JSON.parse(
		writeBakedProbeGrid(
			new LightProbeGridData(
				new Float32Array([0, 0, 0]),
				new Float32Array([1, 1, 1]),
				[2, 2, 2],
				new Float32Array(96),
				new Float32Array(8).fill(1),
				new Float32Array(8),
			),
		),
	);
	const base64 = (values: number[]) => {
		const bytes = new Uint8Array(values.length * 4);
		const view = new DataView(bytes.buffer);
		values.forEach((value, at) => {
			view.setFloat32(at * 4, value, true);
		});
		return btoa(String.fromCharCode(...bytes));
	};
	written.validity = base64([1, 1, 1, 1]);
	expect(() => readBakedLight(JSON.stringify(written))).toThrow(
		'its validity holds 4 floats, and 8 probes need 8',
	);
	written.validity = base64(Array(8).fill(2));
	expect(() => readBakedLight(JSON.stringify(written))).toThrow(
		'its validity holds 2 at index 0, and it takes a number from 0 to 1',
	);
});

test('a grid writes the values that LightProbeGridData holds', () => {
	const coefficients = new Float32Array(96);
	coefficients[0] = 1;
	coefficients[1] = 2;
	coefficients[2] = 4;
	const validity = new Float32Array(8).fill(1);
	validity[3] = 0;
	const skyVisibility = new Float32Array(8).fill(0.5);
	skyVisibility[5] = 0;
	const grid = new LightProbeGridData(
		new Float32Array([-1, 0, 2]),
		new Float32Array([0.5, 1, 2]),
		[2, 2, 2],
		coefficients,
		validity,
		skyVisibility,
	);
	const text = writeBakedProbeGrid(grid);
	expect(text).toContain('"origin": [-1, 0, 2]');
	expect(text).toContain('"spacing": [0.5, 1, 2]');
	const file = readBakedLight(text);
	if (file.kind !== 'probe-grid') throw new Error('the text is not a probe grid');
	expect(Array.from(file.grid.coefficients.subarray(0, 4))).toEqual([1, 2, 4, 0]);
	expect(Array.from(file.grid.validity)).toEqual([1, 1, 1, 0, 1, 1, 1, 1]);
	expect(Array.from(file.grid.skyVisibility)).toEqual([0.5, 0.5, 0.5, 0.5, 0.5, 0, 0.5, 0.5]);
});

test('a grid file without the masks reads as one that counted the sky in its coefficients', () => {
	const written = JSON.parse(
		writeBakedProbeGrid(
			new LightProbeGridData(
				new Float32Array([0, 0, 0]),
				new Float32Array([1, 1, 1]),
				[2, 2, 2],
				new Float32Array(96),
				new Float32Array(8).fill(1),
				new Float32Array(8).fill(1),
			),
		),
	);
	delete written.validity;
	delete written.skyVisibility;
	const file = readBakedLight(JSON.stringify(written));
	if (file.kind !== 'probe-grid') throw new Error('the text is not a probe grid');
	// Every probe is valid, and no probe adds the live sky, which its coefficients already hold.
	expect(Array.from(file.grid.validity)).toEqual(Array(8).fill(1));
	expect(Array.from(file.grid.skyVisibility)).toEqual(Array(8).fill(0));
});
