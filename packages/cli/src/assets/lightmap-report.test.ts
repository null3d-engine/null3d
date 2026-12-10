import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import {
	EXTMeshGPUInstancing,
	EXTMeshoptCompression,
	KHRNodeVisibility,
} from '@gltf-transform/extensions';
import { halfToFloat, toHalfFloat } from '@null3d/baked-light/half-float';
import { srgbLinearTable } from '@null3d/baked-light/payload';
import {
	directionLevelSize,
	type LightMapFile,
	lightMapFindings,
	lightMapReport,
	lightMapShape,
	NEAR_BLACK_RADIANCE,
	radianceStats,
	readLightMap,
	readLightMapPayloads,
	SHORT_DIRECTION,
} from '@null3d/baked-light/stats';
import { type LightMapSpec, writeLightMap } from '../../../../tests/lib/light-map-files.ts';
import { writeMeshoptCopies } from '../../../../tests/lib/meshopt-names.ts';
import { run as assets } from '../assets.js';
import { readMap } from './light-map-file.js';
import {
	LISTED_HOLES,
	LISTED_NODES,
	type LightmapReport,
	triangleSamples,
	worstHoles,
} from './lightmap-report.js';
import { glTFIO } from './pipeline.js';

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
// The model reader warns of the Needle extension that it does not know, which the command reads
// from the model's JSON.
const warn = spyOn(console, 'warn').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
	warn.mockClear();
});

const scratch = mkdtempSync(join(tmpdir(), 'null3d-lightmap-report-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
	error.mockRestore();
	warn.mockRestore();
});

/** Writes a light map into the scratch folder, and returns the metadata's path. */
const writeMap = (name: string, spec: LightMapSpec) => writeLightMap(scratch, name, spec);

interface NodeSpec {
	name: string;
	/** Each corner's texture coordinates, three corners per triangle. */
	corners: number[][];
	/** The set that holds the coordinates, 1 unless named. */
	set?: 0 | 1;
	/** Every vertex's normal, [0, 0, 1] unless named; null writes none. */
	normal?: number[] | null;
	rotation?: number[];
	scale?: number[];
	/**
	 * A Needle MeshRenderer's light map index, as it stands, and lightmapScaleOffset. Without an
	 * index the renderer names none.
	 */
	needle?: { index?: unknown; x?: number; y?: number; z?: number; w?: number };
	hidden?: boolean;
	/** The translations of the node's copies, with EXT_mesh_gpu_instancing. */
	copies?: number[][];
}

/** Writes a .gltf model with a node and a mesh for each entry, and returns its path. */
async function writeModel(name: string, nodes: NodeSpec[]): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const scene = doc.createScene();
	const floats = (type: 'VEC2' | 'VEC3', values: number[]) =>
		doc.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(buffer);
	const visibility = doc.createExtension(KHRNodeVisibility);
	const instancing = doc.createExtension(EXTMeshGPUInstancing);
	for (const spec of nodes) {
		const primitive = doc
			.createPrimitive()
			.setAttribute(
				'POSITION',
				floats(
					'VEC3',
					spec.corners.flatMap(([u, v]) => [u ?? 0, v ?? 0, 0]),
				),
			)
			.setAttribute(`TEXCOORD_${spec.set ?? 1}`, floats('VEC2', spec.corners.flat()));
		if (spec.normal !== null)
			primitive.setAttribute(
				'NORMAL',
				floats(
					'VEC3',
					spec.corners.flatMap(() => spec.normal ?? [0, 0, 1]),
				),
			);
		const node = doc
			.createNode(spec.name)
			.setMesh(doc.createMesh(`${spec.name}-mesh`).addPrimitive(primitive));
		if (spec.rotation) node.setRotation(spec.rotation as [number, number, number, number]);
		if (spec.scale) node.setScale(spec.scale as [number, number, number]);
		if (spec.hidden)
			node.setExtension('KHR_node_visibility', visibility.createVisibility().setVisible(false));
		if (spec.copies)
			node.setExtension(
				'EXT_mesh_gpu_instancing',
				instancing
					.createInstancedMesh()
					.setAttribute('TRANSLATION', floats('VEC3', spec.copies.flat())),
			);
		scene.addChild(node);
	}
	const io = new NodeIO().registerExtensions([KHRNodeVisibility, EXTMeshGPUInstancing]);
	const { json, resources } = await io.writeJSON(doc, { basename: name });
	nodes.forEach((spec, k) => {
		if (!spec.needle) return;
		const { index, x, y, z, w } = spec.needle;
		const jsonNode = (json.nodes ?? [])[k] as Record<string, unknown>;
		jsonNode.extensions = {
			...(jsonNode.extensions as object | undefined),
			NEEDLE_components: {
				builtin_components: [
					{ name: 'MeshRenderer', lightmapIndex: index, lightmapScaleOffset: { x, y, z, w } },
				],
			},
		};
		json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), 'NEEDLE_components'])];
	});
	for (const [uri, bytes] of Object.entries(resources)) writeFileSync(join(scratch, uri), bytes);
	const path = join(scratch, `${name}.gltf`);
	writeFileSync(path, JSON.stringify(json));
	return path;
}

/** A quad's two triangles from (u0, v0) to (u1, v1), sharing the diagonal from the first corner. */
const quad = (u0: number, v0: number, u1: number, v1: number) => [
	[u0, v0],
	[u1, v0],
	[u1, v1],
	[u0, v0],
	[u1, v1],
	[u0, v1],
];

/** A small triangle whose centroid lies at (u, v), and which holds no other texel centre. */
const dot = (u: number, v: number, size: number) => [
	[u - size, v - size],
	[u + size, v - size],
	[u, v + 2 * size],
];

/** Runs `assets lightmap-report` with a JSON report, and returns its exit code, text and report. */
async function report(...args: string[]) {
	const path = join(scratch, `report-${Math.random().toString(36).slice(2)}.json`);
	const code = await assets(['lightmap-report', ...args, '--report', path]);
	const out = log.mock.calls.map((call) => String(call[0])).join('\n');
	let json: LightmapReport | undefined;
	try {
		json = JSON.parse(readFileSync(path, 'utf8'));
	} catch {
		json = undefined;
	}
	return { code, out, report: json as LightmapReport };
}

/** The bytes of a file in the scratch folder, as the loader's reader takes them. */
function bytesOf(name: string): ArrayBuffer {
	const held = readFileSync(join(scratch, name));
	return held.buffer.slice(held.byteOffset, held.byteOffset + held.byteLength) as ArrayBuffer;
}

/**
 * A map without a direction as the engine's loader reads it, through the shared reader that the
 * loader calls: the file, and the radiance of the file and of the padded level.
 */
function loaderRead(path: string, padding: number) {
	const file: LightMapFile = readLightMap(readFileSync(path, 'utf8'));
	const bytes = bytesOf(file.radianceFile);
	const { width, height, encoding, scale } = file;
	const levels = readLightMapPayloads(
		file,
		bytes,
		undefined,
		directionLevelSize(width, height),
		padding,
	);
	return {
		file,
		inFile: { bytes: new Uint8Array(bytes), width, height, encoding, scale },
		loaded: { bytes: levels.radiance, width, height, encoding, scale },
	};
}

/** The node of a report's first model with a name. */
const nodeOf = (result: LightmapReport, name: string, model = 0) => {
	const node = result.models[model]?.nodes.find((entry) => entry.name === name);
	if (!node) throw new Error(`no node ${name}`);
	return node;
};

const LIT = [200, 150, 100];

describe('the map report', () => {
	it("prints the loader's figures, lists the holes, and passes a map whose only warning is W1440", async () => {
		// Lit everywhere but two enclosed texels.
		const map = writeMap('holes', {
			width: 8,
			height: 4,
			lit: (x, y) => ((x === 2 && y === 1) || (x === 5 && y === 2) ? null : LIT),
		});
		const { code, out, report: result } = await report('--map', map, '--padding', '0');
		expect(code).toBe(0);
		expect(result.map.faults).toEqual([]);
		expect(result.map.warnings.map((note) => note.code)).toEqual(['W1440']);
		expect(result.map.holes.count).toBe(2);
		expect(result.map.figures?.loaded.radiance).toMatchObject({ zero: 2, enclosed: 2 });
		expect(out).toContain(
			'holes.json: rgb8 8 x 4, scale 1, no direction, padding 0, near-black below 0.00228 linear',
		);
		expect(out).toContain(
			'holes, worst first: 2 of 2; give --mesh to find those that a mesh samples',
		);
		expect(out).toContain('hole 0: 1 texel, columns 2 to 2, rows 1 to 1');
		expect(out).toContain(
			'loaded: 6.25% of 32 radiance texels exactly zero, 6.25% near-black, 6.25% at or below the byte-8 floor',
		);
	});

	it('counts the texels at or below the byte-8 floor apart from the near-black ones', async () => {
		// Byte 7 is near-black, byte 8 sits at the floor and byte 9 clears it.
		const map = writeMap('floor-band', {
			width: 4,
			height: 1,
			lit: (x) => {
				const byte = [7, 8, 9, 200][x] ?? 0;
				return [byte, byte, byte];
			},
		});
		const { code, out, report: result } = await report('--map', map, '--padding', '0');
		expect(code).toBe(0);
		expect(result.map.figures?.loaded.radiance).toMatchObject({ nearBlack: 1, dimmest: 2 });
		expect(out).toContain(
			'loaded: 0% of 4 radiance texels exactly zero, 25% near-black, 50% at or below the byte-8 floor',
		);
	});

	it('names the holes that remain after the padding, as W1440 does', async () => {
		// A 5 x 5 hole: a padding of one texel fills its rim and leaves the 3 x 3 inside it.
		const map = writeMap('big-hole', {
			width: 9,
			height: 9,
			lit: (x, y) => (x >= 2 && x <= 6 && y >= 2 && y <= 6 ? null : LIT),
		});
		const { report: result } = await report('--map', map, '--padding', '1');
		expect(result.map.figures?.file.radiance.enclosed).toBe(25);
		expect(result.map.figures?.loaded.radiance.enclosed).toBe(9);
		expect(result.map.holes).toMatchObject({
			count: 1,
			texels: 9,
			listed: [{ hole: 0, texels: 9, left: 3, top: 3, right: 5, bottom: 5, samples: 0, nodes: [] }],
			more: 0,
			cut: false,
		});
	});

	it('prints a proof-only map as W1444, a warning that passes', async () => {
		const map = writeMap('proof', {
			width: 2,
			height: 2,
			lit: () => LIT,
			metadata: { proofOnly: true },
		});
		const { code, out, report: result } = await report('--map', map);
		expect(code).toBe(0);
		expect(result.map.faults).toEqual([]);
		expect(result.map.warnings).toEqual([
			{
				code: 'W1444',
				message: 'its metadata marks it proofOnly: a proof bake, whose light is not the final one',
			},
		]);
		expect(out).toContain(
			'  warning W1444: its metadata marks it proofOnly: a proof bake, whose light is not the final one',
		);
	});

	it('reads metadata that starts with a byte-order mark, as the engine does', async () => {
		const map = writeMap('marked', { width: 2, height: 2, lit: () => LIT });
		writeFileSync(map, `\uFEFF${readFileSync(map, 'utf8')}`);
		expect(readFileSync(map).subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
		const { code, report: result } = await report('--map', map);
		expect(code).toBe(0);
		expect(result.map.faults).toEqual([]);
		expect(result.map.file).toMatchObject({ width: 2, height: 2, encoding: 'rgb8' });
	});

	it("prints the engine's refusals and a payload of the wrong size as faults, and exits with 1", async () => {
		const later = writeMap('later', {
			width: 2,
			height: 2,
			lit: () => LIT,
			metadata: { version: 3 },
		});
		const refused = await report('--map', later);
		expect(refused.code).toBe(1);
		expect(refused.report.map.faults).toEqual([
			{ code: null, message: 'its version is 3, and a light map takes version 2.' },
		]);
		const short = writeMap('short', {
			width: 2,
			height: 2,
			lit: () => LIT,
			radianceBytes: new Uint8Array(11),
		});
		const cut = await report('--map', short);
		expect(cut.code).toBe(1);
		expect(cut.report.map.faults[0]?.message).toBe(
			'its "short-radiance.bin" holds 11 bytes, and 2 x 2 texels of 3 bytes need 12',
		);
		expect(cut.out).toContain('fault: its "short-radiance.bin" holds 11 bytes');
	});

	it('counts a texel that is not finite apart from the zero and near-black texels, and fails it', async () => {
		const bytes = new Uint8Array(4 * 8);
		const words = new DataView(bytes.buffer);
		for (let texel = 0; texel < 4; texel++) {
			for (let channel = 0; channel < 3; channel++)
				words.setUint16(texel * 8 + channel * 2, toHalfFloat(0.5), true);
			words.setUint16(texel * 8 + 6, toHalfFloat(1), true);
		}
		words.setUint16(0, 0x7e00, true);
		const broken = writeMap('not-finite', {
			width: 2,
			height: 2,
			encoding: 'rgba16float',
			lit: () => null,
			radianceBytes: bytes,
		});
		const { code, out, report: result } = await report('--map', broken);
		expect(code).toBe(1);
		// A texel that is not finite is neither zero nor near-black.
		for (const stats of [result.map.figures?.file.radiance, result.map.figures?.loaded.radiance])
			expect(stats).toMatchObject({ zero: 0, nearBlack: 0, nonFinite: 1 });
		expect(result.map.faults).toEqual([
			{
				code: null,
				message:
					'its radiance page holds 1 of 4 texels with a channel that is not finite, such as a NaN or an infinity',
			},
		]);
		expect(out).toContain('1 not finite');
		expect(out).toContain('fault: its radiance page holds 1 of 4 texels');
	});

	it('prints an all-zero direction and a direction off unit length as faults, W1441 and W1442', async () => {
		const flat = writeMap('flat', {
			width: 4,
			height: 2,
			lit: () => LIT,
			direction: { width: 2, height: 1, at: () => [0, 0, 0] },
		});
		const zero = await report('--map', flat);
		expect(zero.code).toBe(1);
		expect(zero.report.map.faults).toEqual([
			{ code: 'W1441', message: 'its direction file holds only zero-length texels' },
		]);
		const long = writeMap('long', {
			width: 4,
			height: 2,
			lit: () => LIT,
			// A length of 85 steps, where a unit vector is 127.
			direction: { width: 2, height: 1, at: (x) => (x === 0 ? [0, 0, 127] : [0, 60, 60]) },
		});
		const off = await report('--map', long);
		expect(off.code).toBe(1);
		expect(off.report.map.faults.map((note) => note.code)).toEqual(['W1442']);
	});

	it("gives the levels that the engine's reader uploads, at an odd size with a full-size direction", () => {
		const path = writeMap('odd', {
			width: 5,
			height: 3,
			encoding: 'rgba16float',
			lit: (x, y) => ((x + y) % 3 === 0 ? null : [x / 4, y / 2, 0.5]),
			direction: {
				width: 5,
				height: 3,
				at: (x, y) => ((x + y) % 3 === 0 ? [0, 0, 0] : x < 2 ? [127, 0, 0] : [0, -127, 0]),
			},
		});
		const tool = readMap(path, 2);
		const engine = readLightMapPayloads(
			readLightMap(readFileSync(path, 'utf8')),
			bytesOf('odd-radiance.bin'),
			bytesOf('odd-direction.bin'),
			directionLevelSize(5, 3),
			2,
		);
		expect(tool.radiance?.bytes).toEqual(engine.radiance);
		expect(tool.direction?.bytes).toEqual(engine.direction as Int8Array);
		expect([tool.direction?.width, tool.direction?.height]).toEqual([
			engine.directionWidth,
			engine.directionHeight,
		]);
		expect([engine.directionWidth, engine.directionHeight]).toEqual([2, 1]);
	});
});

describe('the samples', () => {
	it('takes texel centres inside each triangle once, with a shared edge counted once, and each centroid', () => {
		const samples: number[][] = [];
		const visit = (x: number, y: number) => samples.push([x, y]);
		// A quad of 2 x 2 texels whose diagonal runs through two texel centres.
		triangleSamples(0, 0, 2, 0, 2, 2, 8, 4, visit);
		triangleSamples(0, 0, 2, 2, 0, 2, 8, 4, visit);
		const centres = samples.filter(([x, y]) => (x ?? 0) % 1 === 0.5 && (y ?? 0) % 1 === 0.5);
		expect(centres.map(([x, y]) => `${x},${y}`).sort()).toEqual([
			'0.5,0.5',
			'0.5,1.5',
			'1.5,0.5',
			'1.5,1.5',
		]);
		expect(samples).toHaveLength(6);
		// The same triangles wound the other way take the same samples.
		const reversed: number[][] = [];
		triangleSamples(0, 0, 2, 2, 2, 0, 8, 4, (x, y) => reversed.push([x, y]));
		triangleSamples(0, 0, 0, 2, 2, 2, 8, 4, (x, y) => reversed.push([x, y]));
		expect(reversed.map(([x, y]) => `${x},${y}`).sort()).toEqual(
			samples.map(([x, y]) => `${x},${y}`).sort(),
		);
		// The corners' weights sum to 1 and give the sample's place.
		triangleSamples(0, 0, 4, 0, 0, 4, 8, 4, (x, y, wa, wb, wc) => {
			expect(wa + wb + wc).toBeCloseTo(1, 12);
			expect(wb * 4).toBeCloseTo(x, 12);
			expect(wc * 4).toBeCloseTo(y, 12);
		});
	});

	it('counts a centre on an edge that two triangles share once, at grid steps that are not powers of two', () => {
		/** The texel centres that a set of triangles visits, and how often, without the centroids. */
		const visits = (triangles: number[][]) => {
			const seen = new Map<string, number>();
			for (const [ax, ay, bx, by, cx, cy] of triangles as [
				number,
				number,
				number,
				number,
				number,
				number,
			][]) {
				const taken: string[] = [];
				triangleSamples(ax, ay, bx, by, cx, cy, 32, 32, (x, y) => taken.push(`${x},${y}`));
				taken.pop();
				for (const key of taken) seen.set(key, (seen.get(key) ?? 0) + 1);
			}
			return seen;
		};
		// Squares of 16 texels split into cells along each diagonal in turn, wound both ways: the
		// diagonals pass through texel centres, and their corners fall between grid points.
		for (const step of [1.6, 16 / 6, 16 / 3, 1]) {
			const cells = Math.round(16 / step);
			const point = (i: number, j: number) => [i * step, j * step];
			const triangles: number[][] = [];
			for (let j = 0; j < cells; j++)
				for (let i = 0; i < cells; i++) {
					const [a, b, c, d] = [point(i, j), point(i + 1, j), point(i + 1, j + 1), point(i, j + 1)];
					const halves = (i + j) % 2 === 0 ? [a, b, c, a, c, d] : [a, b, d, b, c, d];
					for (let t = 0; t < 6; t += 3) {
						const [p, q, r] = [halves[t], halves[t + 1], halves[t + 2]] as number[][];
						triangles.push(
							i % 2 === 0
								? [...(p ?? []), ...(q ?? []), ...(r ?? [])]
								: [...(p ?? []), ...(r ?? []), ...(q ?? [])],
						);
					}
				}
			const seen = visits(triangles);
			const twice = [...seen].filter(([, count]) => count > 1);
			expect(twice).toEqual([]);
			expect(seen.size).toBe(256);
		}
		// A fan of six triangles about a texel centre visits the centre once.
		const fan: number[][] = [];
		for (let k = 0; k < 6; k++) {
			const at = (n: number) => [
				8.5 + 3 * Math.cos((n * Math.PI) / 3),
				8.5 + 3 * Math.sin((n * Math.PI) / 3),
			];
			fan.push([8.5, 8.5, ...(at(k) ?? []), ...(at(k + 1) ?? [])]);
		}
		const around = visits(fan);
		expect(around.get('8.5,8.5')).toBe(1);
		expect([...around.values()].every((count) => count === 1)).toBe(true);
		// A triangle with no area gives its centroid alone.
		const flat: number[][] = [];
		triangleSamples(0.5, 0.5, 1.5, 1.5, 2.5, 2.5, 8, 8, (x, y, wa, wb, wc) =>
			flat.push([x, y, wa, wb, wc]),
		);
		expect(flat).toEqual([[1.5, 1.5, 1 / 3, 1 / 3, 1 / 3]]);
	});

	it('reads a sample on a texel centre from that texel alone, where the centre as a coordinate does not come back', async () => {
		// Texel 7 of row 1 lies on the line, with a hole on its left and a darker texel on its right.
		// At widths 11 and 29 the centre turned into a coordinate and back lands a hair to the left
		// and to the right of it; at 12 it comes back exactly.
		for (const width of [11, 12, 29]) {
			const map = writeMap(`centre-${width}`, {
				width,
				height: 3,
				lit: (x, y) =>
					y !== 1 ? LIT : x === 6 ? null : x === 7 ? [8, 8, 8] : x === 8 ? [7, 7, 7] : LIT,
			});
			// One triangle about texel 7's centre, whose centroid lies up and to the right, over lit
			// texels and texel 8.
			const model = await writeModel(`centre-${width}`, [
				{
					name: 'centre',
					corners: [
						[7.3 / width, 1 / 3],
						[7.9 / width, 1 / 3],
						[7.6 / width, 1.9 / 3],
					],
				},
			]);
			const { code, report: result } = await report(
				'--map',
				map,
				'--mesh',
				model,
				'--padding',
				'0',
				'--min-radiance',
				String(srgbLinearTable()[8]),
			);
			expect(result.map.holes.count).toBe(1);
			expect(nodeOf(result, 'centre')).toMatchObject({
				samples: 2,
				zero: 0,
				nearBlack: 0,
				holesTouched: 0,
			});
			expect(code).toBe(0);
		}
	});

	it('reads u across the columns and v down the rows, at texel centres', async () => {
		// An 8 x 4 map lit at u from 0.5 to 1 and v from 0 to 0.5: columns 4 to 7, rows 0 and 1.
		const map = writeMap('quadrant', {
			width: 8,
			height: 4,
			lit: (x, y) => (x >= 4 && y <= 1 ? LIT : null),
		});
		const model = await writeModel('quadrants', [
			{ name: 'lit', corners: quad(0.5, 0, 1, 0.5) },
			{ name: 'flipped', corners: quad(0.5, 0.5, 1, 1) },
			{ name: 'turned', corners: quad(0, 0, 0.5, 0.5) },
			// The centre of the zero texel beside the lit columns: a filter half a texel off would
			// blend in the lit texel.
			{ name: 'centre', corners: dot(3.5 / 8, 0.5 / 4, 0.01) },
			// The edge between a zero and a lit texel blends both.
			{ name: 'edge', corners: dot(4 / 8, 0.5 / 4, 0.01) },
		]);
		const { report: result } = await report(
			'--map',
			map,
			'--mesh',
			model,
			'--padding',
			'0',
			'--threshold',
			'1',
		);
		expect(nodeOf(result, 'lit')).toMatchObject({ samples: 10, zero: 0 });
		expect(nodeOf(result, 'flipped').zeroShare).toBe(1);
		expect(nodeOf(result, 'turned').zeroShare).toBe(1);
		expect(nodeOf(result, 'centre')).toMatchObject({ samples: 2, zero: 2 });
		expect(nodeOf(result, 'edge')).toMatchObject({ samples: 1, zero: 0 });
	});

	it('judges an rgba16float map as an rgb8 map of the same light', async () => {
		const pattern = (x: number, y: number) => (x >= 4 && y <= 1 ? [0.5, 0.25, 0.125] : null);
		const map = writeMap('quadrant-halves', {
			width: 8,
			height: 4,
			encoding: 'rgba16float',
			lit: pattern,
		});
		const model = await writeModel('quadrant-halves', [
			{ name: 'lit', corners: quad(0.5, 0, 1, 0.5) },
			{ name: 'centre', corners: dot(3.5 / 8, 0.5 / 4, 0.01) },
		]);
		const { report: result } = await report('--map', map, '--mesh', model, '--padding', '0');
		expect(nodeOf(result, 'lit').zero).toBe(0);
		expect(nodeOf(result, 'centre').zeroShare).toBe(1);
	});

	it('places each node by its Needle MeshRenderer, flipped as the engine does, and the others by the options', async () => {
		// Lit at u and v from 0.5 to 1.
		const map = writeMap('corner', {
			width: 8,
			height: 4,
			lit: (x, y) => (x >= 4 && y >= 2 ? LIT : null),
		});
		const whole = quad(0, 0, 1, 1);
		const model = await writeModel('placed', [
			// Needle's offset counts from the top: z 0.5, w 0 places the node at v from 0.5 to 1.
			{ name: 'needle-lit', corners: whole, needle: { index: 0, x: 0.5, y: 0.5, z: 0.5, w: 0 } },
			// z 0, w 0.5 places it at u and v from 0 to 0.5, which the options would not.
			{ name: 'needle-dark', corners: whole, needle: { index: 0, x: 0.5, y: 0.5, z: 0, w: 0.5 } },
			{ name: 'options', corners: whole },
		]);
		const {
			code,
			out,
			report: result,
		} = await report(
			'--map',
			map,
			'--mesh',
			model,
			'--padding',
			'0',
			'--scale',
			'0.5,0.5',
			'--offset',
			'0.5,0.5',
		);
		expect(nodeOf(result, 'needle-lit')).toMatchObject({
			zero: 0,
			placement: { source: 'NEEDLE_components', index: 0, repeat: [0.5, 0.5], offset: [0.5, 0.5] },
		});
		expect(nodeOf(result, 'needle-dark')).toMatchObject({
			zeroShare: 1,
			placement: { source: 'NEEDLE_components', index: 0, offset: [0, 0] },
		});
		expect(nodeOf(result, 'options')).toMatchObject({
			zero: 0,
			placement: { source: 'options', index: null, repeat: [0.5, 0.5], offset: [0.5, 0.5] },
		});
		expect(code).toBe(1);
		expect(out).toContain(
			'needle-lit (mesh needle-lit-mesh): placed by NEEDLE_components light map 0, scale 0.5 0.5, offset 0.5 0.5',
		);
		expect(out).toContain(
			"options (mesh options-mesh): placed by the options' scale 0.5 0.5, offset 0.5 0.5",
		);
	});

	it('samples the nodes of --map-index and those that name no index, and lists the others by index', async () => {
		// Lit but for a hole, which the nodes of other indexes cover and those of the map do not.
		const map = writeMap('indexed', {
			width: 8,
			height: 8,
			lit: (x, y) => (x >= 4 && x < 6 && y >= 4 && y < 6 ? null : LIT),
		});
		const lit = quad(0, 0, 0.4, 0.4);
		const whole = quad(0, 0, 1, 1);
		const model = await writeModel('indexed', [
			{ name: 'zero', corners: lit, needle: { index: 0 } },
			{ name: 'one-a', corners: whole, needle: { index: 1 } },
			{ name: 'one-b', corners: whole, needle: { index: 1 } },
			{ name: 'unlit', corners: whole, needle: { index: -1 } },
			{ name: 'half', corners: whole, needle: { index: 1.5 } },
			{ name: 'text', corners: whole, needle: { index: '0' } },
			{ name: 'no-index', corners: lit, needle: {} },
			{ name: 'plain', corners: lit },
		]);
		const {
			code,
			out,
			report: result,
		} = await report('--map', map, '--mesh', model, '--padding', '0');
		expect(code).toBe(0);
		expect(result.mapIndex).toBe(0);
		const [read] = result.models;
		expect(read?.nodes.map((node) => [node.name, node.placement.source])).toEqual([
			['zero', 'NEEDLE_components'],
			['no-index', 'options'],
			['plain', 'options'],
		]);
		expect(read?.totals.samples).toBe(read?.nodes.reduce((sum, node) => sum + node.samples, 0));
		expect(read?.totals.zero).toBe(0);
		expect(result.map.holes.listed).toEqual([
			expect.objectContaining({ texels: 4, samples: 0, nodes: [] }),
		]);
		expect(read?.leftOut).toEqual([
			{ index: 1, draws: true, nodes: 2, names: ['one-a', 'one-b'] },
			{ index: -1, draws: false, nodes: 1, names: ['unlit'] },
			{ index: 1.5, draws: false, nodes: 1, names: ['half'] },
			{ index: '0', draws: false, nodes: 1, names: ['text'] },
		]);
		expect(out).toContain('  left out: 2 nodes that name light map 1, not 0: one-a, one-b');
		expect(out).toContain('  left out: 1 node that names index -1, which draws no map: unlit');
		expect(out).toContain('  left out: 1 node that names index "0", which draws no map: text');
		// The nodes of index 1 read the map when --map-index names it, and sample the hole.
		const other = await report('--map', map, '--mesh', model, '--padding', '0', '--map-index', '1');
		expect(other.code).toBe(1);
		expect(other.report.models[0]?.nodes.map((node) => node.name)).toEqual([
			'one-a',
			'one-b',
			'no-index',
			'plain',
		]);
		expect(nodeOf(other.report, 'one-a').holesTouched).toBe(1);
		expect(other.report.models[0]?.leftOut[0]).toEqual({
			index: 0,
			draws: true,
			nodes: 1,
			names: ['zero'],
		});
	});

	it("lists at most the report's nodes for an index, with a count of the rest", async () => {
		const map = writeMap('many-indexed', { width: 4, height: 4, lit: () => LIT });
		const model = await writeModel(
			'many-indexed',
			Array.from({ length: 23 }, (_, k) => ({
				name: `n${k}`,
				corners: quad(0, 0, 1, 1),
				needle: { index: k === 0 ? 0 : 3 },
			})),
		);
		const { out, report: result } = await report('--map', map, '--mesh', model);
		expect(result.models[0]?.leftOut).toEqual([
			{
				index: 3,
				draws: true,
				nodes: 22,
				names: Array.from({ length: LISTED_NODES }, (_, k) => `n${k + 1}`),
			},
		]);
		expect(out).toContain(
			`  left out: 22 nodes that name light map 3, not 0: ${Array.from({ length: LISTED_NODES }, (_, k) => `n${k + 1}`).join(', ')}, and 2 more`,
		);
	});

	it('fails a run in which no node of any model reads the map while some name an index', async () => {
		const map = writeMap('unread', { width: 4, height: 4, lit: () => LIT });
		const whole = quad(0, 0, 1, 1);
		const first = await writeModel('unread-a', [
			{ name: 'a', corners: whole, needle: { index: 1 } },
		]);
		const second = await writeModel('unread-b', [
			{ name: 'b', corners: whole, needle: { index: 2 } },
			{ name: 'c', corners: whole, needle: { index: -1 } },
			{ name: 'd', corners: whole, needle: { index: 1 } },
		]);
		const both = await report('--map', map, '--mesh', first, '--mesh', second);
		expect(both.code).toBe(1);
		expect(both.report.failures).toEqual([
			"no node of the models reads light map 0, and their nodes name light map 1 (2 nodes), light map 2 (1 node), index -1 (1 node, which draws no map); give --map-index the index of --map among the models' light maps",
		]);
		// The run is judged whole: one run for each map over the same models passes each, though
		// a model in it has no node of that map.
		for (const index of ['1', '2'])
			expect(
				(await report('--map', map, '--mesh', first, '--mesh', second, '--map-index', index)).code,
			).toBe(0);
		// A model without Needle data reads the map, so the run passes.
		const plain = await writeModel('unread-c', [{ name: 'e', corners: whole }]);
		expect((await report('--map', map, '--mesh', first, '--mesh', plain)).code).toBe(0);
		// Nodes whose indexes draw no map alone fail the run too.
		const unlit = await writeModel('unread-d', [
			{ name: 'f', corners: whole, needle: { index: -1 } },
		]);
		expect((await report('--map', map, '--mesh', unlit)).report.failures).toEqual([
			"no node of the models reads light map 0, and their nodes name index -1 (1 node, which draws no map); give --map-index the index of --map among the models' light maps",
		]);
	});

	it('counts the samples outside 0 to 1, which read the edge texel', async () => {
		const map = writeMap('edge-read', { width: 4, height: 4, lit: () => LIT });
		const model = await writeModel('outside', [
			{ name: 'past', corners: quad(0.75, 0, 1.25, 0.5) },
		]);
		const { report: result } = await report('--map', map, '--mesh', model);
		const node = nodeOf(result, 'past');
		expect(node.zero).toBe(0);
		expect(node.outsideTriangles).toBe(2);
		// Texel centres at u 0.875 and 1.125, rows 0 and 1, and the two centroids: the one at u
		// 1.08 is outside, and the one at u 0.92 is not.
		expect([node.samples, node.outside]).toEqual([6, 3]);
	});

	it('samples a mesh without the second set on its first, and fails it and a mesh without the set as W1443 does', async () => {
		const map = writeMap('plain', { width: 4, height: 4, lit: () => LIT });
		const model = await writeModel('sets', [
			{ name: 'first-only', corners: quad(0, 0, 0.5, 0.5), set: 0 },
			{ name: 'hidden', corners: quad(0, 0, 0.5, 0.5), hidden: true },
			{
				name: 'copies',
				corners: quad(0, 0, 0.5, 0.5),
				copies: [
					[0, 0, 0],
					[5, 0, 0],
					[10, 0, 0],
				],
			},
		]);
		const { code, out, report: result } = await report('--map', map, '--mesh', model);
		expect(code).toBe(1);
		expect(result.models[0]?.fallbackMeshes).toEqual(['first-only-mesh']);
		expect(nodeOf(result, 'first-only')).toMatchObject({ fallback: 1, samples: 6, unplaced: 0 });
		expect(nodeOf(result, 'hidden')).toMatchObject({ hidden: true, samples: 6, fails: [] });
		expect(nodeOf(result, 'copies')).toMatchObject({ copies: 3, samples: 18, triangles: 6 });
		expect(result.failures).toEqual([
			expect.stringMatching(
				/first-only: W1443: its mesh has no TEXCOORD_1 and reads TEXCOORD_0 in its place, so the light lands in the wrong place$/,
			),
		]);
		expect(out).toContain(
			'W1443: first-only-mesh has no TEXCOORD_1 and reads TEXCOORD_0 in its place, as the engine does',
		);
		expect(out).toContain('hidden (mesh hidden-mesh, hidden)');
		expect(out).toContain('copies (mesh copies-mesh, 3 copies)');
		// With --uv 0, the mesh with only the second set has no coordinates to sample, and the mesh
		// with only the first set passes.
		const firstSet = await report('--map', map, '--mesh', model, '--uv', '0');
		expect(firstSet.code).toBe(1);
		expect(nodeOf(firstSet.report, 'first-only')).toMatchObject({ fallback: 0, fails: [] });
		expect(nodeOf(firstSet.report, 'hidden')).toMatchObject({ unplaced: 1, samples: 0 });
		expect(firstSet.report.models[0]?.missingMeshes).toEqual(['copies-mesh', 'hidden-mesh']);
		expect(firstSet.report.failures).toEqual([
			expect.stringMatching(
				/hidden: W1443: 1 primitive of its mesh has no TEXCOORD_0, so the light map has no place there$/,
			),
			expect.stringMatching(/copies: W1443: 1 primitive of its mesh has no TEXCOORD_0, so/),
		]);
		// A model whose meshes all hold the set passes.
		const whole = await writeModel('first-set', [
			{ name: 'first', corners: quad(0, 0, 0.5, 0.5), set: 0 },
		]);
		expect((await report('--map', map, '--mesh', whole, '--uv', '0')).code).toBe(0);
	});

	it('names the holes that a node samples, and not those that no node samples', async () => {
		const map = writeMap('two-holes', {
			width: 8,
			height: 4,
			lit: (x, y) => ((x === 2 && y === 1) || (x === 5 && y === 2) ? null : LIT),
		});
		const model = await writeModel('one-hole', [
			// Samples beside the hole at column 2, row 1: the centroid between texel centres touches it.
			{ name: 'near', corners: quad(1 / 8, 1 / 4, 2.5 / 8, 2 / 4) },
			// The centre of the lit texel left of the hole touches that texel alone: the filter
			// reads the hole as its right texel, with a weight of zero.
			{ name: 'beside', corners: dot(1.5 / 8, 1.5 / 4, 0.01) },
		]);
		const { out, report: result } = await report(
			'--map',
			map,
			'--mesh',
			model,
			'--padding',
			'0',
			'--threshold',
			'1',
		);
		const [sampled, other] = result.map.holes.listed;
		expect(result.map.holes.count).toBe(2);
		// The hole that a node samples comes first, though it was found first anyway: the one
		// that none samples is listed after it with no samples.
		expect(sampled).toMatchObject({
			left: 2,
			top: 1,
			nodes: [expect.stringMatching(/one-hole\.gltf near$/)],
		});
		expect(sampled?.samples).toBeGreaterThan(0);
		expect(other).toMatchObject({ left: 5, top: 2, samples: 0, nodes: [] });
		expect(nodeOf(result, 'near')).toMatchObject({
			holes: [{ hole: sampled?.hole, samples: sampled?.samples }],
			holesTouched: 1,
		});
		expect(nodeOf(result, 'beside')).toMatchObject({ holes: [], holesTouched: 0 });
		expect(out).toContain(
			`    hole ${sampled?.hole}: 1 texel, columns 2 to 2, rows 1 to 1; ${sampled?.samples} sample`,
		);
		expect(out).toContain(`    hole ${other?.hole}: 1 texel, columns 5 to 5, rows 2 to 2\n`);
		expect(out).toContain(`    samples 1 hole: hole ${sampled?.hole} (`);
	});

	it('reads a model that requires KHR_meshopt_compression as it reads its EXT copy', async () => {
		const map = writeMap('meshopt-read', { width: 4, height: 4, lit: () => LIT });
		const model = await writeModel('meshopt-read', [
			{ name: 'lit', corners: quad(0, 0, 1, 1), needle: { index: 0 } },
		]);
		const io = await glTFIO();
		const doc = await io.read(model);
		doc.createExtension(EXTMeshoptCompression).setRequired(true);
		const { older, newer } = writeMeshoptCopies(
			await io.writeBinary(doc),
			join(scratch, 'meshopt-read'),
		);
		const ext = await report('--map', map, '--mesh', older);
		const khr = await report('--map', map, '--mesh', newer);
		expect(ext.code).toBe(0);
		expect(khr.code).toBe(ext.code);
		expect(khr.report.models[0]?.error).toBeNull();
		expect(khr.report.models[0]?.totals).toEqual(ext.report.models[0]?.totals);
	});
});

describe('the direction', () => {
	/** A map lit everywhere whose direction is one stored vector. */
	const directed = (name: string, stored: number[], encoding: 'rgb8' | 'rgba16float' = 'rgb8') =>
		writeMap(name, {
			width: 4,
			height: 4,
			encoding,
			lit: () => (encoding === 'rgb8' ? LIT : [0.5, 0.5, 0.5]),
			direction: { width: 2, height: 2, at: () => stored },
		});

	it('turns normals by the inverse transpose for rotated, stretched and mirrored nodes', async () => {
		// A direction of (-0.8, 0.6, 0) against a normal of (1, 1, 0) stretched twice across: the
		// inverse transpose turns it to (0.45, 0.89, 0), above the surface, and the matrix itself
		// to (0.89, 0.45, 0), below it.
		const map = directed('slanted', [-102, 76, 0]);
		const corners = quad(0, 0, 1, 1);
		const model = await writeModel('frames', [
			{ name: 'stretched', corners, normal: [Math.SQRT1_2, Math.SQRT1_2, 0], scale: [2, 1, 1] },
			// Half a turn about z takes the normal (1, 1, 0) to (-1, -1, 0).
			{ name: 'turned', corners, normal: [Math.SQRT1_2, Math.SQRT1_2, 0], rotation: [0, 0, 1, 0] },
			// A mirror across x takes the normal (-1, 0, 0) to (1, 0, 0), against the direction.
			{ name: 'mirrored', corners, normal: [-1, 0, 0], scale: [-1, 1, 1] },
			{ name: 'without-normals', corners, normal: null },
		]);
		const { report: result } = await report('--map', map, '--mesh', model, '--threshold', '1');
		// A quad over the whole 4 x 4 map takes its 16 texel centres and 2 centroids.
		expect(nodeOf(result, 'stretched')).toMatchObject({ judged: 18, below: 0, belowHalf: 0 });
		// (-1, -1, 0) / sqrt 2 against (-0.8, 0.6, 0): a cosine of 0.14.
		expect(nodeOf(result, 'turned')).toMatchObject({ below: 0 });
		expect(nodeOf(result, 'mirrored')).toMatchObject({ judged: 18, below: 18, belowHalf: 18 });
		expect(nodeOf(result, 'without-normals')).toMatchObject({ judged: 0, withoutNormals: 18 });
	});

	it('takes the cosine of the stored direction made unit length, in both encodings', async () => {
		// A stored vector half a unit long whose cosine with the normal (0, 0, 1) is -0.6: the dot
		// with its stored length is -0.3, which would not be below -0.5.
		for (const encoding of ['rgb8', 'rgba16float'] as const) {
			const short = await report(
				'--map',
				directed(`short-${encoding}`, [51, 0, -38], encoding),
				'--mesh',
				await writeModel(`up-${encoding}`, [{ name: 'up', corners: quad(0, 0, 1, 1) }]),
			);
			expect(nodeOf(short.report, 'up')).toMatchObject({ judged: 18, below: 18, belowHalf: 18 });
			expect(short.code).toBe(1);
		}
		// Either side of the -0.5 line, as an rgb8 map's shader decodes its sRGB bytes: cosines of
		// -0.489 and -0.514.
		const model = await writeModel('up', [{ name: 'up', corners: quad(0, 0, 1, 1) }]);
		const above = await report('--map', directed('above', [111, 0, -62]), '--mesh', model);
		expect(nodeOf(above.report, 'up')).toMatchObject({ below: 18, belowHalf: 0 });
		expect(above.code).toBe(0);
		const below = await report('--map', directed('below', [109, 0, -65]), '--mesh', model);
		expect(nodeOf(below.report, 'up')).toMatchObject({ below: 18, belowHalf: 18 });
		expect(below.code).toBe(1);
	});

	it('counts a blend of opposing directions as short, which the guard turns', async () => {
		// The direction level is 2 x 2: +x in its left column and -x in its right. A sample at the
		// middle of the map blends them to almost nothing: an rgb8 map's texture holds sRGB bytes,
		// whose -127 decodes a little short of -1.
		const map = writeMap('opposed', {
			width: 4,
			height: 4,
			lit: () => LIT,
			direction: { width: 2, height: 2, at: (x) => (x === 0 ? [127, 0, 0] : [-127, 0, 0]) },
		});
		const model = await writeModel('middle', [{ name: 'middle', corners: dot(0.5, 0.5, 0.01) }]);
		const { report: result } = await report('--map', map, '--mesh', model);
		expect(nodeOf(result, 'middle')).toMatchObject({ judged: 1, short: 1, turned: 1, below: 0 });
	});

	it('checks the direction in the frame that --quaternion and a placement file give', async () => {
		const map = directed('up-frame', [0, 0, 127]);
		const model = await writeModel('frame-up', [
			{ name: 'up', corners: quad(0, 0, 1, 1), normal: [0, 0, 1] },
		]);
		const asBaked = await report('--map', map, '--mesh', model, '--threshold', '1');
		expect(nodeOf(asBaked.report, 'up')).toMatchObject({ judged: 18, below: 0 });
		// Half a turn about x takes the mesh's normal to -z, so the stored direction lies below it.
		const turned = await report(
			'--map',
			map,
			'--mesh',
			model,
			'--threshold',
			'1',
			'--quaternion',
			'1,0,0,0',
		);
		expect(nodeOf(turned.report, 'up')).toMatchObject({ judged: 18, below: 18 });
		expect(nodeOf(turned.report, 'up')?.world?.quaternion).toEqual([1, 0, 0, 0]);
		const placements = join(scratch, 'placements.json');
		writeFileSync(
			placements,
			JSON.stringify({
				nodes: { up: { position: [1, 2, 3], quaternion: [1, 0, 0, 0] } },
			}),
		);
		const fromFile = await report(
			'--map',
			map,
			'--mesh',
			model,
			'--threshold',
			'1',
			'--placement',
			placements,
		);
		expect(nodeOf(fromFile.report, 'up')).toMatchObject({ judged: 18, below: 18 });
		expect(nodeOf(fromFile.report, 'up')?.world?.position).toEqual([1, 2, 3]);
	});

	it('refuses a quaternion whose normalised length is not finite', async () => {
		const map = directed('huge-quaternion', [0, 0, 127]);
		const model = await writeModel('huge-quaternion', [
			{ name: 'up', corners: quad(0, 0, 1, 1), normal: [0, 0, 1] },
		]);
		expect(
			await report('--map', map, '--mesh', model, '--quaternion', '1e308,1e308,1e308,1e308'),
		).toMatchObject({ code: 1 });
		expect(String(error.mock.calls.at(-1)?.[0])).toContain('finite, non-zero rotation');
		const placements = join(scratch, 'huge-quaternion.json');
		writeFileSync(
			placements,
			JSON.stringify({
				nodes: { up: { quaternion: [1e308, 1e308, 1e308, 1e308] } },
			}),
		);
		expect(await report('--map', map, '--mesh', model, '--placement', placements)).toMatchObject({
			code: 1,
		});
		expect(String(error.mock.calls.at(-1)?.[0])).toContain('finite, non-zero rotation');
	});

	it('reports the weight that the shader gives with the mesh normal and with a normal map', async () => {
		const model = await writeModel('flat-up', [
			{ name: 'up', corners: quad(0, 0, 1, 1), normal: [0, 0, 1] },
		]);
		// A direction in the plane of the mesh's normal: the guard leaves it, the shader's weight is
		// 1, and a normal map's relief can reach twice the light.
		const flat = await report(
			'--map',
			directed('in-plane', [127, 0, 0]),
			'--mesh',
			model,
			'--threshold',
			'1',
		);
		expect(nodeOf(flat.report, 'up')).toMatchObject({ weight: 1, weightMin: 0 });
		expect(nodeOf(flat.report, 'up')?.weightMax).toBeGreaterThan(1.9);
		// A direction straight up the normal gives a normal map no relief.
		const along = await report(
			'--map',
			directed('along', [0, 0, 127]),
			'--mesh',
			model,
			'--threshold',
			'1',
		);
		expect(nodeOf(along.report, 'up')).toMatchObject({ weight: 1, weightMin: 0 });
		expect(nodeOf(along.report, 'up')?.weightMax).toBeCloseTo(1, 3);
	});

	it('fails a model over --fail-near-black and --fail-below-surface, and passes one under', async () => {
		const map = directed('below-line', [0, 0, -127]);
		const model = await writeModel('below-line', [
			{ name: 'up', corners: quad(0, 0, 1, 1), normal: [0, 0, 1] },
		]);
		const under = await report(
			'--map',
			map,
			'--mesh',
			model,
			'--threshold',
			'1',
			'--fail-below-surface',
			'1',
		);
		expect(under.code).toBe(0);
		const over = await report(
			'--map',
			map,
			'--mesh',
			model,
			'--threshold',
			'1',
			'--fail-below-surface',
			'0.5',
		);
		expect(over.code).toBe(1);
		expect(over.report?.models[0]?.fails.join(' ')).toContain('below the surface');
		const dark = writeMap('dark-line', { width: 4, height: 4, lit: () => [4, 4, 4] });
		const near = await report(
			'--map',
			dark,
			'--mesh',
			model,
			'--threshold',
			'1',
			'--fail-near-black',
			'0.5',
		);
		expect(near.code).toBe(1);
		expect(near.report?.models[0]?.fails.join(' ')).toContain('near-black');
	});
});

describe('the threshold', () => {
	// A quad of 2 x 2 texels takes six samples: four texel centres and two centroids. One centre
	// lies on a zero texel.
	const map = () =>
		writeMap('one-zero', { width: 8, height: 4, lit: (x, y) => (x === 1 && y === 0 ? null : LIT) });

	it('passes a share equal to the threshold, and fails one above it', async () => {
		const model = await writeModel('six', [{ name: 'six', corners: quad(0, 0, 2 / 8, 2 / 4) }]);
		const equal = await report(
			'--map',
			map(),
			'--mesh',
			model,
			'--padding',
			'0',
			'--threshold',
			String(1 / 6),
		);
		expect(nodeOf(equal.report, 'six')).toMatchObject({ samples: 6, zero: 1 });
		expect(equal.code).toBe(0);
		const under = await report(
			'--map',
			map(),
			'--mesh',
			model,
			'--padding',
			'0',
			'--threshold',
			'0.1666',
		);
		expect(under.code).toBe(1);
		// The threshold prints with every digit that it was given; the zero sample is near-black too.
		expect(under.report.failures).toEqual([
			expect.stringMatching(
				/six: 1 of its 6 samples \(16\.7%\) are exactly zero, more than the threshold of 16\.66%$/,
			),
			expect.stringMatching(
				/six: 1 of its 6 samples \(16\.7%\) are near-black, more than the threshold of 16\.66%$/,
			),
		]);
	});

	it('refuses options that it cannot read', async () => {
		const run = (...args: string[]) => assets(['lightmap-report', ...args]);
		expect(await run('--mesh', 'a.glb')).toBe(1);
		expect(error.mock.calls.map((call) => String(call[0])).join('\n')).toContain(
			"it needs --map <map.json>, the light map's metadata file",
		);
		for (const args of [
			['--map', 'm.json', '--uv', '2'],
			['--map', 'm.json', '--threshold', '1.5'],
			['--map', 'm.json', '--padding', '-1'],
			['--map', 'm.json', '--scale', '1'],
			['--map', 'm.json', '--mesh', 'model.obj'],
			['--map', 'm.json', '--min-radiance', '-0.001'],
			['--map', 'm.json', '--min-radiance', 'NaN'],
			['--map', 'm.json', '--min-radiance', 'Infinity'],
			['--map', 'm.json', '--min-radiance', ' '],
			['--map', 'm.json', '--root', '/somewhere/else'],
		])
			expect(await run(...args)).toBe(1);
		error.mockClear();
		for (const index of ['-1', '1.5', 'x', '', ' 1', '1e2'])
			expect(await run('--map', 'm.json', `--map-index=${index}`)).toBe(1);
		expect(error.mock.calls.map((call) => String(call[0]))).toEqual(
			['-1', '1.5', 'x', '', ' 1', '1e2'].map((index) =>
				expect.stringContaining(`--map-index takes a whole number of 0 or more, not "${index}"`),
			),
		);
	});
});

describe('near-black', () => {
	/** The linear light of a small sRGB byte, which lies on the curve's straight part. */
	const decoded = (byte: number) => byte / 255 / 12.92;
	/** The least half float at or above a value, so that a half map can hold the line itself. */
	const halfAtLeast = (value: number) => {
		const half = toHalfFloat(value);
		return halfToFloat(half) >= value ? halfToFloat(half) : halfToFloat(half + 1);
	};

	it('fails a node over texels below the line and passes one at or above it, in both encodings', async () => {
		const model = await writeModel('flat', [{ name: 'flat', corners: quad(0, 0, 1, 1) }]);
		// The line lies midway between the decodes of bytes 7 and 8.
		expect((decoded(7) + decoded(8)) / 2).toBeCloseTo(NEAR_BLACK_RADIANCE, 15);
		const below = halfToFloat(toHalfFloat(decoded(7)));
		for (const [encoding, under, on] of [
			['rgb8', [7, 7, 7], [8, 8, 8]],
			// Each channel below the line but one, which is above it: the largest channel decides.
			['rgb8', [7, 7, 7], [0, 8, 3]],
			['rgba16float', [below, below, below], [0, 0, halfAtLeast(NEAR_BLACK_RADIANCE)]],
		] as const) {
			const dark = writeMap(`under-${encoding}`, {
				width: 4,
				height: 4,
				encoding,
				lit: () => [...under],
			});
			const failed = await report('--map', dark, '--mesh', model);
			expect(failed.code).toBe(1);
			expect(nodeOf(failed.report, 'flat')).toMatchObject({
				samples: 18,
				zero: 0,
				nearBlack: 18,
				nearBlackShare: 1,
			});
			expect(failed.report.failures).toEqual([
				expect.stringMatching(
					/flat: 18 of its 18 samples \(100%\) are near-black, more than the threshold of 0\.1%$/,
				),
			]);
			expect(failed.report.map.figures?.loaded.radiance).toMatchObject({
				zero: 0,
				nearBlack: 16,
				nearBlackShare: 1,
			});
			const lit = writeMap(`on-${encoding}`, { width: 4, height: 4, encoding, lit: () => [...on] });
			const passed = await report('--map', lit, '--mesh', model);
			expect(passed.code).toBe(0);
			expect(nodeOf(passed.report, 'flat')).toMatchObject({ nearBlack: 0, leastLength: null });
			expect(passed.report.map.figures?.loaded.radiance.nearBlack).toBe(0);
		}
	});

	it("takes the line after the file's scale, and moves it with --min-radiance", async () => {
		const model = await writeModel('scaled', [{ name: 'scaled', corners: quad(0, 0, 1, 1) }]);
		// Byte 4 is below the line, and four times its light is above it.
		const four = writeMap('scale-four', {
			width: 4,
			height: 4,
			lit: () => [4, 4, 4],
			metadata: { scale: 4 },
		});
		expect(nodeOf((await report('--map', four, '--mesh', model)).report, 'scaled').nearBlack).toBe(
			0,
		);
		const byte8 = writeMap('byte-eight', { width: 4, height: 4, lit: () => [8, 8, 8] });
		// A line on the decode of byte 9 takes in byte 8; a line on byte 8's value leaves it out.
		expect(decoded(8)).toBe(srgbLinearTable()[8] as number);
		const raised = await report(
			'--map',
			byte8,
			'--mesh',
			model,
			'--min-radiance',
			String(decoded(9)),
		);
		expect(raised.code).toBe(1);
		expect(nodeOf(raised.report, 'scaled').nearBlack).toBe(18);
		expect(raised.report.map.minRadiance).toBe(decoded(9));
		expect(raised.out).toContain('near-black below 0.00273 linear');
		const onIt = await report(
			'--map',
			byte8,
			'--mesh',
			model,
			'--min-radiance',
			String(decoded(8)),
		);
		expect(nodeOf(onIt.report, 'scaled').nearBlack).toBe(0);
		// Byte 7 lies below the default line, and at a scale of 1.1 above it.
		const seven = writeMap('byte-seven-scaled', {
			width: 4,
			height: 4,
			lit: () => [7, 7, 7],
			metadata: { scale: 1.1 },
		});
		expect(nodeOf((await report('--map', seven, '--mesh', model)).report, 'scaled').nearBlack).toBe(
			0,
		);
		// At 0 nothing is near-black, and the exact zeros keep their own figure.
		const black = writeMap('all-zero', { width: 4, height: 4, lit: () => null });
		const none = await report(
			'--map',
			black,
			'--mesh',
			model,
			'--min-radiance',
			'0',
			'--threshold',
			'1',
		);
		expect(nodeOf(none.report, 'scaled')).toMatchObject({ zero: 18, nearBlack: 0 });
		expect(none.report.map.figures?.loaded.radiance).toMatchObject({ zero: 16, nearBlack: 0 });
	});

	it('judges the filtered sample, so a sample between a near-black and a lit texel is lit', async () => {
		// Columns 0 to 3 near-black, columns 4 to 7 lit.
		const map = writeMap('half-dark', {
			width: 8,
			height: 4,
			lit: (x) => (x < 4 ? [7, 7, 7] : LIT),
		});
		const model = await writeModel('half-dark', [
			{ name: 'centre', corners: dot(3.5 / 8, 0.5 / 4, 0.01) },
			{ name: 'edge', corners: dot(4 / 8, 0.5 / 4, 0.01) },
		]);
		const { report: result } = await report(
			'--map',
			map,
			'--mesh',
			model,
			'--padding',
			'0',
			'--threshold',
			'1',
		);
		expect(nodeOf(result, 'centre')).toMatchObject({ samples: 2, nearBlack: 2 });
		expect(nodeOf(result, 'edge')).toMatchObject({ samples: 1, nearBlack: 0 });
	});

	it('gives the least direction length over the near-black samples alone, as a share of a unit vector', async () => {
		// Rows 0 and 1 near-black, rows 2 and 3 lit. The 4 x 2 direction level holds +x in its
		// columns 0 and 1 and -x in 2 and 3, so a sample at u 0.5 blends them to almost nothing.
		const map = writeMap('dark-rows', {
			width: 8,
			height: 4,
			lit: (_x, y) => (y < 2 ? [7, 7, 7] : LIT),
			direction: { width: 4, height: 2, at: (x) => (x < 2 ? [127, 0, 0] : [-127, 0, 0]) },
		});
		const model = await writeModel('lengths', [
			// A near-black sample of full length, and a lit sample at the seam.
			{ name: 'both', corners: [...dot(1.5 / 8, 0.5 / 4, 0.01), ...dot(0.5, 3.5 / 4, 0.01)] },
			{ name: 'dark-seam', corners: dot(0.5, 0.5 / 4, 0.01) },
			{ name: 'lit-seam', corners: dot(0.5, 3.5 / 4, 0.01) },
		]);
		const { out, report: result } = await report(
			'--map',
			map,
			'--mesh',
			model,
			'--padding',
			'0',
			'--threshold',
			'1',
		);
		expect(result.map.faults).toEqual([]);
		const both = nodeOf(result, 'both');
		// The near-black dot sits on a texel centre, so it takes that centre and its centroid.
		expect(both).toMatchObject({ samples: 3, nearBlack: 2 });
		expect(both.leastLength).toBeCloseTo(1, 3);
		const seam = nodeOf(result, 'dark-seam');
		expect(seam.nearBlack).toBe(1);
		// An rgb8 map's sRGB bytes blend opposing axes to a little more than nothing.
		expect(seam.leastLength).toBeGreaterThan(0);
		expect(seam.leastLength).toBeLessThan(SHORT_DIRECTION / 10);
		expect(nodeOf(result, 'lit-seam')).toMatchObject({ nearBlack: 0, leastLength: null, short: 1 });
		expect(out).toContain('66.7% near-black (2), whose least direction length is 1;');
	});

	it('counts the texels that the engine loader test counts as near-black', async () => {
		// The four texels of the engine's own test of a load with `report: true`, which counts 2.
		const texels = [
			[7, 7, 7],
			[8, 8, 8],
			[0, 0, 7],
			[200, 150, 100],
		];
		const path = writeMap('loader-four', {
			width: 2,
			height: 2,
			lit: (x, y) => texels[y * 2 + x] ?? null,
		});
		const { code, out, report: result } = await report('--map', path);
		expect(code).toBe(0);
		expect(result.map.figures?.file.radiance).toMatchObject({ nearBlack: 2, nearBlackShare: 0.5 });
		expect(result.map.figures?.loaded.radiance).toMatchObject({
			nearBlack: 2,
			nearBlackShare: 0.5,
		});
		expect(out).toContain('  file: 0% of 4 radiance texels exactly zero, 50% near-black,');
	});

	it("gives the near-black count of the loader's report for the map, at the loader's line", () => {
		const path = writeMap('speckled', {
			width: 6,
			height: 5,
			lit: (x, y) => [[0, 0, 0], [7, 7, 7], [8, 8, 8], [0, 0, 7], LIT][(x + 2 * y) % 5] ?? null,
		});
		const tool = readMap(path, 2);
		// The report that a load with `report: true` builds, from the functions that it calls.
		const { file, inFile, loaded } = loaderRead(path, 2);
		const loader = lightMapReport(
			lightMapShape(file, 2, true),
			{ radiance: inFile },
			{ radiance: loaded },
		);
		expect(tool.report.figures?.file.radiance).toEqual(loader.file.radiance);
		expect(tool.report.figures?.loaded.radiance).toEqual(loader.loaded.radiance);
		// Six texels of each of three dark kinds: the zeros, byte 7, and the texel whose largest
		// channel is byte 7. Byte 8 lies above the line. The padding fills the zeros from their
		// neighbours, so the padded level holds none.
		expect(loader.file.radiance).toMatchObject({ zero: 6, nearBlack: 18 });
		expect(loader.loaded.radiance.zero).toBe(0);
	});
});

describe('the holes', () => {
	/** A map of `count` one-texel holes in a row, each a texel apart, and one hole two texels wide. */
	const speckled = (name: string, count: number) =>
		writeMap(name, {
			width: 2 * count + 6,
			height: 3,
			lit: (x, y) =>
				y === 1 && ((x % 2 === 1 && x < 2 * count) || x === 2 * count + 2 || x === 2 * count + 3)
					? null
					: LIT,
		});

	it("lists the worst holes, capped in print and in JSON alike, and counts all of them as the loader's W1440", async () => {
		const count = LISTED_HOLES + 5;
		const path = speckled('many-holes', count);
		// A node samples the last one-texel hole.
		const last = 2 * count - 1;
		const model = await writeModel('last-hole', [
			{ name: 'last', corners: dot((last + 0.5) / (2 * count + 6), 0.5, 0.01) },
		]);
		const { out, report: result } = await report(
			'--map',
			path,
			'--mesh',
			model,
			'--padding',
			'0',
			'--threshold',
			'1',
		);
		const { holes } = result.map;
		expect(holes).toMatchObject({
			count: count + 1,
			texels: count + 2,
			more: count + 1 - LISTED_HOLES,
			cut: true,
		});
		expect(holes.listed).toHaveLength(LISTED_HOLES);
		// The sampled hole first, then the wide one, then the others as found.
		// The dot sits on the hole's texel centre: it takes that centre and its own centroid.
		expect(holes.listed[0]).toMatchObject({
			left: last,
			texels: 1,
			samples: 2,
			nodes: [expect.stringMatching(/ last$/)],
		});
		expect(holes.listed[1]).toMatchObject({ left: 2 * count + 2, texels: 2, samples: 0 });
		expect(holes.listed.slice(2).map((hole) => hole.left)).toEqual(
			Array.from({ length: LISTED_HOLES - 2 }, (_, k) => 2 * k + 1),
		);
		expect(out).toContain(
			`holes, worst first: ${LISTED_HOLES} of ${count + 1}, and ${count + 1 - LISTED_HOLES} more not listed`,
		);
		expect(out.match(/^ {4}hole \d+: /gm)).toHaveLength(LISTED_HOLES);
		// The loader's W1440, from the functions that it calls, counts the texels of every hole.
		const { file, loaded } = loaderRead(path, 0);
		expect(lightMapFindings({ loadedRadiance: radianceStats(loaded) })).toEqual([
			{ code: 'W1440', texels: count + 2, of: file.width * file.height },
		]);
		const read = readMap(path, 0);
		expect(read.regions.reduce((sum, region) => sum + region.texels, 0)).toBe(count + 2);
	});

	it('ranks a hole that a sample touches first, then the larger, then the first found', () => {
		const regions = [1, 5, 2, 5, 1].map((texels) => ({
			texels,
			left: 0,
			top: 0,
			right: 0,
			bottom: 0,
		}));
		const holes = () => regions.keys();
		expect(worstHoles(holes(), regions, () => false, 10)).toEqual([1, 3, 2, 0, 4]);
		expect(worstHoles(holes(), regions, (hole) => hole === 4, 3)).toEqual([4, 1, 3]);
		expect(worstHoles(holes(), regions, (hole) => hole === 0 || hole === 2, 3)).toEqual([2, 0, 1]);
		expect(worstHoles(holes(), regions, () => false, 0)).toEqual([]);
	});
});

describe('the pages', () => {
	it("finds the map's pages as the engine does, from the site's root that --root names", async () => {
		const site = join(scratch, 'site');
		mkdirSync(join(site, 'maps'), { recursive: true });
		const made = writeMap('rooted', { width: 2, height: 2, lit: () => LIT });
		const path = join(site, 'maps', 'rooted.json');
		writeFileSync(join(site, 'pages.bin'), readFileSync(join(scratch, 'rooted-radiance.bin')));
		const metadata = JSON.parse(readFileSync(made, 'utf8'));
		writeFileSync(path, JSON.stringify({ ...metadata, radianceFile: '/pages.bin?v=2' }));
		// A page of the same name in the map's folder is the wrong file: it is all zero.
		writeFileSync(join(site, 'maps', 'pages.bin'), new Uint8Array(2 * 2 * 3));
		const rooted = await report('--map', path, '--root', site);
		expect(rooted.code).toBe(0);
		expect(rooted.report.map.faults).toEqual([]);
		expect(rooted.report.map.figures?.file.radiance.zero).toBe(0);
		// Without --root, a name from the site's root fails and names --root, rather than read the
		// file of that name in the map's folder. A backslash starts at the root too, as in a page.
		for (const name of ['/pages.bin?v=2', '\\pages.bin']) {
			writeFileSync(path, JSON.stringify({ ...metadata, radianceFile: name }));
			const unrooted = await report('--map', path);
			expect(unrooted.code).toBe(1);
			expect(unrooted.report.map.faults).toEqual([
				{
					code: null,
					message: `its radianceFile ${name} is named from the site's root; give --root, the folder that stands for the site's root`,
				},
			]);
			const found = await report('--map', path, '--root', site);
			expect(found.code).toBe(0);
			expect(found.report.map.figures?.file.radiance.zero).toBe(0);
		}
		// A name that climbs out of the map's folder is read from the map's folder on disk, as a
		// page reads it from the map's address, with no root.
		mkdirSync(join(site, 'textures'));
		writeFileSync(
			join(site, 'textures', 'x.bin'),
			readFileSync(join(scratch, 'rooted-radiance.bin')),
		);
		writeFileSync(path, JSON.stringify({ ...metadata, radianceFile: '../textures/x.bin' }));
		const climbed = await report('--map', path);
		expect(climbed.code).toBe(0);
		expect(climbed.report.map.faults).toEqual([]);
		expect(climbed.report.map.figures?.file.radiance.zero).toBe(0);
		// With --root, a climb above the root stops at it, as a page's address does: from a root at
		// the map's folder, ../pages.bin is the folder's own all-zero page.
		writeFileSync(path, JSON.stringify({ ...metadata, radianceFile: '../pages.bin' }));
		expect((await report('--map', path)).report.map.figures?.file.radiance.zero).toBe(0);
		const clamped = await report('--map', path, '--root', join(site, 'maps'));
		expect(clamped.report.map.faults).toEqual([]);
		expect(clamped.report.map.figures?.file.radiance.zero).toBe(4);
		// A name from the map's folder needs no root.
		writeFileSync(path, JSON.stringify({ ...metadata, radianceFile: 'pages.bin?v=2' }));
		const local = await report('--map', path);
		expect(local.report.map.faults).toEqual([]);
		expect(local.report.map.figures?.file.radiance.zero).toBe(4);
		// A page that another site serves cannot be read.
		writeFileSync(
			path,
			JSON.stringify({ ...metadata, radianceFile: 'https://cdn.example/pages.bin' }),
		);
		const served = await report('--map', path, '--root', site);
		expect(served.report.map.faults).toEqual([
			{
				code: null,
				message:
					'its radianceFile is served from another site, at https://cdn.example/pages.bin, so the command cannot read it',
			},
		]);
	});

	it('never reads a name with an address of its own as a file of the site, with --root or without', async () => {
		const site = join(scratch, 'own-address');
		mkdirSync(join(site, 'maps'), { recursive: true });
		const made = writeMap('own', { width: 2, height: 2, lit: () => LIT });
		// The files that each name would find as a path of the site, from the root or the map.
		const page = readFileSync(join(scratch, 'own-radiance.bin'));
		writeFileSync(join(site, 'pages.bin'), page);
		writeFileSync(join(site, 'maps', 'pages.bin'), page);
		const path = join(site, 'maps', 'own.json');
		const metadata = JSON.parse(readFileSync(made, 'utf8'));
		for (const name of [
			'https://root.invalid/pages.bin',
			'//root.invalid/pages.bin',
			'https:pages.bin',
			'HTTPS://cdn.example/pages.bin',
			'\\\\cdn.example\\pages.bin',
		]) {
			writeFileSync(path, JSON.stringify({ ...metadata, radianceFile: name }));
			for (const root of [[], ['--root', site]]) {
				const result = await report('--map', path, ...root);
				expect(result.code).toBe(1);
				expect(result.report.map.faults).toEqual([
					{
						code: null,
						message: `its radianceFile is served from another site, at ${name}, so the command cannot read it`,
					},
				]);
			}
		}
	});

	it('reads a name that climbs two folders from the map, with no --root', async () => {
		const site = join(scratch, 'climb');
		mkdirSync(join(site, 'deep', 'er'), { recursive: true });
		mkdirSync(join(site, 'textures'), { recursive: true });
		const made = writeMap('climb', { width: 2, height: 2, lit: () => LIT });
		writeFileSync(
			join(site, 'textures', 'x.bin'),
			readFileSync(join(scratch, 'climb-radiance.bin')),
		);
		const path = join(site, 'deep', 'er', 'climb.json');
		writeFileSync(
			path,
			JSON.stringify({
				...JSON.parse(readFileSync(made, 'utf8')),
				radianceFile: '../../textures/x.bin',
			}),
		);
		const climbed = await report('--map', path);
		expect(climbed.code).toBe(0);
		expect(climbed.report.map.faults).toEqual([]);
		expect(climbed.report.map.figures?.file.radiance.zero).toBe(0);
	});

	it('measures an inline page in base64 and in percent form, as a download reads it', async () => {
		const made = writeMap('inline', {
			width: 16,
			height: 16,
			lit: (x, y) => (x < 8 || y < 2 ? [x * 16, y * 16, 100] : null),
			direction: { width: 8, height: 8, at: () => [0, 0, 127] },
		});
		const metadata = JSON.parse(readFileSync(made, 'utf8'));
		const radiance = readFileSync(join(scratch, 'inline-radiance.bin'));
		const direction = readFileSync(join(scratch, 'inline-direction.bin'));
		const base64 = (bytes: Uint8Array) =>
			`data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}`;
		const percent = (bytes: Uint8Array) =>
			`data:,${[...bytes].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('')}`;
		/** A long name as the report gives it. */
		const shown = (name: string) => `${name.slice(0, 80)}... (${name.length} characters)`;
		const onDisk = await report('--map', made);
		expect(onDisk.report.map.faults).toEqual([]);
		const onDiskFile = onDisk.report.map.file;
		if (!onDiskFile) throw new Error('the map on disk was not read');
		const path = join(scratch, 'inline-page.json');
		for (const [radianceFile, directionFile] of [
			[base64(radiance), percent(direction)],
			[percent(radiance), base64(direction)],
		] as const) {
			writeFileSync(path, JSON.stringify({ ...metadata, radianceFile, directionFile }));
			const inline = await report('--map', path);
			expect(inline.code).toBe(onDisk.code);
			expect(inline.report.map.faults).toEqual([]);
			expect(inline.report.map.figures).toEqual(onDisk.report.map.figures);
			expect(inline.report.map.file).toEqual({
				...onDiskFile,
				radianceFile: shown(radianceFile),
				directionFile: shown(directionFile),
			});
		}
		// A page of the wrong size gets the engine's refusal, with its long name cut.
		const short = base64(radiance.subarray(1));
		writeFileSync(path, JSON.stringify({ ...metadata, radianceFile: short }));
		expect((await report('--map', path)).report.map.faults).toEqual([
			{
				code: null,
				message: `its "${shown(short)}" holds 767 bytes, and 16 x 16 texels of 3 bytes need 768`,
			},
		]);
		// A page that a download refuses fails with the download's reason.
		for (const [name, reason] of [
			['data:;base64,AAEC=A==', 'its base64 does not decode'],
			['data:no-comma', 'it has no comma before its data'],
		]) {
			writeFileSync(path, JSON.stringify({ ...metadata, radianceFile: name }));
			const refused = await report('--map', path);
			expect(refused.code).toBe(1);
			expect(refused.report.map.faults).toEqual([
				{
					code: null,
					message: `its file name "${name}" is an inline page that a download refuses: ${reason}`,
				},
			]);
		}
	});
});
