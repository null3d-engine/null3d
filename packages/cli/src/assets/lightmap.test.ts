import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { halfToFloat, toHalfFloat } from '../../../engine/baked-light/half-float.js';
import {
	readLightMap,
	readLightMapPayloads,
	srgbLinearTable,
} from '../../../engine/baked-light/payload.js';
import { run as assets } from '../assets.js';
import { directionStats } from './lightmap.js';

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
const warn = spyOn(console, 'warn').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
	warn.mockClear();
});

const scratch = mkdtempSync(join(tmpdir(), 'null3d-lightmap-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
	error.mockRestore();
	warn.mockRestore();
});

const environments = join(import.meta.dir, '../../../../tests/pages/assets/environments');
const RADIANCE = join(environments, 'exr-none-half.exr');

/** The engine's OpenEXR fixture's light at a texel, as `exr.rs` wrote it. */
function fixtureLight(x: number, y: number, channel: number): number {
	if (x === 7 && y === 3) return 5000 + channel;
	const wave = Math.abs(Math.sin(x * 0.37 + y * 0.21 + channel));
	return halfToFloat(toHalfFloat(wave * 4 + 0.01 * (channel + 1)));
}

/**
 * A model with a flat quad whose light map coordinates cover `bounds`, and, when `occluder` is
 * true, a quad above it whose coordinates lie outside the atlas.
 */
async function writeModel(
	name: string,
	bounds: { min: [number, number]; max: [number, number] },
	occluder = false,
): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const quad = (y: number, uvs: number[], normals: number[]) => {
		const positions = doc
			.createAccessor()
			.setType('VEC3')
			.setArray(new Float32Array([-1, y, -1, 1, y, -1, 1, y, 1, -1, y, 1]))
			.setBuffer(buffer);
		const normal = doc
			.createAccessor()
			.setType('VEC3')
			.setArray(new Float32Array([...normals, ...normals, ...normals, ...normals]))
			.setBuffer(buffer);
		const uv = doc
			.createAccessor()
			.setType('VEC2')
			.setArray(new Float32Array(uvs))
			.setBuffer(buffer);
		const indices = doc
			.createAccessor()
			.setType('SCALAR')
			.setArray(new Uint32Array([0, 1, 2, 0, 2, 3]))
			.setBuffer(buffer);
		return doc
			.createPrimitive()
			.setAttribute('POSITION', positions)
			.setAttribute('NORMAL', normal)
			.setAttribute('TEXCOORD_1', uv)
			.setIndices(indices);
	};
	const { min, max } = bounds;
	const mesh = doc
		.createMesh()
		.addPrimitive(
			quad(0, [min[0], min[1], max[0], min[1], max[0], max[1], min[0], max[1]], [0, 1, 0]),
		);
	if (occluder) mesh.addPrimitive(quad(1, [2, 2, 2, 2, 2, 2, 2, 2], [0, 1, 0]));
	doc.createScene().addChild(doc.createNode().setMesh(mesh));
	const file = join(scratch, name);
	await new NodeIO().write(file, doc);
	return file;
}

/** A light list beside the model. */
function writeLights(name: string, lights: unknown[]): string {
	const file = join(scratch, name);
	writeFileSync(file, JSON.stringify({ lights }));
	return file;
}

const bytes = (file: string) => new Uint8Array(readFileSync(file));

/** A signed byte of a direction payload. */
const signed = (byte: number) => (byte > 127 ? byte - 256 : byte);

describe('assets lightmap encode', () => {
	it('writes the metadata and payloads, fills outside the chart, and keeps every chart texel lit', async () => {
		const model = await writeModel('fill.gltf', { min: [0.25, 0.25], max: [0.75, 0.75] });
		const output = join(scratch, 'fill.json');
		expect(await assets(['lightmap', 'encode', RADIANCE, output, '--gltf', model])).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		expect(metadata).toMatchObject({
			format: 'null3d.baked-light',
			version: 2,
			kind: 'light-map',
			width: 21,
			height: 37,
			encoding: 'rgb8',
		});
		expect(metadata.generator).toStartWith('null3D asset tool');
		expect(metadata.extras.sources.radiance.sha256).toHaveLength(64);
		expect(metadata.extras.sources.gltf.sha256).toHaveLength(64);
		const radiance = bytes(join(scratch, metadata.radianceFile));
		expect(radiance.length).toBe(21 * 37 * 3);
		const table = srgbLinearTable();
		const scale = metadata.scale;
		// Outside the chart is exactly zero, so the loader's padding fills it.
		for (let y = 0; y < 37; y++) {
			for (let x = 0; x < 21; x++) {
				const inside = x >= 5 && x <= 15 && y >= 9 && y <= 27;
				if (inside) continue;
				const at = (y * 21 + x) * 3;
				expect([radiance[at], radiance[at + 1], radiance[at + 2]]).toEqual([0, 0, 0]);
			}
		}
		// Every chart texel's brightest channel is above the engine's near-black line.
		for (let y = 9; y <= 27; y++) {
			for (let x = 5; x <= 15; x++) {
				const at = (y * 21 + x) * 3;
				const most = Math.max(
					radiance[at] as number,
					radiance[at + 1] as number,
					radiance[at + 2] as number,
				);
				expect((table[most] as number) * scale).toBeGreaterThanOrEqual((table[8] as number) * 0.99);
			}
		}
	});

	it('normalises at the percentile, so a decoded value times the scale gives the EXR back', async () => {
		const model = await writeModel('round.gltf', { min: [0, 0], max: [1, 1] });
		const output = join(scratch, 'round.json');
		expect(
			await assets(['lightmap', 'encode', RADIANCE, output, '--gltf', model, '--percentile', '50']),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const radiance = bytes(join(scratch, metadata.radianceFile));
		const table = srgbLinearTable();
		const scale = metadata.scale;
		// A texel below the percentile and above the floor comes back within one 8-bit step.
		for (const [x, y] of [
			[2, 10],
			[10, 20],
			[15, 30],
		] as const) {
			for (let channel = 0; channel < 3; channel++) {
				const byte = radiance[(y * 21 + x) * 3 + channel] as number;
				const expected = fixtureLight(x, y, channel);
				const step = ((table[Math.min(255, byte + 1)] as number) - (table[byte] as number)) * scale;
				expect(Math.abs((table[byte] as number) * scale - expected)).toBeLessThanOrEqual(
					step * 0.51 + 1e-6,
				);
			}
		}
		// The brightest texel is the table's last row of the image: row 3, not row 33.
		expect(radiance[(3 * 21 + 7) * 3]).toBe(255);
		expect(radiance[(33 * 21 + 7) * 3]).toBeLessThan(255);
	});
});

describe('assets lightmap direction', () => {
	it('points every covered texel at one light', async () => {
		const model = await writeModel('one.gltf', { min: [0, 0], max: [1, 1] });
		const lights = writeLights('one-lights.json', [
			{ type: 'point', position: [0, 2, 0], intensity: 10, range: 0 },
		]);
		const output = join(scratch, 'one-direction.json');
		expect(
			await assets(['lightmap', 'direction', model, output, '--size', '8', '--lights', lights]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		expect(metadata).toMatchObject({
			format: 'null3d.lightmap-direction',
			version: 1,
			width: 8,
			height: 8,
			axis: 'y-up',
		});
		const direction = bytes(join(scratch, metadata.file));
		expect(direction.length).toBe(8 * 8 * 3);
		for (let texel = 0; texel < 8 * 8; texel++) {
			const y = direction[texel * 3 + 1] as number;
			expect(y).toBeGreaterThan(100);
			expect(Math.abs(signed(direction[texel * 3] as number))).toBeLessThanOrEqual(y);
		}
	});

	it('cancels the tangent of two equal opposite lights', async () => {
		const model = await writeModel('opposite.gltf', { min: [0, 0], max: [1, 1] });
		const lights = writeLights('opposite-lights.json', [
			{ type: 'point', position: [-2, 2, 0], intensity: 10 },
			{ type: 'point', position: [2, 2, 0], intensity: 10 },
		]);
		const output = join(scratch, 'opposite-direction.json');
		expect(
			await assets(['lightmap', 'direction', model, output, '--size', '8', '--lights', lights]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const direction = bytes(join(scratch, metadata.file));
		// The center texel's x axis cancels; its light is straight up.
		const center = (4 * 8 + 4) * 3;
		expect(Math.abs(signed(direction[center] as number))).toBeLessThanOrEqual(16);
		expect(direction[center + 1] as number).toBeGreaterThan(120);
	});

	it('leaves a blocked texel zero', async () => {
		const model = await writeModel('blocked.gltf', { min: [0, 0], max: [1, 1] }, true);
		const lights = writeLights('blocked-lights.json', [
			{ type: 'point', position: [0, 2, 0], intensity: 10 },
		]);
		const output = join(scratch, 'blocked-direction.json');
		expect(
			await assets(['lightmap', 'direction', model, output, '--size', '8', '--lights', lights]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const direction = bytes(join(scratch, metadata.file));
		expect(directionStats(direction).zero).toBe(direction.length / 3);
	});
});

describe('the Blender-made fixture', () => {
	const folder = join(import.meta.dir, '../../../../tests/pages/assets/light/lightmap-bake');
	it("re-encodes the committed EXR to the committed payload, and keeps the bake's row order", async () => {
		const output = join(scratch, 'blender.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				join(folder, 'radiance.exr'),
				output,
				'--gltf',
				join(folder, 'model.glb'),
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const committed = JSON.parse(readFileSync(join(folder, 'light-map.json'), 'utf8'));
		expect(metadata.scale).toBe(committed.scale);
		expect([metadata.width, metadata.height, metadata.encoding]).toEqual([
			committed.width,
			committed.height,
			committed.encoding,
		]);
		const encoded = bytes(join(scratch, metadata.radianceFile));
		expect(Buffer.from(encoded).equals(readFileSync(join(folder, committed.radianceFile)))).toBe(
			true,
		);
		// The light stands over the floor's +x, +y corner, which a glTF model samples at v = 0, the
		// first payload row. The Blender bake's brightest texel must therefore be in the top row at
		// the right, not the bottom row: the reader and the encoder never turn the rows over.
		let brightest = { value: -1, x: 0, y: 0 };
		for (let y = 0; y < metadata.height; y++) {
			for (let x = 0; x < metadata.width; x++) {
				const at = (y * metadata.width + x) * 3;
				const value = Math.max(
					encoded[at] as number,
					encoded[at + 1] as number,
					encoded[at + 2] as number,
				);
				if (value > brightest.value) brightest = { value, x, y };
			}
		}
		expect(brightest.y).toBe(0);
		expect(brightest.x).toBeGreaterThan(metadata.width / 2);
	});
	it('exports the light map on the second texture coordinate set', () => {
		const glb = readFileSync(join(folder, 'model.glb'));
		const length = glb.readUInt32LE(12);
		const json = JSON.parse(glb.subarray(20, 20 + length).toString('utf8'));
		const attributes = json.meshes[0].primitives[0].attributes;
		expect(attributes.TEXCOORD_1).toBeDefined();
		expect(attributes.TEXCOORD_2).toBeUndefined();
	});
	it('writes a file that the engine reads', () => {
		const text = readFileSync(join(folder, 'light-map.json'), 'utf8');
		const file = readLightMap(text);
		const radiance = readFileSync(join(folder, file.radianceFile));
		const levels = readLightMapPayloads(
			file,
			radiance.buffer.slice(radiance.byteOffset, radiance.byteOffset + radiance.byteLength),
		);
		expect(levels.width).toBe(32);
		expect(levels.height).toBe(32);
		expect(levels.radiance.length).toBe(32 * 32 * 3);
	});
});

describe('light kinds and encodings', () => {
	it('reads a directional light along its direction across the whole atlas', async () => {
		const model = await writeModel('sun.gltf', { min: [0, 0], max: [1, 1] });
		const lights = writeLights('sun-lights.json', [
			{ type: 'directional', direction: [0, -1, 0], intensity: 1 },
		]);
		const output = join(scratch, 'sun-direction.json');
		expect(
			await assets(['lightmap', 'direction', model, output, '--size', '8', '--lights', lights]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const direction = bytes(join(scratch, metadata.file));
		for (let texel = 0; texel < 8 * 8; texel++) {
			const x = signed(direction[texel * 3] as number);
			const y = signed(direction[texel * 3 + 1] as number);
			const z = signed(direction[texel * 3 + 2] as number);
			expect([x, y, z]).toEqual([0, 127, 0]);
		}
	});

	it('writes an rgba16float payload that the engine reads', async () => {
		const model = await writeModel('half.gltf', { min: [0, 0], max: [1, 1] });
		const output = join(scratch, 'half.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				output,
				'--gltf',
				model,
				'--encoding',
				'rgba16float',
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		expect(metadata.encoding).toBe('rgba16float');
		const payload = bytes(join(scratch, metadata.radianceFile));
		expect(payload.length).toBe(21 * 37 * 8);
		const file = readLightMap(readFileSync(output, 'utf8'));
		const levels = readLightMapPayloads(
			file,
			payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
		);
		expect(levels.radiance.length).toBe(21 * 37 * 8);
	});

	it("takes the direction tool's payload back through the encoder", async () => {
		const model = await writeModel('roundtrip.gltf', { min: [0, 0], max: [1, 1] });
		const lights = writeLights('roundtrip-lights.json', [
			{ type: 'point', position: [0, 2, 0], intensity: 10 },
		]);
		const direction = join(scratch, 'roundtrip-direction.json');
		expect(
			await assets(['lightmap', 'direction', model, direction, '--size', '8', '--lights', lights]),
		).toBe(0);
		const output = join(scratch, 'roundtrip.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				output,
				'--gltf',
				model,
				'--direction',
				direction,
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const encoded = bytes(join(scratch, metadata.directionFile));
		const tool = JSON.parse(readFileSync(direction, 'utf8'));
		const raw = bytes(join(dirname(direction), tool.file));
		expect(encoded.length).toBe(raw.length);
		// The tool already clamped and quantized; re-encoding may move a step at most.
		for (let at = 0; at < raw.length; at++)
			expect(
				Math.abs(signed(encoded[at] as number) - signed(raw[at] as number)),
			).toBeLessThanOrEqual(2);
	});
});
