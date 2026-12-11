import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshGPUInstancing, KHRNodeVisibility } from '@gltf-transform/extensions';
import { halfToFloat, toHalfFloat } from '@null3d/baked-light/half-float';
import {
	DEFAULT_LIGHT_MAP_PADDING,
	readLightMap,
	readLightMapPayloads,
	srgbLinearTable,
} from '@null3d/baked-light/payload';
import { directionWeight, NEAR_BLACK_RADIANCE } from '@null3d/baked-light/stats';
import { run as assets } from '../assets.js';
import { readMap } from './light-map-file.js';
import { directionStats, modelMesh } from './lightmap.js';
import { mappingText } from './lightmap-encode.js';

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
 * true, a quad above it whose coordinates lie outside the atlas. An occluder with `occluderUvs`
 * false carries no light map coordinates at all, as a wall that blocks light needs none.
 */
async function writeModel(
	name: string,
	bounds: { min: [number, number]; max: [number, number] },
	occluder = false,
	occluderUvs = true,
): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const quad = (y: number, uvs: number[], normals: number[], withUvs = true) => {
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
		const primitive = doc
			.createPrimitive()
			.setAttribute('POSITION', positions)
			.setAttribute('NORMAL', normal)
			.setIndices(indices);
		return withUvs ? primitive.setAttribute('TEXCOORD_1', uv) : primitive;
	};
	const { min, max } = bounds;
	const mesh = doc
		.createMesh()
		.addPrimitive(
			quad(0, [min[0], min[1], max[0], min[1], max[0], max[1], min[0], max[1]], [0, 1, 0]),
		);
	if (occluder) mesh.addPrimitive(quad(1, [2, 2, 2, 2, 2, 2, 2, 2], [0, 1, 0], occluderUvs));
	doc.createScene().addChild(doc.createNode().setMesh(mesh));
	const file = join(scratch, name);
	await new NodeIO().write(file, doc);
	return file;
}

/** A model whose one chart mesh a single node draws at three places with EXT_mesh_gpu_instancing. */
async function writeInstancedModel(name: string): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const positions = doc
		.createAccessor()
		.setType('VEC3')
		.setArray(new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]))
		.setBuffer(buffer);
	const uv = doc
		.createAccessor()
		.setType('VEC2')
		.setArray(new Float32Array([0.2, 0.2, 0.8, 0.2, 0.8, 0.8, 0.2, 0.8]))
		.setBuffer(buffer);
	const indices = doc
		.createAccessor()
		.setType('SCALAR')
		.setArray(new Uint32Array([0, 1, 2, 0, 2, 3]))
		.setBuffer(buffer);
	const primitive = doc
		.createPrimitive()
		.setAttribute('POSITION', positions)
		.setAttribute('TEXCOORD_1', uv)
		.setIndices(indices);
	const mesh = doc.createMesh('instanced').addPrimitive(primitive);
	const node = doc.createNode('instanced-node').setMesh(mesh);
	const instancing = doc.createExtension(EXTMeshGPUInstancing);
	const translations = doc
		.createAccessor()
		.setType('VEC3')
		.setArray(new Float32Array([0, 0, 0, 2, 0, 0, 4, 0, 0]))
		.setBuffer(buffer);
	node.setExtension(
		'EXT_mesh_gpu_instancing',
		instancing.createInstancedMesh().setAttribute('TRANSLATION', translations),
	);
	doc.createScene().addChild(node);
	const file = join(scratch, name);
	await new NodeIO().registerExtensions([EXTMeshGPUInstancing]).write(file, doc);
	return file;
}

/** A light list beside the model. */
function writeLights(name: string, lights: unknown[]): string {
	const file = join(scratch, name);
	writeFileSync(file, JSON.stringify({ lights }));
	return file;
}

/**
 * A model with two named nodes, each a quad with its own light map coordinates: `target` covers
 * the left half of the atlas and `extra` the right half.
 */
async function writeTwoNodeModel(name: string): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const quad = (uvs: number[], x: number) => {
		const positions = doc
			.createAccessor()
			.setType('VEC3')
			.setArray(new Float32Array([x, 0, -1, x + 1, 0, -1, x + 1, 0, 1, x, 0, 1]))
			.setBuffer(buffer);
		const normal = doc
			.createAccessor()
			.setType('VEC3')
			.setArray(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]))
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
	const target = doc
		.createNode('target')
		.setMesh(doc.createMesh().addPrimitive(quad([0, 0, 0.5, 0, 0.5, 1, 0, 1], -1)));
	const extra = doc
		.createNode('extra')
		.setMesh(doc.createMesh().addPrimitive(quad([0.5, 0, 1, 0, 1, 1, 0.5, 1], 0)));
	const scene = doc.createScene();
	scene.addChild(target);
	scene.addChild(extra);
	const file = join(scratch, name);
	await new NodeIO().write(file, doc);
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

	it('takes an explicit scale, so the EXR keeps its own units', async () => {
		const model = await writeModel('scaled.gltf', { min: [0, 0], max: [1, 1] });
		const output = join(scratch, 'scaled.json');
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
				'--scale',
				'1',
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		expect(metadata.scale).toBe(1);
		const payload = bytes(join(scratch, metadata.radianceFile));
		const halves = new Uint16Array(payload.buffer, payload.byteOffset, payload.length / 2);
		// A half float holds the EXR's value to its own precision, at the scale the tool was given.
		for (const [x, y] of [
			[2, 10],
			[7, 3],
			[15, 30],
		] as const) {
			for (let channel = 0; channel < 3; channel++) {
				const expected = fixtureLight(x, y, channel);
				const value = halfToFloat(halves[(y * 21 + x) * 4 + channel] as number);
				expect(Math.abs(value - expected)).toBeLessThanOrEqual(
					Math.max(2e-3, Math.abs(expected) * 1e-3),
				);
			}
		}
		// A scale of 0 cannot hold the division, so the tool refuses it.
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'zero.json'),
				'--gltf',
				model,
				'--scale',
				'0',
			]),
		).toBe(1);
		expect(error).toHaveBeenCalledWith(expect.stringContaining('--scale'));
	});

	it('takes an explicit scale for a caustic tail', async () => {
		const model = await writeModel('caustic.gltf', { min: [0, 0], max: [1, 1] });
		const table = srgbLinearTable();
		const median = { x: 10, y: 18 };
		const raw = fixtureLight(median.x, median.y, 0);
		const encode = async (name: string, options: string[]) => {
			const output = join(scratch, name);
			expect(
				await assets(['lightmap', 'encode', RADIANCE, output, '--gltf', model, ...options]),
			).toBe(0);
			const metadata = JSON.parse(readFileSync(output, 'utf8'));
			const payload = bytes(join(scratch, metadata.radianceFile));
			const byte = payload[(median.y * 21 + median.x) * 3] as number;
			const scale = metadata.scale;
			return { byte, scale, value: (table[byte] as number) * scale };
		};
		// The fixture's 5000 spike bounds the scale at either percentile, so the median's byte
		// falls below the encoder's floor and each byte step is huge.
		for (const percentile of ['99.9', '99.5']) {
			const bounded = await encode(`caustic-${percentile}.json`, ['--percentile', percentile]);
			expect(bounded.byte).toBeLessThan(8);
		}
		// The explicit scale keeps the body of the map, and the spike clips. The median's byte
		// stays above the floor, and the file's scale gives the EXR's value back within one step.
		const scaled = await encode('caustic-scale.json', ['--scale', '4.5']);
		expect(scaled.byte).toBeGreaterThanOrEqual(8);
		const step =
			((table[Math.min(255, scaled.byte + 1)] as number) - (table[scaled.byte] as number)) *
			scaled.scale;
		expect(Math.abs(scaled.value - raw)).toBeLessThanOrEqual(step * 0.51 + 1e-6);
	});

	it('restricts the chart mask to the named scene nodes', async () => {
		const model = await writeTwoNodeModel('include.gltf');
		const lit = (payload: Uint8Array, x: number, y: number) => {
			const at = (y * 21 + x) * 3;
			return (
				(payload[at] as number) + (payload[at + 1] as number) + (payload[at + 2] as number) > 0
			);
		};
		const all = join(scratch, 'include-all.json');
		expect(await assets(['lightmap', 'encode', RADIANCE, all, '--gltf', model])).toBe(0);
		const allMetadata = JSON.parse(readFileSync(all, 'utf8'));
		const allPayload = bytes(join(scratch, allMetadata.radianceFile));
		// Without a restriction both chart-bearing nodes are in the mask.
		expect(lit(allPayload, 2, 18)).toBe(true);
		expect(lit(allPayload, 18, 18)).toBe(true);
		const only = join(scratch, 'include-target.json');
		expect(
			await assets(['lightmap', 'encode', RADIANCE, only, '--gltf', model, '--include', 'target']),
		).toBe(0);
		const onlyMetadata = JSON.parse(readFileSync(only, 'utf8'));
		const onlyPayload = bytes(join(scratch, onlyMetadata.radianceFile));
		// The named node's half stays lit, and the other node's half is outside the mask.
		expect(lit(onlyPayload, 2, 18)).toBe(true);
		expect(lit(onlyPayload, 18, 18)).toBe(false);
		// A name that matches no drawn node is refused, so a typo cannot shrink the mask silently.
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'include-missing.json'),
				'--gltf',
				model,
				'--include',
				'missing',
			]),
		).toBe(1);
		expect(error).toHaveBeenCalledWith(expect.stringContaining('include name'));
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

	it('reads point, spot and area lights with their ranges', async () => {
		const model = await writeModel('kinds.gltf', { min: [0, 0], max: [1, 1] });
		const lights = writeLights('kinds-lights.json', [
			{ type: 'point', position: [-1, 2, 0], intensity: 5, range: 10 },
			{
				type: 'spot',
				position: [1, 2, 0],
				direction: [0, -1, 0],
				intensity: 5,
				range: 10,
				innerConeAngle: 0.2,
				outerConeAngle: 0.5,
			},
			{
				type: 'area',
				position: [0, 2, 1],
				direction: [0, -1, 0],
				intensity: 5,
				range: 10,
				width: 1,
				height: 1,
				samples: 2,
			},
		]);
		const output = join(scratch, 'kinds-direction.json');
		expect(
			await assets(['lightmap', 'direction', model, output, '--size', '8', '--lights', lights]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		expect(metadata.extras.lights).toBe(3);
	});

	it('cuts a spot at its range, and --no-range-cut drops the cut', async () => {
		const model = await writeModel('range.gltf', { min: [0, 0], max: [1, 1] });
		const lights = writeLights('range-lights.json', [
			{
				type: 'spot',
				position: [0, 10, 0],
				direction: [0, -1, 0],
				intensity: 1,
				range: 1,
				outerConeAngle: 0.5,
			},
		]);
		const cut = join(scratch, 'range-cut.json');
		expect(
			await assets(['lightmap', 'direction', model, cut, '--size', '8', '--lights', lights]),
		).toBe(0);
		const cutMetadata = JSON.parse(readFileSync(cut, 'utf8'));
		expect(directionStats(bytes(join(scratch, cutMetadata.file))).zero).toBe(8 * 8);
		const open = join(scratch, 'range-open.json');
		expect(
			await assets([
				'lightmap',
				'direction',
				model,
				open,
				'--size',
				'8',
				'--lights',
				lights,
				'--no-range-cut',
			]),
		).toBe(0);
		const openMetadata = JSON.parse(readFileSync(open, 'utf8'));
		expect(openMetadata.extras.rangeCut).toBe(false);
		expect(directionStats(bytes(join(scratch, openMetadata.file))).zero).toBe(0);
	});

	it('turns a z-up light list into the scene frame', async () => {
		const model = await writeModel('zup.gltf', { min: [0, 0], max: [1, 1] });
		const up = writeLights('up-lights.json', [
			{ type: 'point', position: [0, 2, 0], intensity: 10 },
		]);
		// The same place in Blender's z-up frame: above the quad.
		const zup = writeLights('zup-lights.json', [
			{ type: 'point', position: [0, 0, 2], intensity: 10 },
		]);
		const yUp = join(scratch, 'up-direction.json');
		const zUp = join(scratch, 'zup-direction.json');
		expect(await assets(['lightmap', 'direction', model, yUp, '--size', '8', '--lights', up])).toBe(
			0,
		);
		expect(
			await assets([
				'lightmap',
				'direction',
				model,
				zUp,
				'--size',
				'8',
				'--lights',
				zup,
				'--lights-axis',
				'z-up',
			]),
		).toBe(0);
		const yMetadata = JSON.parse(readFileSync(yUp, 'utf8'));
		const zMetadata = JSON.parse(readFileSync(zUp, 'utf8'));
		expect(zMetadata.extras.lightsAxis).toBe('z-up');
		expect(
			Buffer.from(bytes(join(scratch, zMetadata.file))).equals(
				Buffer.from(bytes(join(scratch, yMetadata.file))),
			),
		).toBe(true);
		// The frame option describes a light list, so it needs one.
		expect(
			await assets([
				'lightmap',
				'direction',
				model,
				join(scratch, 'axis-only.json'),
				'--lights-axis',
				'z-up',
			]),
		).toBe(1);
		expect(error).toHaveBeenCalledWith(expect.stringContaining('--lights-axis'));
	});
});

describe('the Blender-made fixture', () => {
	const folder = join(import.meta.dir, '../../../../tests/pages/assets/light/lightmap-bake');

	/**
	 * The bake's analytic light at a texel, as E/pi: the irradiance that the 200 W point light at
	 * (0.8, 0.8, 1.5) gives a white floor 2 m across. The floor's v = 0 edge is +y, so texel (x, y)
	 * centres at u = (x + 0.5) / 32, v = (y + 0.5) / 32, and the world place is (2u - 1, 1 - 2v).
	 * Worked out from the geometry, never from a file.
	 */
	const analytic = (x: number, y: number): number => {
		const at = [((x + 0.5) / 32) * 2 - 1, 1 - ((y + 0.5) / 32) * 2];
		const [dx, dy, dz] = [(at[0] as number) - 0.8, (at[1] as number) - 0.8, -1.5];
		const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
		return ((200 / (4 * Math.PI * distance * distance)) * (1.5 / distance)) / Math.PI;
	};

	/** The texel that the bake lights brightest, over the floor corner below the light. */
	const TEXEL = { x: 28, y: 3 };

	/**
	 * A payload texel's linear light: the sRGB byte decoded by the table and multiplied by the
	 * file's scale, and the change that one more byte makes, both in linear light.
	 */
	function decoded(file: string, metadata: { radianceFile: string; width: number; scale: number }) {
		const table = srgbLinearTable();
		const payload = bytes(join(file, metadata.radianceFile));
		const at = (TEXEL.y * metadata.width + TEXEL.x) * 3;
		const byte = payload[at] as number;
		return {
			value: (table[byte] as number) * metadata.scale,
			step: ((table[Math.min(255, byte + 1)] as number) - (table[byte] as number)) * metadata.scale,
		};
	}

	it('holds linear radiance, so the encoded texel matches the analytic light', async () => {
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
		const expected = analytic(TEXEL.x, TEXEL.y);
		const encoded = decoded(scratch, metadata);
		// The 8-bit file cannot store the analytic value exactly: the nearest byte is within half a
		// step of it, at the file's scale, and the derivation is within a tenth of a percent.
		expect(Math.abs(encoded.value - expected)).toBeLessThanOrEqual(
			encoded.step * 0.51 + expected * 1e-3,
		);
		// The committed payload holds the same light, so a stale fixture fails this check.
		const committed = JSON.parse(readFileSync(join(folder, 'light-map.json'), 'utf8'));
		const stored = decoded(folder, committed);
		expect(Math.abs(stored.value - expected)).toBeLessThanOrEqual(
			stored.step * 0.51 + expected * 1e-3,
		);
	});

	it('shows the display-encoded mode: an sRGB-saved EXR encodes far too dark', async () => {
		// The same bake saved through the display transform, as Blender's plain image save does. A
		// reader takes its bytes as linear, so every value lands short of the analytic light.
		const output = join(scratch, 'blender-srgb.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				join(folder, 'radiance-srgb.exr'),
				output,
				'--gltf',
				join(folder, 'model.glb'),
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const expected = analytic(TEXEL.x, TEXEL.y);
		const encoded = decoded(scratch, metadata);
		expect(encoded.value).toBeLessThan(expected * 0.7);
	});

	it("keeps the bake's row order: the brightest texel is in the first payload row", async () => {
		const output = join(scratch, 'blender-row.json');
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
		const encoded = bytes(join(scratch, metadata.radianceFile));
		// The light stands over the floor corner near the +y edge, which a glTF model samples at
		// v = 0, the first payload row. Its texel lies just down that edge, at v = 0.1, so the bake's
		// brightest texel is in the top quarter, at the right. A reader that turned the rows over
		// would put it in the bottom quarter instead.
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
		expect(brightest.y).toBeLessThan(metadata.height / 4);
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

/** A model whose light map coordinates are the given triangles, one primitive, no indices. */
async function writeTriangles(name: string, triangles: number[][][]): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const corners = triangles.flat();
	const position = doc
		.createAccessor()
		.setType('VEC3')
		.setArray(new Float32Array(corners.flatMap(([u, v]) => [u ?? 0, v ?? 0, 0])))
		.setBuffer(buffer);
	const uv = doc
		.createAccessor()
		.setType('VEC2')
		.setArray(new Float32Array(corners.flatMap(([u, v]) => [u ?? 0, v ?? 0])))
		.setBuffer(buffer);
	const primitive = doc
		.createPrimitive()
		.setAttribute('POSITION', position)
		.setAttribute('TEXCOORD_1', uv);
	doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(primitive)));
	const file = join(scratch, name);
	await new NodeIO().write(file, doc);
	return file;
}

/** A mesh of one primitive to write into a model: its corners, mode, indices, and whether a node draws it. */
interface PrimitiveSpec {
	corners: number[][];
	mode?: 0 | 1 | 4;
	indices?: number[];
	drawn?: boolean;
}

/** A model of the given primitives, each as a mesh that a node draws unless `drawn` is false. */
async function writePrimitiveModel(name: string, primitives: PrimitiveSpec[]): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const scene = doc.createScene();
	primitives.forEach((spec, index) => {
		const primitive = doc
			.createPrimitive()
			.setAttribute(
				'POSITION',
				doc
					.createAccessor()
					.setType('VEC3')
					.setArray(new Float32Array(spec.corners.flatMap(([u, v]) => [u ?? 0, v ?? 0, 0])))
					.setBuffer(buffer),
			)
			.setAttribute(
				'TEXCOORD_1',
				doc
					.createAccessor()
					.setType('VEC2')
					.setArray(new Float32Array(spec.corners.flatMap(([u, v]) => [u ?? 0, v ?? 0])))
					.setBuffer(buffer),
			);
		if (spec.mode !== undefined) primitive.setMode(spec.mode);
		if (spec.indices)
			primitive.setIndices(
				doc
					.createAccessor()
					.setType('SCALAR')
					.setArray(new Uint32Array(spec.indices))
					.setBuffer(buffer),
			);
		const mesh = doc.createMesh(`mesh-${index}`).addPrimitive(primitive);
		if (spec.drawn !== false) scene.addChild(doc.createNode(`node-${index}`).setMesh(mesh));
	});
	const file = join(scratch, name);
	await new NodeIO().write(file, doc);
	return file;
}

describe('the encoder options', () => {
	it('lifts every covered texel to --min-radiance and records the floor', async () => {
		const model = await writeModel('floor.gltf', { min: [0.25, 0.25], max: [0.75, 0.75] });
		const output = join(scratch, 'floor.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				output,
				'--gltf',
				model,
				'--min-radiance',
				'0.5',
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		expect(metadata.minRadiance).toBeCloseTo(0.5, 6);
		const radiance = bytes(join(scratch, metadata.radianceFile));
		const table = srgbLinearTable();
		for (let y = 9; y <= 27; y++) {
			for (let x = 5; x <= 15; x++) {
				const at = (y * 21 + x) * 3;
				const most = Math.max(
					radiance[at] as number,
					radiance[at + 1] as number,
					radiance[at + 2] as number,
				);
				expect(most).toBeGreaterThan(0);
				expect((table[most] as number) * metadata.scale).toBeGreaterThanOrEqual(0.5 * 0.999);
			}
		}
	});

	it('refuses a page whose charts overlap or have no area under --require-unique-uvs', async () => {
		const clean = await writeTriangles('unique-clean.gltf', [
			[
				[0.2, 0.2],
				[0.8, 0.2],
				[0.8, 0.8],
			],
		]);
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'unique-clean.json'),
				'--gltf',
				clean,
				'--require-unique-uvs',
			]),
		).toBe(0);
		const triangle = [
			[0.2, 0.2],
			[0.8, 0.2],
			[0.8, 0.8],
		];
		const overlap = await writeTriangles('unique-overlap.gltf', [triangle, triangle]);
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'unique-overlap.json'),
				'--gltf',
				overlap,
				'--require-unique-uvs',
			]),
		).toBe(1);
		const message = String(error.mock.calls.at(-1)?.[0]);
		expect(message).toContain('overlaps another');
		// The refusal names the chart's model, not the radiance EXR beside it.
		expect(message).toContain('unique-overlap.gltf');
		expect(message).not.toContain('exr-none-half');
		const collapsed = await writeTriangles('unique-collapsed.gltf', [
			[
				[0.2, 0.2],
				[0.5, 0.5],
				[0.8, 0.8],
			],
		]);
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'unique-collapsed.json'),
				'--gltf',
				collapsed,
				'--require-unique-uvs',
			]),
		).toBe(1);
		expect(String(error.mock.calls.at(-1)?.[0])).toContain('has no area');
	});

	it('judges unique charts across instanced copies, not each drawn copy', async () => {
		const model = await writeInstancedModel('unique-instanced.gltf');
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'unique-instanced.json'),
				'--gltf',
				model,
				'--require-unique-uvs',
			]),
		).toBe(0);
	});

	it('leaves an occluder without the set out of the uniqueness check', async () => {
		const model = await writeModel(
			'unique-occluder.gltf',
			{ min: [0.2, 0.2], max: [0.8, 0.8] },
			true,
			false,
		);
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'unique-occluder.json'),
				'--gltf',
				model,
				'--require-unique-uvs',
			]),
		).toBe(0);
	});

	it('leaves an undrawn mesh out of the uniqueness check', async () => {
		const triangle = [
			[0.2, 0.2],
			[0.8, 0.2],
			[0.8, 0.8],
		];
		const model = await writePrimitiveModel('unique-unused.gltf', [
			{ corners: triangle },
			{ corners: triangle, drawn: false },
		]);
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'unique-unused.json'),
				'--gltf',
				model,
				'--require-unique-uvs',
			]),
		).toBe(0);
	});

	it('leaves points and lines out of the uniqueness check', async () => {
		const triangle = [
			[0.2, 0.2],
			[0.8, 0.2],
			[0.8, 0.8],
		];
		for (const [name, mode] of [
			['points', 0],
			['lines', 1],
		] as const) {
			const model = await writePrimitiveModel(`unique-${name}.gltf`, [
				{ corners: triangle },
				{ corners: triangle, mode },
			]);
			expect(
				await assets([
					'lightmap',
					'encode',
					RADIANCE,
					join(scratch, `unique-${name}.json`),
					'--gltf',
					model,
					'--require-unique-uvs',
				]),
			).toBe(0);
		}
	});

	it('leaves a stitched join that names a vertex twice out of the uniqueness check', async () => {
		const model = await writePrimitiveModel('unique-stitch.gltf', [
			{
				corners: [
					[0.2, 0.2],
					[0.8, 0.2],
					[0.8, 0.8],
				],
				indices: [0, 1, 2, 0, 0, 1],
			},
		]);
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'unique-stitch.json'),
				'--gltf',
				model,
				'--require-unique-uvs',
			]),
		).toBe(0);
	});

	it('refuses an overlap that shares one 3D vertex under --require-unique-uvs', async () => {
		const model = await writeTriangles('unique-shared-vertex.gltf', [
			[
				[0.2, 0.2],
				[0.8, 0.2],
				[0.5, 0.8],
			],
			[
				[0.2, 0.2],
				[0.35, 0.25],
				[0.3, 0.35],
			],
		]);
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'unique-shared-vertex.json'),
				'--gltf',
				model,
				'--require-unique-uvs',
			]),
		).toBe(1);
		expect(String(error.mock.calls.at(-1)?.[0])).toContain('overlaps another');
	});

	it('reads a page mask given twice as one chart owner', async () => {
		const model = await writeTriangles('unique-mask-owner.gltf', [
			[
				[0.2, 0.2],
				[0.8, 0.2],
				[0.8, 0.8],
			],
		]);
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				join(scratch, 'unique-mask-twice.json'),
				'--page-mask',
				model,
				'--page-mask',
				model,
				'--require-unique-uvs',
			]),
		).toBe(0);
	});

	it('refuses a --min-radiance floor at or above the atlas peak instead of flattening it', async () => {
		const model = await writeModel('floor-peak.gltf', { min: [0, 0], max: [1, 1] });
		const output = join(scratch, 'floor-peak.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				output,
				'--gltf',
				model,
				'--min-radiance',
				'6000',
			]),
		).toBe(1);
		expect(String(error.mock.calls.at(-1)?.[0])).toContain("at or above the atlas's brightest");
	});

	it('sets the scale from the peak when it drives, keeps the variation, and clears the floor', async () => {
		// A chart over the left of the atlas leaves out its single 5,000 texel, so the peak is the
		// wave's own maximum.
		const model = await writeModel('floor-peak-scale.gltf', { min: [0, 0], max: [0.3, 1] });
		const output = join(scratch, 'floor-peak-scale.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				output,
				'--gltf',
				model,
				'--percentile',
				'0',
				'--min-radiance',
				'3.8',
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const table = srgbLinearTable();
		const radiance = bytes(join(scratch, metadata.radianceFile));
		let covered = 0;
		let saturated = 0;
		for (let texel = 0; texel < metadata.width * metadata.height; texel++) {
			const at = texel * 3;
			const most = Math.max(
				radiance[at] as number,
				radiance[at + 1] as number,
				radiance[at + 2] as number,
			);
			// A texel outside the chart stays exactly zero.
			if (most === 0) continue;
			covered++;
			if (most === 255) saturated++;
			// The floor lift writes the widest channel at or above the floor's decoded value.
			expect((table[most] as number) * metadata.scale).toBeGreaterThanOrEqual(3.8 * 0.999);
		}
		expect(covered).toBeGreaterThan(0);
		expect(saturated).toBeLessThan(covered);
		// The atlas peak (~4.03) sets the scale, not the percentile's mapping (~3.76).
		expect(metadata.scale).toBeGreaterThan(3.9);
		expect(metadata.scale).toBeLessThan(4.1);
		const printed = log.mock.calls.map((call) => String(call[0])).join('\n');
		expect(printed).toContain('the peak set the scale');
		expect(printed).not.toContain('the floor set the scale');
		expect(printed).not.toContain('maps to 0.9 target');
	});

	it('describes the stored mapping, and never calls a lit atlas black', () => {
		// A lit atlas whose percentile is 0: the peak sets the scale, not the all-black branch.
		const lit = mappingText({ percentile: 0, floor: 0.002428, scale: 1, peak: 1 }, 0.9, 0);
		expect(lit).toContain('the peak set the scale');
		expect(lit).not.toContain('holds no lit texel');
		// An all-black atlas: the floor sets the scale.
		const black = mappingText({ percentile: 0, floor: 5, scale: 5, peak: 0 }, 0.9, 0);
		expect(black).toContain('the covered atlas holds no lit texel');
		expect(black).toContain('5.000 linear set the scale');
		// A percentile below the floor prints the post-lift value that the payload stores.
		const lifted = mappingText({ percentile: 0.3, floor: 1, scale: 2, peak: 2 }, 0.9, 0);
		expect(lifted).toContain('is lifted to the floor and maps to 0.5');
	});

	it('uses the peak for a lit atlas whose percentile is zero, and leaves the peak unclamped', async () => {
		const folder = join(import.meta.dir, '../../../../tests/pages/assets/light/lightmap-bake');
		const output = join(scratch, 'lit-zero.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				join(folder, 'radiance.exr'),
				output,
				'--gltf',
				join(folder, 'model.glb'),
				'--percentile',
				'0',
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		// The atlas peak is 2.249; the percentile's own mapping would be about 0.341.
		expect(metadata.scale).toBeCloseTo(2.249, 2);
		const table = srgbLinearTable();
		const payload = bytes(join(scratch, metadata.radianceFile));
		let brightest = 0;
		for (let at = 0; at < payload.length; at += 3)
			brightest = Math.max(
				brightest,
				payload[at] as number,
				payload[at + 1] as number,
				payload[at + 2] as number,
			);
		expect(brightest).toBe(255);
		// The peak decodes to its own value, so the scale did not clamp it.
		expect((table[255] as number) * metadata.scale).toBeCloseTo(2.249, 2);
		const printed = log.mock.calls.map((call) => String(call[0])).join('\n');
		expect(printed).not.toContain('holds no lit texel');
		expect(printed).toContain('the peak set the scale');
	});

	it('prints the post-lift mapping for a percentile below the floor', async () => {
		const folder = join(import.meta.dir, '../../../../tests/pages/assets/light/lightmap-bake');
		const output = join(scratch, 'lit-lifted.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				join(folder, 'radiance.exr'),
				output,
				'--gltf',
				join(folder, 'model.glb'),
				'--percentile',
				'0',
				'--min-radiance',
				'1',
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const table = srgbLinearTable();
		const payload = bytes(join(scratch, metadata.radianceFile));
		let covered = 0;
		for (let at = 0; at < payload.length; at += 3) {
			const most = Math.max(
				payload[at] as number,
				payload[at + 1] as number,
				payload[at + 2] as number,
			);
			// A texel outside the chart stays exactly zero.
			if (most === 0) continue;
			covered++;
			expect((table[most] as number) * metadata.scale).toBeGreaterThanOrEqual(1 * 0.999);
		}
		expect(covered).toBeGreaterThan(0);
		// The percentile is below the floor, so the line prints the floor's stored value.
		const stored = Number((1 / metadata.scale).toPrecision(4));
		const printed = log.mock.calls.map((call) => String(call[0])).join('\n');
		expect(printed).toContain(`is lifted to the floor and maps to ${stored}`);
		expect(printed).not.toContain('holds no lit texel');
	});

	it('prints the post-lift value when the percentile drove the scale', async () => {
		const folder = join(import.meta.dir, '../../../../tests/pages/assets/light/lightmap-bake');
		const output = join(scratch, 'drove-lifted.json');
		// The percentile's mapping sets the scale, but the floor lifts every covered texel above
		// the target, so the line must print the stored value, not the target.
		expect(
			await assets([
				'lightmap',
				'encode',
				join(folder, 'radiance.exr'),
				output,
				'--gltf',
				join(folder, 'model.glb'),
				'--percentile',
				'95',
				'--min-radiance',
				'2.248',
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const table = srgbLinearTable();
		const payload = bytes(join(scratch, metadata.radianceFile));
		const stored = Number(((metadata.minRadiance as number) / metadata.scale).toPrecision(4));
		const printed = log.mock.calls.map((call) => String(call[0])).join('\n');
		expect(printed).toContain(`is lifted to the floor and maps to ${stored}`);
		expect(printed).not.toContain('maps to 0.9 target');
		// The payload holds the floor value: its widest byte decodes to at least the floor, within
		// one sRGB step of it.
		let widest = 0;
		for (let at = 0; at < payload.length; at += 3)
			widest = Math.max(
				widest,
				payload[at] as number,
				payload[at + 1] as number,
				payload[at + 2] as number,
			);
		const decoded = (table[widest] as number) * metadata.scale;
		const step =
			((table[Math.min(255, widest + 1)] as number) - (table[widest] as number)) * metadata.scale;
		expect(decoded).toBeGreaterThanOrEqual(metadata.minRadiance * 0.999);
		expect(decoded - metadata.minRadiance).toBeLessThanOrEqual(step + 1e-6);
	});

	it('reports the floor that the encoder recorded', async () => {
		const model = await writeModel('floor-recorded.gltf', { min: [0.25, 0.25], max: [0.75, 0.75] });
		const output = join(scratch, 'floor-recorded.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				output,
				'--gltf',
				model,
				'--min-radiance',
				'0.5',
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		const map = readMap(output, 8).report;
		expect(map.file?.minRadiance).toBeCloseTo(metadata.minRadiance, 6);
		expect(map.file?.minRadiance).toBeCloseTo(0.5, 6);
	});

	it('masks a shared page from every --page-mask model', async () => {
		const left = await writeModel('page-left.gltf', { min: [0, 0], max: [0.3, 1] });
		const right = await writeModel('page-right.gltf', { min: [0.7, 0], max: [1, 1] });
		const output = join(scratch, 'page.json');
		expect(
			await assets([
				'lightmap',
				'encode',
				RADIANCE,
				output,
				'--page-mask',
				left,
				'--page-mask',
				right,
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		expect(metadata.extras.sources.pageMask).toHaveLength(2);
		expect(metadata.extras.sources.gltf).toBeUndefined();
		const radiance = bytes(join(scratch, metadata.radianceFile));
		const lit = (x: number) => {
			for (let y = 0; y < 37; y++) {
				const at = (y * 21 + x) * 3;
				if (radiance[at] || radiance[at + 1] || radiance[at + 2]) return true;
			}
			return false;
		};
		expect(lit(2)).toBe(true);
		expect(lit(18)).toBe(true);
		expect(lit(10)).toBe(false);
	});
});

describe('the baked-light v2 contract', () => {
	it('states the load-time ring, the near-black line, the direction guard and the weight', () => {
		// The loader pads each lit island by this many texels unless a load names another ring.
		expect(DEFAULT_LIGHT_MAP_PADDING).toBe(8);
		// The near-black line is midway between the decodes of sRGB bytes 7 and 8.
		const table = srgbLinearTable();
		expect(NEAR_BLACK_RADIANCE).toBeCloseTo(((table[7] as number) + (table[8] as number)) / 2, 12);
		// With the mesh's own normal the weight is 1, and the guard mirrors a direction below the
		// surface into the surface's hemisphere.
		const out = new Float64Array(3);
		const normal = [0, 1, 0];
		expect(directionWeight(out, [0, 1, 0], normal, normal)).toBeCloseTo(1, 12);
		directionWeight(out, [0, -1, 0], normal, normal);
		expect(out[1]).toBeCloseTo(1, 12);
	});

	it('encodes, reports and loads a page with a known chart, floor and direction', async () => {
		const model = await writeModel('contract.gltf', { min: [0.25, 0.25], max: [0.75, 0.75] });
		const lights = writeLights('contract-lights.json', [
			{ type: 'point', position: [0, 2, 0], intensity: 10 },
		]);
		const direction = join(scratch, 'contract-direction.json');
		expect(
			await assets(['lightmap', 'direction', model, direction, '--size', '8', '--lights', lights]),
		).toBe(0);
		const output = join(scratch, 'contract.json');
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
				'--min-radiance',
				'0.05',
			]),
		).toBe(0);
		const metadata = JSON.parse(readFileSync(output, 'utf8'));
		expect(metadata.minRadiance).toBeCloseTo(0.05, 6);
		// The loader reads the file as the engine does: the radiance at the chart's texel clears the
		// floor, and the direction points up the surface's normal.
		const file = readLightMap(readFileSync(output, 'utf8'));
		if (file.directionFile === undefined)
			throw new Error('the encoded light map names no direction file');
		const radiance = bytes(join(scratch, file.radianceFile));
		const signedDirection = bytes(join(scratch, file.directionFile));
		const levels = readLightMapPayloads(
			file,
			radiance.buffer.slice(radiance.byteOffset, radiance.byteOffset + radiance.byteLength),
			signedDirection.buffer.slice(
				signedDirection.byteOffset,
				signedDirection.byteOffset + signedDirection.byteLength,
			),
			[4, 4],
			DEFAULT_LIGHT_MAP_PADDING,
		);
		const table = srgbLinearTable();
		const at = (18 * 21 + 10) * 3;
		expect((table[levels.radiance[at] as number] as number) * file.scale).toBeGreaterThanOrEqual(
			0.05 * 0.999,
		);
		// The light stands over the chart's middle, so the direction at a texel beside it points up
		// with a small lean toward the light.
		const directionAt = (2 * 4 + 2) * 3;
		expect(levels.direction?.[directionAt + 1]).toBeGreaterThan(100);
		expect(Math.abs(levels.direction?.[directionAt] ?? 0)).toBeLessThanOrEqual(40);
		// The report accepts the same page.
		expect(
			await assets(['lightmap-report', '--map', output, '--mesh', model, '--threshold', '1']),
		).toBe(0);
	});
});

describe('hidden geometry', () => {
	/** A quad at height `y` with light map coordinates that cover the atlas. */
	function quad(doc: Document, buffer: ReturnType<Document['createBuffer']>, y: number) {
		const positions = doc
			.createAccessor()
			.setType('VEC3')
			.setArray(new Float32Array([-1, y, -1, 1, y, -1, 1, y, 1, -1, y, 1]))
			.setBuffer(buffer);
		const uv = doc
			.createAccessor()
			.setType('VEC2')
			.setArray(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]))
			.setBuffer(buffer);
		const indices = doc
			.createAccessor()
			.setType('SCALAR')
			.setArray(new Uint32Array([0, 1, 2, 0, 2, 3]))
			.setBuffer(buffer);
		return doc
			.createPrimitive()
			.setAttribute('POSITION', positions)
			.setAttribute('TEXCOORD_1', uv)
			.setIndices(indices);
	}

	it('keeps a hidden face in the encode mask but out of the direction occluder', () => {
		const doc = new Document();
		const buffer = doc.createBuffer();
		const scene = doc.createScene();
		scene.addChild(
			doc.createNode('floor').setMesh(doc.createMesh('floor').addPrimitive(quad(doc, buffer, 0))),
		);
		const visibility = doc.createExtension(KHRNodeVisibility);
		const hidden = doc
			.createNode('hidden')
			.setMesh(doc.createMesh('hidden').addPrimitive(quad(doc, buffer, 1)));
		hidden.setExtension('KHR_node_visibility', visibility.createVisibility().setVisible(false));
		scene.addChild(hidden);
		// The floor draws two triangles; the direction tracer leaves the hidden face out, and the
		// encode mask keeps it so the bake's chart stays masked.
		expect(modelMesh(doc, 1).indices.length / 3).toBe(2);
		expect(modelMesh(doc, 1, { includeHidden: true }).indices.length / 3).toBe(4);
	});
});
