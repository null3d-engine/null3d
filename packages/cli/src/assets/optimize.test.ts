import { afterAll, describe, expect, it, setDefaultTimeout, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, type GLTF, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { CARD_PIXELS, cardLevelValue } from '@null3d/engine/cards-planner';
import { MeshoptDecoder } from 'meshoptimizer';
import {
	bentGridGlb,
	cardTreeGlb,
	LEVEL_SCENES,
} from '../../../../tests/lib/asset-levels-scenes.ts';
import { ASSET_SCENE, assetSceneGlb } from '../../../../tests/lib/asset-scene.ts';
import { sameModel } from '../../../../tests/lib/glb-bytes.ts';
import { shippedDecoder } from '../../../../tests/lib/meshopt-checks.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { SHARED_LEVELS, sharedLevelGlbs } from '../../../../tests/lib/shared-levels-scene.ts';
import { FILE_LIMITS, FileBudget } from '../../../engine/src/scene/file-limits.ts';
import {
	type GltfData,
	type NodeData,
	parseGltf,
	readContainer,
} from '../../../engine/src/scene/gltf-parse.ts';
import { main } from '../cli.js';
import { encodePng } from '../png.js';
import { CROWN_CARDS, crownDocument } from './card-fixture.ts';
import { buildClusterModel } from './cluster-fixture.js';
import { encodeOnce, encoderPool } from './encoder-pool.js';
import { glbBytes, readGltfFile } from './glb-patch.js';
import { NULL3D_CARDS, planCardMeshes } from './levels.js';
import { lodOf, MSFTLod } from './lod-extension.js';
import { findModels, parseOptimizeArgs } from './optimize.js';
import {
	DEFAULT_OPTIONS,
	decodedBytes,
	ENGINE_FILE_LIMITS,
	optimizeModel,
	refuseWhatTheEngineRefuses,
} from './pipeline.js';
import { reportLines, shownBytes } from './report.js';
import { CARD_ATTRIBUTE } from './shaders.js';

// Texture encodes take seconds each on a busy machine or a CI runner of four cores.
setDefaultTimeout(scaledBudget(60_000));

const ROOT = join(import.meta.dir, '../../../..');
const at = (path: string) => join(ROOT, path);

/**
 * Set to write the scene and the tool's outputs again, after a change that the outputs must take:
 * NULL3D_WRITE_ASSET_SCENE=1 bun test packages/cli/src/assets/optimize.test.ts
 */
const WRITE = process.env.NULL3D_WRITE_ASSET_SCENE !== undefined;

if (WRITE) {
	mkdirSync(join(at(ASSET_SCENE.source), '..'), { recursive: true });
	writeFileSync(at(ASSET_SCENE.source), assetSceneGlb());
	for (const [path, make] of [
		[LEVEL_SCENES.cardTree, cardTreeGlb],
		[LEVEL_SCENES.bentGrid, bentGridGlb],
	] as const) {
		mkdirSync(join(at(path), '..'), { recursive: true });
		writeFileSync(at(path), make());
	}
}

const pool = encoderPool(4);
const encode = encodeOnce((job) => pool.encode(job));
afterAll(() => pool.close());

const scratch = mkdtempSync(join(tmpdir(), 'null3d-assets-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const optimized = optimizeModel(at(ASSET_SCENE.source), DEFAULT_OPTIONS, encode);
const lodMeshopt = optimizeModel(at(ASSET_SCENE.source), { ...DEFAULT_OPTIONS, lod: true }, encode);
const withTrees = optimizeModel(at(ASSET_SCENE.source), { ...DEFAULT_OPTIONS, bvh: 1 }, encode);
// The two scenes that prove the leaf-card step and the texture-coordinate weight, with the level
// files that the picture test loads.
const cardTreeLod = optimizeModel(
	at(LEVEL_SCENES.cardTree),
	{ ...DEFAULT_OPTIONS, lod: true },
	encode,
);
const bentGridLod = optimizeModel(
	at(LEVEL_SCENES.bentGrid),
	{ ...DEFAULT_OPTIONS, lod: true },
	encode,
);

/**
 * An output as glTF-Transform reads it, with meshopt's decoder: written to a folder with its
 * texture files, since a binary file that names other files reads only from disk.
 */
async function readOutput(model: { glb: Uint8Array; files: Map<string, Uint8Array> }) {
	const folder = mkdtempSync(join(scratch, 'read-'));
	mkdirSync(join(folder, 'textures'));
	for (const [name, bytes] of model.files) writeFileSync(join(folder, 'textures', name), bytes);
	writeFileSync(join(folder, 'model.glb'), model.glb);
	await MeshoptDecoder.ready;
	return new NodeIO()
		.registerExtensions([...ALL_EXTENSIONS, MSFTLod])
		.registerDependencies({ 'meshopt.decoder': MeshoptDecoder })
		.read(join(folder, 'model.glb'));
}

/** The JSON of a binary glTF file. */
function glbJson(glb: Uint8Array) {
	const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
	return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
}

/** The paths at which two JSON values differ, with both values, for a diagnostic log. */
function jsonDiff(a: unknown, b: unknown, path = ''): string[] {
	if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b))
		return [`${path}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`];
	if (a === null || b === null || typeof a !== 'object')
		return a === b ? [] : [`${path}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`];
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return [`${path}: ${a.length} entries -> ${b.length} entries`];
		return a.flatMap((value, i) => jsonDiff(value, b[i], `${path}[${i}]`));
	}
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap((key) =>
		jsonDiff(left[key], right[key], `${path}/${key}`),
	);
}

/** Where two files differ, in bytes and in their JSON, for a diagnostic log. */
function bytesReport(a: Uint8Array, b: Uint8Array): string {
	const differing: number[] = [];
	for (let at = 0; at < Math.max(a.length, b.length) && differing.length < 12; at++)
		if (a[at] !== b[at]) differing.push(at);
	const json = differing.length > 0 ? jsonDiff(glbJson(a), glbJson(b)).slice(0, 20) : [];
	return [
		`${process.platform}/${process.arch}, ${a.length} bytes drawn against ${b.length} bytes held`,
		`first differing offsets: ${differing.join(', ')}`,
		...json.map((line) => `  ${line}`),
	].join('\n');
}

/** The meshopt decoder that the engine's glTF worker loads. */
const decode = await shippedDecoder();

/** A file's data as the engine's loader parses it, with the buffers inside it. */
const parse = (glb: Uint8Array): GltfData =>
	parseGltf(
		readContainer(glb, 'https://example.com/scene.glb'),
		new Map(),
		'https://example.com/scene.glb',
		{ meshopt: decode },
	);

/** A node's matrix in the scene, column-major, from the parsed nodes. */
function worldMatrix(nodes: readonly NodeData[], k: number): number[] {
	const node = nodes[k] as NodeData;
	const local = trs(node.transform);
	return node.parent < 0 ? local : multiply(worldMatrix(nodes, node.parent), local);
}

function trs(t: ArrayLike<number>): number[] {
	const [px, py, pz, x, y, z, w, sx, sy, sz] = Array.from(t) as number[];
	return [
		(1 - 2 * (y! * y! + z! * z!)) * sx!,
		2 * (x! * y! + z! * w!) * sx!,
		2 * (x! * z! - y! * w!) * sx!,
		0,
		2 * (x! * y! - z! * w!) * sy!,
		(1 - 2 * (x! * x! + z! * z!)) * sy!,
		2 * (y! * z! + x! * w!) * sy!,
		0,
		2 * (x! * z! + y! * w!) * sz!,
		2 * (y! * z! - x! * w!) * sz!,
		(1 - 2 * (x! * x! + y! * y!)) * sz!,
		0,
		px!,
		py!,
		pz!,
		1,
	];
}

function multiply(a: readonly number[], b: readonly number[]): number[] {
	const out = new Array(16).fill(0);
	for (let c = 0; c < 4; c++)
		for (let r = 0; r < 4; r++)
			for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r]! * b[c * 4 + k]!;
	return out;
}

/** The value of an attribute's element as the GPU reads it: normalized integers as fractions. */
function read(
	data: { array: ArrayLike<number> & { BYTES_PER_ELEMENT: number }; normalized: boolean },
	i: number,
) {
	const value = data.array[i] as number;
	if (!data.normalized || data.array instanceof Float32Array) return value;
	const bits = data.array.BYTES_PER_ELEMENT * 8;
	const signed = data.array instanceof Int8Array || data.array instanceof Int16Array;
	const max = 2 ** (signed ? bits - 1 : bits) - 1;
	return Math.max(value / max, -1);
}

/**
 * Every triangle that a parsed scene draws, in the scene's space: each corner's position, normal
 * and first texture coordinates, by node and instance.
 */
function drawnTriangles(data: GltfData) {
	const corners: { position: number[]; normal: number[]; uv: number[] }[][] = [];
	data.nodes.forEach((node, k) => {
		if (node.mesh < 0) return;
		const world = worldMatrix(data.nodes, k);
		const instances = node.instancing
			? Array.from({ length: node.instancing.count }, (_, i) =>
					trs([
						...node.instancing!.positions.subarray(i * 3, i * 3 + 3),
						...node.instancing!.rotations.subarray(i * 4, i * 4 + 4),
						...node.instancing!.scales.subarray(i * 3, i * 3 + 3),
					]),
				)
			: [trs([0, 0, 0, 0, 0, 0, 1, 1, 1, 1])];
		for (const instance of instances) {
			const m = multiply(world, instance);
			for (const prim of data.meshes[node.mesh]!.primitives) {
				const count = prim.positions.array.length / 3;
				const indices = prim.indices ?? Uint32Array.from({ length: count }, (_, i) => i);
				const corner = (v: number) => {
					const p = [0, 1, 2].map((c) => read(prim.positions as never, v * 3 + c));
					const n = prim.normals
						? [0, 1, 2].map((c) => read(prim.normals as never, v * 3 + c))
						: [0, 0, 0];
					return {
						position: [0, 1, 2].map(
							(r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!,
						),
						normal: [0, 1, 2].map((r) => m[r]! * n[0]! + m[4 + r]! * n[1]! + m[8 + r]! * n[2]!),
						uv: prim.uvs
							? [read(prim.uvs as never, v * 2), read(prim.uvs as never, v * 2 + 1)]
							: [0, 0],
					};
				};
				for (let t = 0; t < indices.length; t += 3)
					corners.push([corner(indices[t]!), corner(indices[t + 1]!), corner(indices[t + 2]!)]);
			}
		}
	});
	return corners;
}

type Corner = ReturnType<typeof drawnTriangles>[number][number];

/** A triangle's center. */
const center = (tri: readonly Corner[]) =>
	[0, 1, 2].map((c) => (tri[0]!.position[c]! + tri[1]!.position[c]! + tri[2]!.position[c]!) / 3);

/**
 * For each triangle of `output`, the triangle of `source` whose center lies nearest, found through
 * a grid of cells `step` wide.
 */
function nearestTwins(source: Corner[][], output: Corner[][], step: number) {
	const cells = new Map<string, Corner[][]>();
	const cell = (p: number[]) => p.map((v) => Math.floor(v / step));
	for (const tri of source) {
		const key = cell(center(tri)).join(',');
		cells.set(key, [...(cells.get(key) ?? []), tri]);
	}
	return output.map((tri) => {
		const c = center(tri);
		const [x, y, z] = cell(c) as [number, number, number];
		let best: Corner[] | undefined;
		let bestDistance = Infinity;
		for (let dx = -1; dx <= 1; dx++)
			for (let dy = -1; dy <= 1; dy++)
				for (let dz = -1; dz <= 1; dz++)
					for (const twin of cells.get(`${x + dx},${y + dy},${z + dz}`) ?? []) {
						const d = Math.hypot(...center(twin).map((v, k) => v - c[k]!));
						if (d < bestDistance) [best, bestDistance] = [twin, d];
					}
		return best;
	});
}

describe('assets optimize on the test scene', () => {
	it('writes the bytes that the repository holds, which CI checks on another CPU and system', async () => {
		const model = await optimized;
		const lod = await lodMeshopt;
		const trees = await withTrees;
		if (WRITE) {
			rmSync(at(ASSET_SCENE.textures), { recursive: true, force: true });
			mkdirSync(at(ASSET_SCENE.textures), { recursive: true });
			writeFileSync(at(ASSET_SCENE.optimized), model.glb);
			writeFileSync(at(ASSET_SCENE.lodMeshopt), lod.glb);
			writeFileSync(at(ASSET_SCENE.trees), trees.glb);
			for (const [name, bytes] of [...model.files, ...lod.files, ...trees.files])
				writeFileSync(join(at(ASSET_SCENE.textures), name), bytes);
		}
		expect(sameModel(model.glb, readFileSync(at(ASSET_SCENE.optimized)))).toBe(true);
		expect(sameModel(lod.glb, readFileSync(at(ASSET_SCENE.lodMeshopt)))).toBe(true);
		expect(sameModel(trees.glb, readFileSync(at(ASSET_SCENE.trees)))).toBe(true);
		// Every part of the scene stores its tree.
		expect(trees.report.spatial).toMatchObject({ trees: 4, blockers: 3 });
		expect([...trees.files.keys()].sort()).toEqual([...model.files.keys()].sort());
		expect(readdirSync(at(ASSET_SCENE.textures)).sort()).toEqual([...model.files.keys()].sort());
		for (const [name, bytes] of model.files)
			expect(Buffer.from(bytes).equals(readFileSync(join(at(ASSET_SCENE.textures), name)))).toBe(
				true,
			);
		expect([...lod.files.keys()].sort()).toEqual([...model.files.keys()].sort());
	});

	it('writes the same bytes again, with one encoder thread or several', async () => {
		const model = await optimized;
		const single = encoderPool(1);
		try {
			const again = await optimizeModel(at(ASSET_SCENE.source), DEFAULT_OPTIONS, (job) =>
				single.encode(job),
			);
			expect(Buffer.from(again.glb).equals(Buffer.from(model.glb))).toBe(true);
			expect([...again.files].map(([n, b]) => [n, Buffer.from(b).toString('base64')])).toEqual(
				[...model.files].map(([n, b]) => [n, Buffer.from(b).toString('base64')]),
			);
		} finally {
			await single.close();
		}
	});

	it("draws the source's triangles, within a step of the quantized positions", async () => {
		const source = drawnTriangles(parse(readFileSync(at(ASSET_SCENE.source))));
		const output = drawnTriangles(parse((await optimized).glb));
		expect(output.length).toBe(source.length);
		// The scene spans 6 m, which 14-bit positions split into steps of 0.37 mm.
		const twins = nearestTwins(source, output, 0.005);
		for (const [k, tri] of output.entries()) {
			const twin = twins[k];
			expect(twin).toBeDefined();
			if (!twin) continue;
			const corner = (t: typeof tri, i: number) => t[i]!;
			// The corners may start at another one; match each output corner to its nearest.
			for (let i = 0; i < 3; i++) {
				const out = corner(tri, i);
				// Corners at one place may differ in coordinates, as at a seam, so both count.
				const distance = (a: typeof out) =>
					Math.hypot(...a.position.map((v, c) => v - out.position[c]!)) +
					Math.hypot(...a.uv.map((v, c) => v - out.uv[c]!));
				const near = [0, 1, 2]
					.map((j) => corner(twin, j))
					.sort((a, b) => distance(a) - distance(b))[0]!;
				for (let c = 0; c < 3; c++) {
					expect(Math.abs(out.position[c]! - near.position[c]!)).toBeLessThan(0.001);
					const length = Math.hypot(...near.normal);
					const outLength = Math.hypot(...out.normal);
					expect(Math.abs(out.normal[c]! / outLength - near.normal[c]! / length)).toBeLessThan(
						0.02,
					);
				}
				for (let c = 0; c < 2; c++) expect(Math.abs(out.uv[c]! - near.uv[c]!)).toBeLessThan(1e-4);
			}
		}
	});

	it('stores what meshopt compressed exactly as the uncompressed file holds it', async () => {
		const plain = await readOutput(
			await optimizeModel(at(ASSET_SCENE.source), { ...DEFAULT_OPTIONS, meshopt: false }, encode),
		);
		const compressed = await readOutput(await optimized);
		// meshopt's index codec may start each triangle at another corner, which draws the same.
		const turned = (array: number[]) => {
			const out: number[] = [];
			for (let t = 0; t < array.length; t += 3) {
				const tri = array.slice(t, t + 3);
				const first = tri.indexOf(Math.min(...tri));
				out.push(...[0, 1, 2].map((k) => tri[(first + k) % 3]!));
			}
			return out;
		};
		const values = (accessor: { getArray(): ArrayLike<number> | null } | null) =>
			Array.from(accessor?.getArray() ?? []);
		const streams = (doc: typeof plain) =>
			doc
				.getRoot()
				.listMeshes()
				.flatMap((mesh) =>
					mesh.listPrimitives().map((prim) => ({
						indices: turned(values(prim.getIndices())),
						attributes: prim
							.listSemantics()
							.map((semantic) => [semantic, values(prim.getAttribute(semantic))]),
					})),
				);
		expect(streams(compressed)).toEqual(streams(plain));
		expect(
			compressed
				.getRoot()
				.listExtensionsUsed()
				.map((e) => e.extensionName),
		).toContain('EXT_meshopt_compression');
	});

	it('gives the ball levels of detail that share its vertices, and leaves the small meshes alone', async () => {
		const doc = await readOutput(await lodMeshopt);
		const ball = doc
			.getRoot()
			.listNodes()
			.find((n) => n.getName() === 'Ball')!;
		const lod = lodOf(ball)!;
		const levels = lod.listLevels();
		expect(levels.length).toBeGreaterThanOrEqual(3);
		const triangles = [ball, ...levels].map(
			(n) => n.getMesh()!.listPrimitives()[0]!.getIndices()!.getCount() / 3,
		);
		expect(triangles[0]).toBe(48 * 24 * 2);
		for (let k = 1; k < triangles.length; k++)
			expect(triangles[k]!).toBeLessThan(triangles[k - 1]! * 0.75);
		// Each level's error, in the units of the ball's stored positions, grows by half or more.
		const errors = lod.getErrors();
		expect(errors.length).toBe(levels.length);
		expect(errors[0]!).toBeGreaterThan(0);
		for (let k = 1; k < errors.length; k++)
			expect(errors[k]!).toBeGreaterThanOrEqual(errors[k - 1]! * 1.5 * (1 - 1e-6));
		const coverage = lod.getCoverage();
		expect(coverage.length).toBe(levels.length + 1);
		expect(coverage.at(-1)).toBe(0);
		for (let k = 1; k < coverage.length; k++) expect(coverage[k]!).toBeLessThan(coverage[k - 1]!);
		for (const level of levels) {
			expect(level.getMesh()!.listPrimitives()[0]!.getAttribute('POSITION')).toBe(
				ball.getMesh()!.listPrimitives()[0]!.getAttribute('POSITION'),
			);
			expect(level.getTranslation()).toEqual(ball.getTranslation());
			expect(level.listParents().some((p) => p.propertyType === 'Scene')).toBe(false);
		}
		const withLevels = doc
			.getRoot()
			.listNodes()
			.filter((n) => lodOf(n) !== null);
		expect(withLevels.map((n) => n.getName())).toEqual(['Ball']);
		const report = (await lodMeshopt).report;
		expect(report.lodMeshes).toBe(1);
		expect(report.lodTriangles).toEqual(triangles);
		expect(reportLines(report).join('\n')).toContain(
			`  levels of detail for 1 mesh: ${triangles.map((n) => n.toLocaleString('en-US')).join(', ')} triangles`,
		);
	});

	it('refuses a model that requires KHR_meshopt_compression, and says why', async () => {
		const path = join(scratch, 'khronos-meshopt.gltf');
		const name = 'KHR_meshopt_compression';
		writeFileSync(
			path,
			JSON.stringify({
				asset: { version: '2.0' },
				extensionsUsed: [name],
				extensionsRequired: [name],
			}),
		);
		await expect(optimizeModel(path, DEFAULT_OPTIONS, encode)).rejects.toThrow(
			`khronos-meshopt.gltf requires ${name}, which the tool reads but cannot write back under that name: it would write EXT_meshopt_compression`,
		);
	});

	it('names each extension it drops, and keeps the extras of every object that survives', async () => {
		const file = readGltfFile(at(ASSET_SCENE.source));
		const json = structuredClone(file.json);
		json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), 'VENUE_installation'])];
		json.extras = { root: 1 };
		json.asset.extras = { asset: 1 };
		json.scenes[0].extras = { scene: 1 };
		json.nodes[0].extras = { node: 1 };
		json.meshes[0].extras = { mesh: 1 };
		json.materials[0].extras = { material: 1 };
		json.textures[0].extras = { texture: 1 };
		json.images[0].extras = { image: 1 };
		const source = json.textures[0].source;
		const path = join(scratch, 'extras.glb');
		writeFileSync(path, glbBytes(JSON.stringify(json), file.bin, file.rest));
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		expect(model.report.droppedExtensions).toEqual(['VENUE_installation']);
		const out = glbJson(model.glb);
		expect(out.extras).toEqual({ root: 1 });
		expect(out.asset.extras).toMatchObject({ asset: 1 });
		expect(out.scenes[0].extras).toEqual({ scene: 1 });
		expect(out.nodes.some((node: any) => node.extras?.node === 1)).toBe(true);
		expect(out.meshes.some((mesh: any) => mesh.extras?.mesh === 1)).toBe(true);
		expect(out.materials.some((material: any) => material.extras?.material === 1)).toBe(true);
		// A texture's entry and its image are separate objects in the file, and each keeps its extras.
		expect(out.textures[source].extras).toEqual({ texture: 1 });
		expect(out.images[0].extras).toEqual({ image: 1 });
	});

	it('reads Draco data, and writes the meshes without it', async () => {
		const require = createRequire(import.meta.url);
		const draco3d = require('draco3d');
		const io = new NodeIO().registerExtensions([...ALL_EXTENSIONS, MSFTLod]).registerDependencies({
			'draco3d.encoder': await draco3d.createEncoderModule(),
			'draco3d.decoder': await draco3d.createDecoderModule(),
		});
		const doc = await io.read(at(ASSET_SCENE.source));
		doc.createExtension(KHRDracoMeshCompression).setRequired(true);
		const file = join(scratch, 'draco.glb');
		writeFileSync(file, await io.writeBinary(doc));
		expect(glbJson(readFileSync(file)).extensionsRequired).toContain('KHR_draco_mesh_compression');
		const model = await optimizeModel(file, DEFAULT_OPTIONS, encode);
		expect(glbJson(model.glb).extensionsUsed).not.toContain('KHR_draco_mesh_compression');
		// Draco drops triangles whose corners meet, such as those at the ball's poles, so compare
		// with what the Draco file holds.
		const held = (await io.read(file))
			.getRoot()
			.listMeshes()
			.map((mesh) => mesh.listPrimitives()[0]!.getIndices()!.getCount());
		expect(parse(model.glb).meshes.map((mesh) => mesh.primitives[0]!.indices!.length)).toEqual(
			held,
		);
	});

	it('quantizes each stream to the type its values allow', async () => {
		const data = parse((await optimized).glb);
		const named = (name: string) => data.meshes.find((m) => m.name === name)!.primitives[0]!;
		const ball = named('ball');
		expect(ball.positions.array).toBeInstanceOf(Uint16Array);
		expect(ball.positions.normalized).toBe(false);
		expect(ball.normals?.array).toBeInstanceOf(Int8Array);
		expect(ball.uvs?.array).toBeInstanceOf(Uint16Array);
		expect(named('post').colors?.array).toBeInstanceOf(Uint8Array);
		// The floor's coordinates run to 3, past what normalized integers hold.
		expect(named('floor').uvs?.array).toBeInstanceOf(Float32Array);
		// The stand's node has a child, so its mesh moved to a new child with the dequantizing transform.
		const stand = data.nodes.findIndex((n) => n.name === 'Stand');
		expect(data.nodes[stand]!.mesh).toBe(-1);
		expect(data.nodes.filter((n) => n.parent === stand).map((n) => n.name)).toEqual([
			'Badge',
			'Stand',
		]);
	});

	it('names each KTX2 file through KHR_texture_basisu, as glTF asks', async () => {
		const json = glbJson((await optimized).glb);
		expect(json.extensionsRequired).toContain('KHR_texture_basisu');
		expect(json.textures.length).toBeGreaterThan(0);
		for (const texture of json.textures) {
			expect(texture.source).toBeUndefined();
			expect(json.images[texture.extensions.KHR_texture_basisu.source].uri).toMatch(/\.ktx2$/);
		}
	});

	it('reports what the scene draws and what its textures take', async () => {
		const { report } = await optimized;
		expect(report).toMatchObject({
			name: 'asset-scene.glb',
			meshes: 4,
			parts: 4,
			objects: 8,
			triangles: 6 * 2 * 6 + 2 + 48 * 24 * 2,
			lodMeshes: 0,
			lodTriangles: [],
			// The stand and the posts are boxes of one shape, apart from the posts' colors, so their
			// positions, normals, coordinates and indices merge.
			merged: { textures: 0, materials: 0, accessors: 4, meshes: 0 },
		});
		// The ball, the stand and the post enclose space; the floor is one flat square. No part
		// has the triangles of a stored tree by default.
		expect(report.spatial).toMatchObject({ blockers: 3, ownBlockers: 0, trees: 0, treeBytes: 0 });
		expect(report.spatial.noBlocker.map((n) => n.mesh)).toEqual(['floor']);
		const lines = reportLines(report).join('\n');
		expect(lines).toContain(
			`  blockers for 3 meshes: ${report.spatial.blockerTriangles} triangles`,
		);
		expect(lines).toContain('  no blocker for 1 mesh:\n    floor: ');
		expect(report.bounds.min.map((v) => Math.round(v * 100) / 100)).toEqual([-3, -0.2, -3]);
		// The ball's metal-rough map takes its normal map's detail in its roughness levels, and
		// so UASTC.
		expect(report.textureGroups).toEqual([
			{ key: '128x64 etc1s srgb', count: 1 },
			{ key: '32x32 uastc linear', count: 1 },
			{ key: '64x64 uastc linear', count: 1 },
		]);
		expect(report.textures.filter((t) => t.baked).map((t) => [t.width, t.height])).toEqual([
			[32, 32],
		]);
		expect(report.unbaked).toEqual([]);
		expect(report.partialBlocks).toEqual([]);
		expect(lines).toContain('  roughness levels baked from normal maps: 1 texture');
		const color = report.textures.find((t) => t.name === 'stripes')!;
		expect([color.sourceWidth, color.sourceHeight, color.width, color.height]).toEqual([
			96, 48, 128, 64,
		]);
		// ETC1S without alpha takes 8 bytes for each block of 4 x 4 texels with ETC2, and 16 with
		// BC7. Every level counts, down to 1 x 1, and a level under 4 texels takes a whole block.
		const mips = (w: number, h: number, block: number) => {
			let total = 0;
			for (; ; w = Math.max(1, w / 2), h = Math.max(1, h / 2)) {
				total += block ? Math.ceil(w / 4) * Math.ceil(h / 4) * block : w * h * 4;
				if (w === 1 && h === 1) return total;
			}
		};
		expect(report.textureMemory).toEqual({
			etc2: mips(128, 64, 8) + mips(32, 32, 16) + mips(64, 64, 16),
			bc7: mips(128, 64, 16) + mips(32, 32, 16) + mips(64, 64, 16),
			rgba8: mips(128, 64, 0) + mips(32, 32, 0) + mips(64, 64, 0),
		});
		// The report gives each texture's own cost, and names it in the terminal.
		expect(report.textureBytes.find((t) => t.name === 'stripes')).toEqual({
			name: 'stripes',
			width: 128,
			height: 64,
			codec: 'etc1s',
			etc2: mips(128, 64, 8),
			bc7: mips(128, 64, 16),
			rgba8: mips(128, 64, 0),
		});
		expect(lines).toContain(
			`    stripes: 128x64 etc1s, ${shownBytes(mips(128, 64, 8))} with ETC2 and ASTC`,
		);
	});
});

describe("the engine's limits on one file", () => {
	const MIB = 1024 * 1024;

	it('are the limits that the engine reads files with', () => {
		const { itemBytes, modelFloorBytes, modelRatio, modelCapBytes } = FILE_LIMITS;
		expect<Record<string, number>>(ENGINE_FILE_LIMITS).toEqual({
			itemBytes,
			modelFloorBytes,
			modelRatio,
			modelCapBytes,
		});
	});

	it("count what the engine's loader takes from a file's budget, with trees, levels and patches", async () => {
		const models = [
			await optimized,
			await lodMeshopt,
			await withTrees,
			await buildClusterModel(),
			await optimizeModel(at(ASSET_SCENE.source), { ...DEFAULT_OPTIONS, meshopt: false }, encode),
		];
		for (const { glb } of models) {
			const take = spyOn(FileBudget.prototype, 'takeBlock');
			try {
				parse(glb);
				const charged = take.mock.calls.reduce((sum, [bytes]) => sum + bytes, 0);
				expect(decodedBytes(glbJson(glb)).total).toBe(charged);
			} finally {
				take.mockRestore();
			}
		}
	});

	it('refuse an output that the engine refuses, and say to split the scene', () => {
		/** A file of `lists` index lists of `bytes` each, in one block of meshopt data. */
		const file = (lists: number, bytes: number): GLTF.IGLTF => ({
			asset: { version: '2.0' },
			bufferViews: [
				{
					buffer: 0,
					byteLength: lists * bytes,
					extensions: {
						EXT_meshopt_compression: {
							buffer: 0,
							byteLength: 1,
							count: (lists * bytes) / 4,
							byteStride: 4,
							mode: 'TRIANGLES',
						},
					},
				},
			],
			accessors: Array.from({ length: lists }, (_, k) => ({
				bufferView: 0,
				byteOffset: k * bytes,
				componentType: 5125 as const,
				count: bytes / 4,
				type: 'SCALAR' as const,
			})),
		});
		// A block past one array's limit loads, while each list in it stays within that limit.
		const block = file(9, 30 * MIB);
		expect(decodedBytes(block).total).toBe(2 * 270 * MIB);
		expect(() => refuseWhatTheEngineRefuses(block, 16 * MIB)).not.toThrow();
		expect(() => refuseWhatTheEngineRefuses(block, 10 * MIB)).toThrow(
			'the engine would refuse the output: it decodes to 540.0 MB, more than the 384.0 MB that one model file may decode to. Split the scene into several files',
		);
		expect(() => refuseWhatTheEngineRefuses(file(20, 30 * MIB), 1024 * MIB)).toThrow(
			'more than the 1024.0 MB that one model file may decode to',
		);
		expect(() => refuseWhatTheEngineRefuses(file(1, 260 * MIB), 1024 * MIB)).toThrow(
			'accessor 0 holds 260.0 MB, more than the 256.0 MB that one array may hold. Split the scene into several files',
		);
	});
});

describe('the command', () => {
	const log = spyOn(console, 'log').mockImplementation(() => {});
	const error = spyOn(console, 'error').mockImplementation(() => {});
	afterAll(() => {
		log.mockRestore();
		error.mockRestore();
	});

	it('reads its options and refuses wrong ones', () => {
		expect(
			parseOptimizeArgs(['in.glb', 'out', '--lod', '--max-texture-size', '512', '--jobs', '2']),
		).toMatchObject({
			options: { lod: true, maxTextureSize: 512, textureQuality: 'size', meshopt: true },
			jobs: 2,
		});
		expect(() => parseOptimizeArgs(['in.glb'])).toThrow(
			'it takes an input file or folder and an output folder, not 1 argument',
		);
		expect(parseOptimizeArgs(['a', 'b']).options.maxTextureSize).toBe(2048);
		expect(parseOptimizeArgs(['a', 'b', '--max-texture-size', '4096']).options.maxTextureSize).toBe(
			4096,
		);
		expect(() => parseOptimizeArgs(['a', 'b', '--max-texture-size', '8192'])).toThrow(
			'a power of two from 1 to 4096',
		);
		expect(() => parseOptimizeArgs(['a', 'b', '--max-texture-size', '1000'])).toThrow('not "1000"');
		expect(() => parseOptimizeArgs(['a', 'b', '--texture-quality', 'best'])).toThrow(
			'takes size or high',
		);
		expect(parseOptimizeArgs(['a', 'b', '--compression', 'none']).options.meshopt).toBe(false);
		expect(() => parseOptimizeArgs(['a', 'b', '--compression', 'draco'])).toThrow(
			'takes none or meshopt',
		);
		expect(parseOptimizeArgs(['a', 'b']).options).toMatchObject({ blockers: true, bvh: 20_000 });
		expect(parseOptimizeArgs(['a', 'b']).options.roughnessBake).toBe(true);
		expect(parseOptimizeArgs(['a', 'b', '--no-roughness-bake']).options.roughnessBake).toBe(false);
		expect(parseOptimizeArgs(['a', 'b', '--no-blockers', '--bvh', '5000']).options).toMatchObject({
			blockers: false,
			bvh: 5000,
		});
		expect(parseOptimizeArgs(['a', 'b', '--bvh', '0']).options.bvh).toBe(0);
		expect(parseOptimizeArgs(['a', 'b', '--lod']).options.cards).toBe(true);
		expect(parseOptimizeArgs(['a', 'b', '--lod', '--no-cards']).options.cards).toBe(false);
		expect(() => parseOptimizeArgs(['a', 'b', '--no-cards'])).toThrow('so it needs --lod');
		expect(parseOptimizeArgs(['a', 'b']).options).toMatchObject({
			simplify: 1,
			simplifyError: 0.01,
		});
		expect(
			parseOptimizeArgs(['a', 'b', '--simplify', '0.5', '--simplify-error', '0.05']).options,
		).toMatchObject({ simplify: 0.5, simplifyError: 0.05 });
		for (const bad of ['0', '1.5', 'half'])
			expect(() => parseOptimizeArgs(['a', 'b', '--simplify', bad])).toThrow(`not "${bad}"`);
		expect(() => parseOptimizeArgs(['a', 'b', '--simplify-error', '2'])).toThrow('not "2"');
		for (const bad of ['-1', '1.5', 'all'])
			expect(() => parseOptimizeArgs(['a', 'b', `--bvh=${bad}`])).toThrow(`not "${bad}"`);
		expect(parseOptimizeArgs(['a', 'b']).options.texturePadding).toBe(8);
		expect(parseOptimizeArgs(['a', 'b', '--texture-padding', '0']).options.texturePadding).toBe(0);
		expect(parseOptimizeArgs(['a', 'b', '--texture-padding', '16']).options.texturePadding).toBe(
			16,
		);
		for (const bad of ['-1', '2.5', 'wide'])
			expect(() => parseOptimizeArgs(['a', 'b', `--texture-padding=${bad}`])).toThrow(
				`--texture-padding takes a whole number of texels from 0, such as 8, not "${bad}"`,
			);
	});

	it('optimizes each model of a folder into the output folder, with the textures in one folder', async () => {
		const input = join(scratch, 'in');
		mkdirSync(join(input, 'props'), { recursive: true });
		const scene = readFileSync(at(ASSET_SCENE.source));
		writeFileSync(join(input, 'a.glb'), scene);
		writeFileSync(join(input, 'props', 'b.glb'), scene);
		const output = join(input, 'out');
		expect(findModels(input, output).map((m) => m.place)).toEqual([
			'a.glb',
			join('props', 'b.glb'),
		]);
		expect(
			await main([
				'assets',
				'optimize',
				input,
				output,
				'--jobs',
				'2',
				'--report',
				join(scratch, 'report.json'),
			]),
		).toBe(0);
		const textures = readdirSync(join(output, 'textures')).sort();
		expect(textures).toEqual([...(await optimized).files.keys()].sort());
		const uris = (file: string) =>
			glbJson(readFileSync(file)).images.map((i: { uri: string }) => i.uri);
		expect(uris(join(output, 'a.glb')).every((uri: string) => uri.startsWith('textures/'))).toBe(
			true,
		);
		expect(
			uris(join(output, 'props', 'b.glb')).every((uri: string) => uri.startsWith('../textures/')),
		).toBe(true);
		const json = JSON.parse(readFileSync(join(scratch, 'report.json'), 'utf8'));
		expect(json.models.map((m: { name: string }) => m.name)).toEqual(['a.glb', 'b.glb']);
		// Both models read every texture file, and the report names them for each.
		expect(json.sharedTextures.map((t: { file: string }) => t.file).sort()).toEqual(
			textures.map((name) => `textures/${name}`),
		);
		for (const shared of json.sharedTextures)
			expect(shared.models).toEqual(['a.glb', 'props/b.glb']);
		// A second run into the same folder skips the files it wrote.
		expect(findModels(input, output)).toHaveLength(2);
	});

	it('warns about a model it did not write that shares an image with black space', async () => {
		// One image with two bright squares apart, and black between them. The run pads it around
		// the islands of the model it writes. A second model under the output folder holds its own
		// copy of the image and its islands on the other square, with black beside them.
		const side = 64;
		const data = new Uint8Array(side * side * 4);
		for (let t = 0; t < side * side; t++) data.set([0, 0, 0, 255], t * 4);
		const bright = [200, 60, 60, 255];
		const squares: [number, number][] = [
			[0, 0],
			[32, 32],
		];
		for (const [x0, y0] of squares)
			for (let y = y0; y < y0 + 16; y++)
				for (let x = x0; x < x0 + 16; x++) data.set(bright, (y * side + x) * 4);
		const image = encodePng({ width: side, height: side, data });
		const model = (uvs: number[]) => {
			const doc = new Document();
			const buffer = doc.createBuffer();
			const accessor = (type: 'VEC3' | 'VEC2' | 'SCALAR', array: Float32Array | Uint16Array) =>
				doc
					.createAccessor()
					.setType(type)
					.setArray(array as never)
					.setBuffer(buffer);
			const texture = doc.createTexture('tex').setImage(image).setMimeType('image/png');
			const material = doc.createMaterial('m').setBaseColorTexture(texture);
			const primitive = doc
				.createPrimitive()
				.setAttribute(
					'POSITION',
					accessor('VEC3', Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0)),
				)
				.setAttribute('TEXCOORD_0', accessor('VEC2', Float32Array.from(uvs)))
				.setIndices(accessor('SCALAR', Uint16Array.of(0, 1, 2, 2, 1, 3)))
				.setMaterial(material);
			doc
				.createScene()
				.addChild(doc.createNode('part').setMesh(doc.createMesh('part').addPrimitive(primitive)));
			return doc;
		};
		const square = (x: number, y: number) => [
			x / side,
			y / side,
			(x + 16) / side,
			y / side,
			x / side,
			(y + 16) / side,
			(x + 16) / side,
			(y + 16) / side,
		];
		const input = join(scratch, 'warn-in');
		const output = join(input, 'out');
		mkdirSync(output, { recursive: true });
		writeFileSync(join(input, 'a.glb'), await new NodeIO().writeBinary(model(square(0, 0))));
		writeFileSync(
			join(output, 'variant.glb'),
			await new NodeIO().writeBinary(model(square(32, 32))),
		);
		error.mockClear();
		expect(await main(['assets', 'optimize', input, output, '--jobs', '1'])).toBe(0);
		const printed = error.mock.calls.flat().join('\n');
		expect(printed).toContain('variant.glb');
		expect(printed).toContain('assets pad');
		expect(printed).toContain('a.glb');
	});

	it('names a model it cannot read, and fails', async () => {
		const input = join(scratch, 'broken.glb');
		writeFileSync(input, 'not a model');
		expect(await main(['assets', 'optimize', input, join(scratch, 'broken-out')])).toBe(1);
		expect(error.mock.calls.flat().join('\n')).toContain(
			'broken.glb is not a glTF file the tool can read',
		);
	});
});

describe('the level scenes that the pictures draw', () => {
	it('writes the card tree and the bent grid with their levels, and the bytes the repository holds', async () => {
		const card = await cardTreeLod;
		const grid = await bentGridLod;
		if (WRITE) {
			rmSync(at(LEVEL_SCENES.textures), { recursive: true, force: true });
			mkdirSync(at(LEVEL_SCENES.textures), { recursive: true });
			writeFileSync(at(LEVEL_SCENES.cardTreeLod), card.glb);
			writeFileSync(at(LEVEL_SCENES.bentGridLod), grid.glb);
			for (const [name, bytes] of [...card.files, ...grid.files])
				writeFileSync(join(at(LEVEL_SCENES.textures), name), bytes);
		}
		const heldCard = readFileSync(at(LEVEL_SCENES.cardTreeLod));
		if (!sameModel(card.glb, heldCard))
			console.log(`card tree:\n${bytesReport(card.glb, heldCard)}`);
		expect(sameModel(card.glb, heldCard)).toBe(true);
		const heldGrid = readFileSync(at(LEVEL_SCENES.bentGridLod));
		if (!sameModel(grid.glb, heldGrid))
			console.log(`bent grid:\n${bytesReport(grid.glb, heldGrid)}`);
		expect(sameModel(grid.glb, heldGrid)).toBe(true);
		expect([...card.files.keys()]).toEqual([]);
		expect([...grid.files.keys()]).toHaveLength(1);
		expect(readdirSync(at(LEVEL_SCENES.textures)).sort()).toEqual([...grid.files.keys()].sort());
		// The tree's crown thins its cards: its node names their size in the mesh's integer steps,
		// and each level keeps a share of them on the base mesh's vertices. Its first level's error
		// is the card size at which that level switches in, over that size's pixels.
		const tree = glbJson(readFileSync(at(LEVEL_SCENES.cardTreeLod)));
		const crownNode = tree.nodes.find((n: GLTF.INode) => n.extras?.[NULL3D_CARDS] !== undefined);
		const cards = crownNode?.extras?.[NULL3D_CARDS] as { size: number; shares: number[] };
		expect(cards.shares.length).toBeGreaterThanOrEqual(1);
		const errors = crownNode.extras.NULL3D_lod_error as number[];
		expect(errors[0]).toBeCloseTo(
			cardLevelValue(cards.size, cards.shares[0] as number) / CARD_PIXELS,
			6,
		);
		const base = tree.meshes.find((m: { name: string }) => m.name === 'crown');
		const level = tree.meshes.find((m: { name: string }) => m.name === 'crown_lod1');
		expect(level.primitives[0].attributes).toEqual(base.primitives[0].attributes);
		expect(base.primitives[0].attributes[CARD_ATTRIBUTE]).toBeDefined();
		const trunk = tree.meshes.find((m: { name: string }) => m.name === 'trunk');
		const trunkLevel = tree.meshes.find((m: { name: string }) => m.name === 'trunk_lod1');
		expect(trunk.primitives[0].attributes.POSITION).toBe(
			trunkLevel.primitives[0].attributes.POSITION,
		);
		// The grid's coarsest level reports the slide of its texture coordinates, which the weight
		// makes a distance: about 5 cm for the one-meter grid. Without the weight the same level
		// reports under a millimeter, so the picture draws it against the camera.
		const bent = glbJson(readFileSync(at(LEVEL_SCENES.bentGridLod)));
		const gridLevels = lodLevels(bent);
		expect(gridLevels.errors.length).toBeGreaterThanOrEqual(2);
		expect(Math.max(...gridLevels.errors) * gridLevels.scale).toBeGreaterThan(0.02);
	});
});

/** A crown of cut-out leaf cards on a trunk, and a floor of separate tiles, as input files. */
const crownInput = join(scratch, 'crown.glb');
const floorInput = join(scratch, 'floor.glb');
writeFileSync(crownInput, await new NodeIO().writeBinary(crownDocument().doc));
writeFileSync(floorInput, await new NodeIO().writeBinary(crownDocument({ floor: true }).doc));

describe('the leaf card step', () => {
	const input = crownInput;
	const meters = planCardMeshes(crownDocument().doc).meshes.values().next().value?.meters ?? 0;
	const options = { ...DEFAULT_OPTIONS, lod: true };
	const thinned = optimizeModel(input, options, encode);

	it('writes card records, levels of shares and the node extras, the same bytes each run', async () => {
		const model = await thinned;
		expect(Buffer.from((await optimizeModel(input, options, encode)).glb)).toEqual(
			Buffer.from(model.glb),
		);
		const json = glbJson(model.glb) as GLTF.IGLTF & { nodes: GLTF.INode[] };
		const node = json.nodes.find((n) => n.name === 'tree') as GLTF.INode;
		const tree = json.meshes?.[node.mesh as number] as GLTF.IMesh;
		const [leaves, trunk] = tree.primitives as [GLTF.IMeshPrimitive, GLTF.IMeshPrimitive];
		// The cards' record quantizes with the positions: plain 16-bit integers.
		const record = json.accessors?.[leaves.attributes[CARD_ATTRIBUTE] as number];
		expect(record).toMatchObject({ type: 'VEC4', componentType: 5123 });
		expect(record?.normalized ?? false).toBe(false);
		expect(trunk.attributes[CARD_ATTRIBUTE]).toBeUndefined();
		// The node gives the card size in the steps of the stored positions, which the node's scale
		// turns back into metres.
		const cards = node.extras?.[NULL3D_CARDS] as {
			size: number;
			floor: number;
			shares: number[];
		};
		const scale = node.scale?.[0] ?? 1;
		expect(cards.size * scale).toBeCloseTo(meters, 4);
		expect(cards.shares.length).toBeGreaterThan(0);
		expect(cards.floor).toBeLessThanOrEqual(cards.shares.at(-1) as number);
		// Each level is a share of the cards, on the base mesh's vertices, with the trunk whole.
		const lod = node.extensions?.MSFT_lod as { ids: number[] };
		expect(lod.ids).toHaveLength(cards.shares.length);
		const errors = node.extras?.NULL3D_lod_error as number[];
		lod.ids.forEach((id, k) => {
			const level = json.meshes?.[json.nodes[id]?.mesh as number] as GLTF.IMesh;
			const [levelLeaves, levelTrunk] = level.primitives as [
				GLTF.IMeshPrimitive,
				GLTF.IMeshPrimitive,
			];
			expect(levelLeaves.attributes).toEqual(leaves.attributes);
			expect(levelLeaves.indices).not.toBe(leaves.indices);
			expect(levelTrunk.indices).toBe(trunk.indices as number);
			expect(errors[k]).toBeCloseTo(
				cardLevelValue(cards.size, cards.shares[k] as number) / CARD_PIXELS,
				6,
			);
		});
		const shaders = (json.asset.extras as { NULL3D_shaders: { permutations: string[] } })
			.NULL3D_shaders;
		expect(shaders.permutations).toContain('CARDS');
		const lines = reportLines(model.report).join('\n');
		expect(lines).toContain(
			`  leaf cards of tree: ${CROWN_CARDS} cards of ${Number(meters.toPrecision(3))} across, thinned with distance down to`,
		);
	});

	it('keeps the cards and their levels in the file when the levels stream', async () => {
		const model = await optimizeModel(input, { ...options, stages: true }, encode);
		expect(model.stages.size).toBe(0);
		const json = glbJson(model.glb) as GLTF.IGLTF & { nodes: GLTF.INode[] };
		const node = json.nodes.find((n) => n.name === 'tree') as GLTF.INode;
		const lod = node.extensions?.MSFT_lod as { ids: number[] } | undefined;
		expect(lod?.ids.length).toBeGreaterThan(0);
		expect(node.extras?.[NULL3D_CARDS]).toBeDefined();
	});

	it('simplifies the crown as any mesh without the card step, and reports a floor of cards', async () => {
		const plain = await optimizeModel(input, { ...options, cards: false }, encode);
		const json = glbJson(plain.glb) as GLTF.IGLTF & { nodes: GLTF.INode[] };
		for (const mesh of json.meshes ?? [])
			for (const prim of mesh.primitives) expect(prim.attributes[CARD_ATTRIBUTE]).toBeUndefined();
		for (const node of json.nodes) expect(node.extras?.[NULL3D_CARDS]).toBeUndefined();
		expect(reportLines(plain.report).join('\n')).not.toContain('leaf cards');
		const floor = await optimizeModel(floorInput, options, encode);
		expect(reportLines(floor.report).join('\n')).toContain(
			`  leaf cards of tree drawn whole: its cards cover the largest face of their box`,
		);
	});
});

describe('the shared levels that the engine loads together', () => {
	it('writes one texture set for the three levels, and the bytes the repository holds', async () => {
		const input = join(scratch, 'shared-levels');
		const output = join(scratch, 'shared-levels-out');
		mkdirSync(input, { recursive: true });
		for (const [k, glb] of sharedLevelGlbs().entries())
			writeFileSync(join(input, SHARED_LEVELS.levels[k] as string), glb);
		const log = spyOn(console, 'log').mockImplementation(() => {});
		let lines: string[];
		try {
			expect(await main(['assets', 'optimize', input, output])).toBe(0);
		} finally {
			lines = log.mock.calls.flat().map(String);
			log.mockRestore();
		}
		const textures = readdirSync(join(output, 'textures')).sort();
		// The base color, the normal map and the baked metal-rough map, once for all three levels.
		expect(textures).toHaveLength(3);
		for (const name of textures)
			expect(lines).toContain(
				`texture textures/${name} shared by 3 models: ${SHARED_LEVELS.levels.join(', ')}`,
			);
		if (WRITE) {
			rmSync(at(SHARED_LEVELS.folder), { recursive: true, force: true });
			mkdirSync(at(SHARED_LEVELS.textures), { recursive: true });
			for (const level of SHARED_LEVELS.levels)
				writeFileSync(join(at(SHARED_LEVELS.folder), level), readFileSync(join(output, level)));
			for (const name of textures)
				writeFileSync(
					join(at(SHARED_LEVELS.textures), name),
					readFileSync(join(output, 'textures', name)),
				);
		}
		for (const level of SHARED_LEVELS.levels)
			expect(
				sameModel(
					readFileSync(join(output, level)),
					readFileSync(join(at(SHARED_LEVELS.folder), level)),
				),
			).toBe(true);
		expect(readdirSync(at(SHARED_LEVELS.textures)).sort()).toEqual(textures);
		for (const name of textures)
			expect(
				Buffer.from(readFileSync(join(output, 'textures', name))).equals(
					readFileSync(join(at(SHARED_LEVELS.textures), name)),
				),
			).toBe(true);
	});
});

/**
 * The levels that a level file's node carries, from the finest down, and the node's scale: the
 * quantized file stores errors in its mesh's integer steps, so an error times the scale is metres.
 */
function lodLevels(json: { nodes?: { scale?: number[]; extras?: Record<string, unknown> }[] }): {
	errors: number[];
	scale: number;
} {
	for (const node of json.nodes ?? []) {
		const errors = node.extras?.NULL3D_lod_error;
		if (Array.isArray(errors)) return { errors: errors.map(Number), scale: node.scale?.[0] ?? 1 };
	}
	return { errors: [], scale: 1 };
}
