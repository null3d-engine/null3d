// Compares the native meshopt decoder, meshopt level planner calls and Basis Universal transcoder
// with the WebAssembly modules that the web build ships. Every decoded buffer, simplified mesh,
// meshlet group, and transcoded mip level of every KTX2 test file must equal the WebAssembly output
// byte for byte. Run by tools/native/build-decoders.ts after it builds the native command-line
// driver, or on its own after that build:
//   bun tests/native/decoders.ts [path to the decoders driver]

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	ENGINE_HDR_TARGETS,
	ENGINE_TARGETS,
	KTX2_TEST_FILES,
	transcodeTestFiles,
} from '../../tools/lib/basis-transcoder.ts';
import { MESHOPT_VENDOR, MESHOPT_WASM, meshoptPackage } from '../../tools/lib/meshopt-wasm.ts';

const ROOT = join(import.meta.dirname, '../..');

/** One compressed buffer view and the parameters that decode it. */
interface MeshoptCase {
	readonly label: string;
	readonly source: Uint8Array;
	readonly count: number;
	readonly stride: number;
	readonly mode: string;
	readonly filter: string;
}

/** The native driver that the parity script runs. */
interface Driver {
	readonly cli: string;
	readonly temp: string;
}

/** The exported functions of the shipped meshopt WebAssembly decoder. */
interface MeshoptWasm {
	memory: WebAssembly.Memory;
	__wasm_call_ctors(): void;
	sbrk(bytes: number): number;
	[method: string]: unknown;
}

type DecodeFunction = (
	target: number,
	count: number,
	size: number,
	source: number,
	length: number,
) => number;
type FilterFunction = (target: number, count: number, size: number) => void;

const DECODERS: Readonly<Record<string, string>> = {
	ATTRIBUTES: 'meshopt_decodeVertexBuffer',
	TRIANGLES: 'meshopt_decodeIndexBuffer',
	INDICES: 'meshopt_decodeIndexSequence',
};
const FILTERS: Readonly<Record<string, string>> = {
	NONE: '',
	OCTAHEDRAL: 'meshopt_decodeFilterOct',
	QUATERNION: 'meshopt_decodeFilterQuat',
	EXPONENTIAL: 'meshopt_decodeFilterExp',
	COLOR: 'meshopt_decodeFilterColor',
};

/** The engine's meshopt WebAssembly decoder, decoding as gltf-meshopt.ts does. */
async function wasmMeshoptDecoder(): Promise<
	(
		target: Uint8Array,
		count: number,
		stride: number,
		source: Uint8Array,
		mode: string,
		filter: string,
	) => void
> {
	const bytes = readFileSync(join(MESHOPT_VENDOR, MESHOPT_WASM));
	const { instance } = await WebAssembly.instantiate(bytes);
	const exports = instance.exports as unknown as MeshoptWasm;
	exports.__wasm_call_ctors();
	return (target, count, stride, source, mode, filter) => {
		const decode = exports[DECODERS[mode] ?? ''] as DecodeFunction | undefined;
		if (!decode) throw new Error(`Unknown meshopt mode ${mode}`);
		const filterOf = exports[FILTERS[filter] ?? ''] as FilterFunction | undefined;
		const count4 = (count + 3) & ~3;
		const { sbrk } = exports;
		const out = sbrk(count4 * stride);
		const at = sbrk(source.length);
		new Uint8Array(exports.memory.buffer, at, source.length).set(source);
		const result = decode(out, count, stride, at, source.length);
		if (result === 0 && filterOf) filterOf(out, count4, stride);
		target.set(new Uint8Array(exports.memory.buffer, out, count * stride));
		sbrk(out - sbrk(0));
		if (result !== 0) throw new Error(`Malformed buffer data: ${result}`);
	};
}

/** Runs the native decoder driver and returns its output bytes, or its error. */
function runDriver(
	driver: Driver,
	args: readonly string[],
	output: string,
): { ok: true; bytes: Buffer } | { ok: false; error: string } {
	const result = spawnSync(driver.cli, [...args, output], { encoding: 'utf8' });
	if (result.status !== 0)
		return { ok: false, error: (result.stderr || result.stdout || `exit ${result.status}`).trim() };
	return { ok: true, bytes: readFileSync(output) };
}

/** Writes bytes into the driver's temporary folder and returns the path. */
function tempFile(driver: Driver, name: string, data: Uint8Array): string {
	const path = join(driver.temp, name);
	writeFileSync(path, data);
	return path;
}

/** Requires the native driver to refuse an input with a clear error. */
function refuseInput(
	driver: Driver,
	args: readonly string[],
	output: string,
	label: string,
	pattern: RegExp,
): void {
	const result = runDriver(driver, args, output);
	if (result.ok) throw new Error(`${label}: the native driver accepted the malformed input`);
	if (!pattern.test(result.error))
		throw new Error(`${label}: the native error "${result.error}" lacks ${pattern}`);
}

/** The meshopt buffer views of a binary glTF test file. */
function meshoptGlbCases(path: string): MeshoptCase[] {
	const bytes = readFileSync(path);
	if (bytes.subarray(0, 4).toString('ascii') !== 'glTF')
		throw new Error(`${path} is not a binary glTF file`);
	const jsonLength = bytes.readUInt32LE(12);
	const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8')) as {
		buffers?: { uri?: string }[];
		bufferViews?: {
			extensions?: Record<string, Record<string, unknown>>;
		}[];
	};
	const binStart = 20 + jsonLength;
	const binLength = bytes.readUInt32LE(binStart);
	const bin = bytes.subarray(binStart + 8, binStart + 8 + binLength);
	const cases: MeshoptCase[] = [];
	for (const [index, view] of (json.bufferViews ?? []).entries()) {
		const extension =
			view.extensions?.EXT_meshopt_compression ?? view.extensions?.KHR_meshopt_compression;
		if (!extension) continue;
		const buffer = Number(extension.buffer ?? 0);
		if (json.buffers?.[buffer]?.uri !== undefined)
			throw new Error(`${path} reads an external buffer`);
		const offset = Number(extension.byteOffset ?? 0);
		const length = Number(extension.byteLength ?? 0);
		cases.push({
			label: `${path}#bufferView ${index}`,
			source: bin.subarray(offset, offset + length),
			count: Number(extension.count),
			stride: Number(extension.byteStride),
			mode: String(extension.mode),
			filter: String(extension.filter ?? 'NONE'),
		});
	}
	return cases;
}

/** Cases made with meshoptimizer's encoder for modes and filters the committed files lack. */
async function encodedMeshoptCases(): Promise<MeshoptCase[]> {
	const packageDir = meshoptPackage();
	const encoderModule = await import(pathToFileURL(join(packageDir, 'meshopt_encoder.js')).href);
	const encoder = encoderModule.MeshoptEncoder as {
		ready: Promise<void>;
		encodeGltfBuffer(source: Uint8Array, count: number, size: number, mode: string): Uint8Array;
		encodeIndexSequence(source: Uint8Array, count: number, size: number): Uint8Array;
		encodeFilterColor(
			source: Float32Array,
			count: number,
			stride: number,
			bits: number,
		): Uint8Array;
	};
	await encoder.ready;
	const indices = new Uint16Array([
		0, 2, 1, 3, 1, 2, 4, 5, 3, 0, 2, 4, 6, 7, 5, 6, 4, 7, 1, 3, 5, 2, 4, 6,
	]);
	const sequence = encoder.encodeIndexSequence(
		new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength),
		indices.length,
		2,
	);
	const wider = new Uint32Array([0, 2, 1, 3, 1, 2, 4, 5, 3, 0, 2, 4, 6, 7, 5, 6, 4, 7]);
	const sequence4 = encoder.encodeIndexSequence(
		new Uint8Array(wider.buffer, wider.byteOffset, wider.byteLength),
		wider.length,
		4,
	);
	const colors = new Float32Array([1, 0, 0, 1, 0, 1, 0, 0.5, 0, 0, 1, 0.25, 0.4, 0.4, 0.4, 0.75]);
	const filtered8 = encoder.encodeFilterColor(colors, 4, 4, 8);
	const color8 = encoder.encodeGltfBuffer(filtered8, 4, 4, 'ATTRIBUTES');
	const filtered16 = encoder.encodeFilterColor(colors, 4, 8, 12);
	const color16 = encoder.encodeGltfBuffer(
		new Uint8Array(filtered16.buffer, filtered16.byteOffset, filtered16.byteLength),
		4,
		8,
		'ATTRIBUTES',
	);
	return [
		{
			label: 'encoded index sequence (16-bit)',
			source: sequence,
			count: indices.length,
			stride: 2,
			mode: 'INDICES',
			filter: 'NONE',
		},
		{
			label: 'encoded index sequence (32-bit)',
			source: sequence4,
			count: wider.length,
			stride: 4,
			mode: 'INDICES',
			filter: 'NONE',
		},
		{
			label: 'encoded color filter (8-bit)',
			source: color8,
			count: 4,
			stride: 4,
			mode: 'ATTRIBUTES',
			filter: 'COLOR',
		},
		{
			label: 'encoded color filter (12-bit)',
			source: color16,
			count: 4,
			stride: 8,
			mode: 'ATTRIBUTES',
			filter: 'COLOR',
		},
	];
}

/** Compares every meshopt case through the WebAssembly decoder and the native one. */
async function checkMeshopt(driver: Driver): Promise<number> {
	const wasm = await wasmMeshoptDecoder();
	const files = [
		'tests/pages/assets/models/simple-instancing-meshopt.glb',
		'tests/pages/assets/models/staged-terrain.glb',
		'tests/pages/assets/models/cluster-terrain.glb',
		'tests/fixtures/fuzz/gltf/optimized-scene.glb',
	];
	const cases: MeshoptCase[] = [
		...files.flatMap((relative) => meshoptGlbCases(join(ROOT, relative))),
		...(await encodedMeshoptCases()),
	];
	const sourceFile = join(driver.temp, 'meshopt-source.bin');
	const outputFile = join(driver.temp, 'meshopt-output.bin');
	let checks = 0;
	for (const item of cases) {
		const expected = new Uint8Array(item.count * item.stride);
		wasm(expected, item.count, item.stride, item.source, item.mode, item.filter);
		writeFileSync(sourceFile, item.source);
		const native = runDriver(
			driver,
			['meshopt', item.mode, item.filter, `${item.count}`, `${item.stride}`, sourceFile],
			outputFile,
		);
		if (!native.ok) throw new Error(`${item.label}: the native decoder failed: ${native.error}`);
		if (!native.bytes.equals(Buffer.from(expected)))
			throw new Error(`${item.label}: the native output differs from the WebAssembly decoder`);
		checks++;
	}
	// A malformed buffer fails in both decoders with the same reason.
	// Four bytes are too short for any encoded meshopt buffer.
	const bad = new Uint8Array([0, 1, 2, 3]);
	const wasmFailed = (() => {
		try {
			wasm(new Uint8Array(16), 4, 4, bad, 'ATTRIBUTES', 'NONE');
			return undefined;
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	})();
	if (wasmFailed === undefined)
		throw new Error('the WebAssembly meshopt decoder accepted bad data');
	writeFileSync(sourceFile, bad);
	const nativeBad = runDriver(
		driver,
		['meshopt', 'ATTRIBUTES', 'NONE', '4', '4', sourceFile],
		outputFile,
	);
	if (nativeBad.ok) throw new Error('the native meshopt decoder accepted bad data');
	if (!nativeBad.error.includes(wasmFailed))
		throw new Error(`the native meshopt error "${nativeBad.error}" lacks "${wasmFailed}"`);
	checks++;
	console.log(`meshopt: ${checks} cases match the WebAssembly decoder`);
	return checks;
}

/** The grid mesh used to compare the native level planner calls with meshoptimizer's modules. */
function levelMesh(n = 24): {
	positions: Float32Array;
	normals: Float32Array;
	uvs: Float32Array;
	attributes: Float32Array;
	indices: Uint32Array;
	weights: Float32Array;
	lock: Uint8Array;
} {
	const row = n + 1;
	const vertices = row * row;
	const positions = new Float32Array(vertices * 3);
	const normals = new Float32Array(vertices * 3);
	const uvs = new Float32Array(vertices * 2);
	for (let y = 0; y <= n; y++)
		for (let x = 0; x <= n; x++) {
			const v = y * row + x;
			const u = x / n;
			const w = y / n;
			const h = 0.08 * Math.sin(u * 9) * Math.cos(w * 7) + 0.03 * Math.sin(u * 31 + w * 23);
			positions.set([u, h, w], v * 3);
			const dx =
				0.08 * 9 * Math.cos(u * 9) * Math.cos(w * 7) + 0.03 * 31 * Math.cos(u * 31 + w * 23);
			const dz =
				-0.08 * 7 * Math.sin(u * 9) * Math.sin(w * 7) + 0.03 * 23 * Math.cos(u * 31 + w * 23);
			const length = Math.hypot(dx, 1, dz);
			normals.set([-dx / length, 1 / length, -dz / length], v * 3);
			uvs.set([u * 2, w * 2], v * 2);
		}
	const indices = new Uint32Array(n * n * 6);
	for (let y = 0; y < n; y++)
		for (let x = 0; x < n; x++) {
			const [a, b] = [y * row + x, (y + 1) * row + x];
			indices.set([a, b, a + 1, a + 1, b, b + 1], (y * n + x) * 6);
		}
	const attributes = new Float32Array(vertices * 5);
	for (let v = 0; v < vertices; v++) {
		attributes.set(
			[
				normals[v * 3] as number,
				normals[v * 3 + 1] as number,
				normals[v * 3 + 2] as number,
				uvs[v * 2] as number,
				uvs[v * 2 + 1] as number,
			],
			v * 5,
		);
	}
	const weights = new Float32Array([1, 0.5]);
	const lock = new Uint8Array(vertices);
	for (let v = 0; v < vertices; v += 13) lock[v] = 1;
	return { positions, normals, uvs, attributes, indices, weights, lock };
}

interface MeshoptModule extends MeshoptWasm {
	meshopt_simplifyWithAttributes(
		destination: number,
		indices: number,
		indexCount: number,
		positions: number,
		vertexCount: number,
		positionsStride: number,
		attributes: number,
		attributesStride: number,
		weights: number,
		weightCount: number,
		lock: number,
		target: number,
		error: number,
		options: number,
		resultError: number,
	): number;
	meshopt_optimizeVertexCache(
		destination: number,
		indices: number,
		indexCount: number,
		vertexCount: number,
	): void;
	meshopt_buildMeshletsBound(indexCount: number, maxVertices: number, maxTriangles: number): number;
	meshopt_buildMeshletsFlex(
		meshlets: number,
		meshletVertices: number,
		meshletTriangles: number,
		indices: number,
		indexCount: number,
		positions: number,
		vertexCount: number,
		positionsStride: number,
		maxVertices: number,
		minTriangles: number,
		maxTriangles: number,
		coneWeight: number,
		splitFactor: number,
	): number;
	meshopt_optimizeMeshlet(
		vertexOffset: number,
		triangleOffset: number,
		triangleCount: number,
		vertexCount: number,
	): void;
}

/** Loads a meshoptimizer WebAssembly module with the functions that the level planner calls. */
async function levelModule(file: string): Promise<MeshoptModule> {
	const bytes = readFileSync(join(MESHOPT_VENDOR, file));
	const { instance } = await WebAssembly.instantiate(bytes);
	const exports = instance.exports as unknown as MeshoptModule;
	exports.__wasm_call_ctors();
	return exports;
}

function bytesOf(view: ArrayBufferView): Uint8Array {
	return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

/** Compares the native simplifier, cache order and meshlet builder with the WebAssembly modules. */
async function checkMeshoptLevels(driver: Driver): Promise<number> {
	const mesh = levelMesh();
	const vertices = mesh.positions.length / 3;
	const write = (name: string, data: Uint8Array) => {
		const path = join(driver.temp, name);
		writeFileSync(path, data);
		return path;
	};
	const indicesFile = write('indices.bin', bytesOf(mesh.indices));
	const positionsFile = write('positions.bin', bytesOf(mesh.positions));
	const attributesFile = write('attributes.bin', bytesOf(mesh.attributes));
	const weightsFile = write('weights.bin', bytesOf(mesh.weights));
	const lockFile = write('lock.bin', mesh.lock);
	let checks = 0;

	const simplifier = await levelModule('meshopt_simplifier.wasm');
	for (const [lock, options, target, error] of [
		[mesh.lock, 1, 1000, 0.02],
		[undefined, 0, 1000, 0.02],
		[undefined, 8, 600, 0.05],
	] as const) {
		const te = simplifier.sbrk(4);
		const ti = simplifier.sbrk(mesh.indices.length * 4);
		const sp = simplifier.sbrk(mesh.positions.byteLength);
		const sa = simplifier.sbrk(mesh.attributes.byteLength);
		const sw = simplifier.sbrk(mesh.weights.byteLength);
		const si = simplifier.sbrk(mesh.indices.byteLength);
		const vl = lock ? simplifier.sbrk(lock.length) : 0;
		let heap = new Uint8Array(simplifier.memory.buffer);
		heap.set(bytesOf(mesh.positions), sp);
		heap.set(bytesOf(mesh.attributes), sa);
		heap.set(bytesOf(mesh.weights), sw);
		heap.set(bytesOf(mesh.indices), si);
		if (lock) heap.set(lock, vl);
		const count = simplifier.meshopt_simplifyWithAttributes(
			ti,
			si,
			mesh.indices.length,
			sp,
			vertices,
			12,
			sa,
			20,
			sw,
			mesh.weights.length,
			vl,
			target,
			error,
			options,
			te,
		);
		heap = new Uint8Array(simplifier.memory.buffer);
		const expected = Buffer.concat([
			Buffer.from(heap.subarray(te, te + 4)),
			Buffer.from(heap.subarray(ti, ti + count * 4)),
		]);
		simplifier.sbrk(te - simplifier.sbrk(0));
		const outputFile = join(driver.temp, 'simplified.bin');
		const native = runDriver(
			driver,
			[
				'simplify',
				indicesFile,
				positionsFile,
				'3',
				attributesFile,
				'5',
				weightsFile,
				lock ? lockFile : '-',
				`${target}`,
				`${error}`,
				`${options}`,
			],
			outputFile,
		);
		if (!native.ok) throw new Error(`simplify: the native call failed: ${native.error}`);
		if (!native.bytes.equals(expected))
			throw new Error(
				`simplify (options ${options}, target ${target}): the native output differs from WebAssembly`,
			);
		checks++;
	}
	console.log(`meshopt levels: simplify matched WebAssembly`);

	const encoder = await levelModule('meshopt_encoder.wasm');
	{
		const at = encoder.sbrk(mesh.indices.byteLength);
		let heap = new Uint8Array(encoder.memory.buffer);
		heap.set(bytesOf(mesh.indices), at);
		encoder.meshopt_optimizeVertexCache(at, at, mesh.indices.length, vertices);
		heap = new Uint8Array(encoder.memory.buffer);
		const expected = Buffer.from(heap.subarray(at, at + mesh.indices.byteLength));
		encoder.sbrk(at - encoder.sbrk(0));
		const outputFile = join(driver.temp, 'cache-order.bin');
		const native = runDriver(driver, ['cache-order', indicesFile, `${vertices}`], outputFile);
		if (!native.ok) throw new Error(`cache-order: the native call failed: ${native.error}`);
		if (!native.bytes.equals(expected))
			throw new Error('cache-order: the native output differs from WebAssembly');
		checks++;
		console.log(`meshopt levels: vertex cache order matched WebAssembly`);
	}

	const clusterizer = await levelModule('meshopt_clusterizer.wasm');
	const compareMeshlets = (
		label: string,
		data: {
			positions: Float32Array;
			indices: Uint32Array;
		},
		files: { indices: string; positions: string },
		config: readonly [number, number, number, number, number],
	) => {
		const [maxVertices, minTriangles, maxTriangles, coneWeight, splitFactor] = config;
		const vertexCount = data.positions.length / 3;
		const bound = clusterizer.meshopt_buildMeshletsBound(
			data.indices.length,
			maxVertices,
			minTriangles,
		);
		const meshletsAt = clusterizer.sbrk(bound * 16);
		const verticesAt = clusterizer.sbrk(data.indices.length * 4);
		const trianglesAt = clusterizer.sbrk(data.indices.length);
		const indicesAt = clusterizer.sbrk(data.indices.byteLength);
		const positionsAt = clusterizer.sbrk(data.positions.byteLength);
		let heap = new Uint8Array(clusterizer.memory.buffer);
		heap.set(bytesOf(data.indices), indicesAt);
		heap.set(bytesOf(data.positions), positionsAt);
		const count = clusterizer.meshopt_buildMeshletsFlex(
			meshletsAt,
			verticesAt,
			trianglesAt,
			indicesAt,
			data.indices.length,
			positionsAt,
			vertexCount,
			12,
			maxVertices,
			minTriangles,
			maxTriangles,
			coneWeight,
			splitFactor,
		);
		heap = new Uint8Array(clusterizer.memory.buffer);
		const meshlets = new Uint32Array(count * 4);
		new Uint8Array(meshlets.buffer).set(heap.subarray(meshletsAt, meshletsAt + count * 16));
		for (let k = 0; k < count; k++)
			clusterizer.meshopt_optimizeMeshlet(
				verticesAt + (meshlets[k * 4] as number) * 4,
				trianglesAt + (meshlets[k * 4 + 1] as number),
				meshlets[k * 4 + 3] as number,
				meshlets[k * 4 + 2] as number,
			);
		const last = (count - 1) * 4;
		const used = count > 0 ? (meshlets[last] as number) + (meshlets[last + 2] as number) : 0;
		const corners =
			count > 0 ? (meshlets[last + 1] as number) + (meshlets[last + 3] as number) * 3 : 0;
		heap = new Uint8Array(clusterizer.memory.buffer);
		const expectedMeshlets = Buffer.concat([
			Buffer.from(new Uint32Array([count, count * 4, used, corners]).buffer),
			Buffer.from(heap.subarray(meshletsAt, meshletsAt + count * 16)),
			Buffer.from(heap.subarray(verticesAt, verticesAt + used * 4)),
			Buffer.from(heap.subarray(trianglesAt, trianglesAt + corners)),
		]);
		const outputFile = join(driver.temp, 'meshlets.bin');
		const native = runDriver(
			driver,
			[
				'meshlets',
				files.indices,
				files.positions,
				'3',
				`${maxVertices}`,
				`${minTriangles}`,
				`${maxTriangles}`,
				`${coneWeight}`,
				`${splitFactor}`,
			],
			outputFile,
		);
		if (!native.ok) throw new Error(`${label}: the native call failed: ${native.error}`);
		if (!native.bytes.equals(expectedMeshlets))
			throw new Error(`${label}: the native output differs from WebAssembly`);
		checks++;
	};
	const gridFiles = { indices: indicesFile, positions: positionsFile };
	for (const config of [
		[256, 128, 128, 0.25, 0],
		[64, 16, 64, 0, 0],
		[128, 32, 128, 0.6, 1.5],
		[3, 1, 1, 0.5, 0.5],
	] as const) {
		compareMeshlets(
			`meshlets (max vertices ${config[0]}, split ${config[4]}, cone ${config[3]})`,
			mesh,
			gridFiles,
			config,
		);
	}
	const degenerate = {
		positions: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
		indices: new Uint32Array([0, 1, 2]),
	};
	compareMeshlets(
		'meshlets (degenerate triangle)',
		degenerate,
		{
			indices: write('degenerate-indices.bin', bytesOf(degenerate.indices)),
			positions: write('degenerate-positions.bin', bytesOf(degenerate.positions)),
		},
		[3, 1, 1, 0, 0],
	);
	const emptyIndices = write('empty-indices.bin', new Uint8Array());
	const emptyPositions = write('empty-positions.bin', new Uint8Array());
	const emptyOutput = join(driver.temp, 'empty-meshlets.bin');
	const emptyNative = runDriver(
		driver,
		['meshlets', emptyIndices, emptyPositions, '3', '16', '4', '8', '0.25', '0'],
		emptyOutput,
	);
	if (!emptyNative.ok)
		throw new Error(`meshlets (empty): the native call failed: ${emptyNative.error}`);
	if (!emptyNative.bytes.equals(Buffer.alloc(16)))
		throw new Error('meshlets (empty): the native output is not an empty meshlet list');
	console.log(`meshopt levels: meshlet builder matched WebAssembly`);

	return checks;
}

/** True for a KTX2 file that holds UASTC HDR data, which has its own target formats. */
function isHdrKtx2(bytes: Uint8Array): boolean {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const dfd = view.getUint32(48, true);
	return bytes[dfd + 12] === 167;
}

/** Compares every KTX2 test file and engine target through WebAssembly and the native transcoder. */
async function checkKtx2(driver: Driver): Promise<number> {
	const vendor = join(ROOT, 'packages/engine/vendor/basis');
	const wasm = await transcodeTestFiles(
		join(vendor, 'basis_transcoder.mjs'),
		join(vendor, 'basis_transcoder.wasm'),
	);
	const outputFile = join(driver.temp, 'ktx2-output.bin');
	let checks = 0;
	for (const name of readdirSync(KTX2_TEST_FILES)
		.filter((file) => file.endsWith('.ktx2'))
		.sort()) {
		const file = join(KTX2_TEST_FILES, name);
		const bytes = new Uint8Array(readFileSync(file));
		const targets = isHdrKtx2(bytes) ? ENGINE_HDR_TARGETS : ENGINE_TARGETS;
		for (const target of targets) {
			const native = runDriver(driver, ['ktx2', target, '0', '0', file], outputFile);
			if (!native.ok)
				throw new Error(`${name}/${target}: the native transcoder failed: ${native.error}`);
			const hash = createHash('sha256').update(native.bytes).digest('hex');
			const expected = wasm.get(`${name}/${target}`);
			if (expected === undefined)
				throw new Error(`${name}/${target}: the WebAssembly transcoder has no output`);
			if (hash !== expected)
				throw new Error(`${name}/${target}: the native output differs from WebAssembly`);
			checks++;
		}
		console.log(`ktx2 ${name}: ${targets.length} formats match the WebAssembly transcoder`);
	}
	return checks;
}

/** Sends malformed and oversized inputs to the native wrappers and requires clean refusals. */
async function checkMalformedInputs(driver: Driver): Promise<number> {
	const output = join(driver.temp, 'malformed-output.bin');
	let checks = 0;
	const expectRefused = (args: readonly string[], label: string, pattern: RegExp) => {
		refuseInput(driver, args, output, label, pattern);
		checks++;
	};
	const write = (name: string, data: Uint8Array) => tempFile(driver, name, data);

	const indices3 = write('mal-idx3.bin', bytesOf(new Uint32Array([0, 1, 2])));
	const indices4 = write('mal-idx4.bin', bytesOf(new Uint32Array([0, 1, 2, 0])));
	const indicesOut = write('mal-idxout.bin', bytesOf(new Uint32Array([0, 1, 99])));
	const positions3 = write('mal-pos3.bin', bytesOf(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])));
	const positions2 = write('mal-pos2.bin', bytesOf(new Float32Array([0, 0, 1, 0, 0, 1])));
	const positions65 = write('mal-pos65.bin', bytesOf(new Float32Array(195)));
	const attributes2 = write('mal-attr2.bin', bytesOf(new Float32Array([0, 0, 1, 0, 0, 1])));
	const attributesEmpty = write('mal-attr-empty.bin', new Uint8Array());
	const weights1 = write('mal-w1.bin', bytesOf(new Float32Array([1])));
	const weights2 = write('mal-w2.bin', bytesOf(new Float32Array([1, 1])));
	const weights33 = write('mal-w33.bin', bytesOf(new Float32Array(33).fill(1)));
	const weightsNeg = write('mal-wneg.bin', bytesOf(new Float32Array([-1])));
	const weightsNan = write('mal-wnan.bin', bytesOf(new Float32Array([Number.NaN])));

	const simplify = (
		label: string,
		pattern: RegExp,
		overrides: {
			indices?: string;
			positions?: string;
			posStride?: string;
			attributes?: string;
			attrStride?: string;
			weights?: string;
			target?: string;
			error?: string;
			options?: string;
		} = {},
	) => {
		expectRefused(
			[
				'simplify',
				overrides.indices ?? indices3,
				overrides.positions ?? positions3,
				overrides.posStride ?? '3',
				overrides.attributes ?? attributes2,
				overrides.attrStride ?? '2',
				overrides.weights ?? weights1,
				'-',
				overrides.target ?? '3',
				overrides.error ?? '0.1',
				overrides.options ?? '0',
			],
			label,
			pattern,
		);
	};
	simplify('simplify: index count not a multiple of three', /multiple of three/, {
		indices: indices4,
	});
	simplify('simplify: position stride below 12 bytes', /position stride/, {
		positions: positions2,
		posStride: '2',
	});
	simplify('simplify: position stride above 256 bytes', /position stride/, {
		positions: positions65,
		posStride: '65',
	});
	simplify('simplify: attribute stride below the weights', /attribute stride/, {
		attrStride: '1',
		weights: weights2,
	});
	simplify('simplify: more than 32 weights', /too many attribute weights/, {
		attrStride: '33',
		weights: weights33,
	});
	simplify('simplify: negative weight', /weight/, { weights: weightsNeg });
	simplify('simplify: NaN weight', /weight/, { weights: weightsNan });
	simplify('simplify: missing attributes', /attributes are missing/, {
		attributes: attributesEmpty,
	});
	simplify('simplify: target above the index count', /target index count/, { target: '4' });
	simplify('simplify: negative target error', /target error/, { error: '-0.1' });
	simplify('simplify: index outside the vertex count', /index is outside/, {
		indices: indicesOut,
	});
	simplify('simplify: internal option flag', /options hold an internal flag/, {
		options: `${1 << 29}`,
	});
	const emptyIndices = write('mal-empty-indices.bin', new Uint8Array());
	const emptySimplifyOutput = join(driver.temp, 'mal-empty-simplify.bin');
	const emptySimplify = runDriver(
		driver,
		['simplify', emptyIndices, positions3, '3', attributes2, '2', weights1, '-', '0', '0.1', '0'],
		emptySimplifyOutput,
	);
	if (!emptySimplify.ok)
		throw new Error(`simplify (empty): the native call failed: ${emptySimplify.error}`);
	if (emptySimplify.bytes.length !== 4)
		throw new Error('simplify (empty): the native output is not one result error word');
	checks++;

	const expectCacheRefused = (args: readonly string[], label: string, pattern: RegExp) =>
		expectRefused(['cache-order', ...args], label, pattern);
	expectCacheRefused(
		[indices4, '3'],
		'cache-order: index count not a multiple of three',
		/multiple of three/,
	);
	expectCacheRefused(
		[indicesOut, '3'],
		'cache-order: index outside the vertex count',
		/index is outside/,
	);
	expectCacheRefused([indices3, '0'], 'cache-order: no vertices', /no vertices/);
	const cacheEmpty = join(driver.temp, 'mal-empty-cache.bin');
	const cacheEmptyResult = runDriver(driver, ['cache-order', emptyIndices, '0'], cacheEmpty);
	if (!cacheEmptyResult.ok)
		throw new Error(`cache-order (empty): the native call failed: ${cacheEmptyResult.error}`);
	if (cacheEmptyResult.bytes.length !== 0)
		throw new Error('cache-order (empty): the native output is not empty');
	checks++;

	const meshlets = (
		label: string,
		pattern: RegExp,
		overrides: {
			indices?: string;
			positions?: string;
			posStride?: string;
			maxVertices?: string;
			minTriangles?: string;
			maxTriangles?: string;
			coneWeight?: string;
			splitFactor?: string;
		} = {},
	) => {
		expectRefused(
			[
				'meshlets',
				overrides.indices ?? indices3,
				overrides.positions ?? positions3,
				overrides.posStride ?? '3',
				overrides.maxVertices ?? '16',
				overrides.minTriangles ?? '4',
				overrides.maxTriangles ?? '8',
				overrides.coneWeight ?? '0.25',
				overrides.splitFactor ?? '0',
			],
			label,
			pattern,
		);
	};
	meshlets('meshlets: too few max vertices', /maximum meshlet vertices/, { maxVertices: '2' });
	meshlets('meshlets: too many max vertices', /maximum meshlet vertices/, { maxVertices: '257' });
	meshlets('meshlets: zero min triangles', /triangle range/, { minTriangles: '0' });
	meshlets('meshlets: min above max triangles', /triangle range/, { minTriangles: '9' });
	meshlets('meshlets: too many max triangles', /triangle range/, { maxTriangles: '513' });
	meshlets('meshlets: negative cone weight', /cone weight/, { coneWeight: '-0.1' });
	meshlets('meshlets: cone weight above one', /cone weight/, { coneWeight: '1.5' });
	meshlets('meshlets: negative split factor', /split factor/, { splitFactor: '-1' });
	meshlets('meshlets: position stride below 12 bytes', /position stride/, {
		positions: positions2,
		posStride: '2',
	});
	meshlets('meshlets: index count not a multiple of three', /multiple of three/, {
		indices: indices4,
	});
	meshlets('meshlets: index outside the vertex count', /index is outside/, {
		indices: indicesOut,
	});

	const uastcPath = join(KTX2_TEST_FILES, 'quarters-uastc.ktx2');
	const uastc = new Uint8Array(readFileSync(uastcPath));
	const patched = (
		name: string,
		base: Uint8Array,
		changes: readonly { at: number; word?: number; byte?: number }[],
	): string => {
		const copy = new Uint8Array(base);
		const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
		for (const change of changes) {
			if (change.word !== undefined) view.setUint32(change.at, change.word, true);
			if (change.byte !== undefined) copy[change.at] = change.byte;
		}
		return write(name, copy);
	};
	const ktx = (
		label: string,
		file: string,
		pattern: RegExp,
		format = 'cTFRGBA32',
		levels = '0',
		layers = '0',
	) => expectRefused(['ktx2', format, levels, layers, file], label, pattern);

	ktx('ktx2: empty file', write('mal-ktx-empty.bin', new Uint8Array()), /KTX2 file is empty/);
	ktx('ktx2: bad identifier', write('mal-ktx-zeros.bin', new Uint8Array(80)), /KTX2 header/);
	ktx('ktx2: cube map', patched('mal-ktx-cube.bin', uastc, [{ at: 36, word: 2 }]), /cube map/);
	ktx('ktx2: 3D texture', patched('mal-ktx-3d.bin', uastc, [{ at: 28, word: 1 }]), /3D texture/);
	ktx('ktx2: zero width', patched('mal-ktx-zero.bin', uastc, [{ at: 20, word: 0 }]), /no texels/);
	const dfd = new DataView(uastc.buffer, uastc.byteOffset, uastc.byteLength).getUint32(48, true);
	ktx(
		'ktx2: unsupported color model',
		patched('mal-ktx-model.bin', uastc, [{ at: dfd + 12, byte: 99 }]),
		/color model/,
	);
	ktx(
		'ktx2: ETC1S with the wrong supercompression',
		patched('mal-ktx-etc1s.bin', uastc, [{ at: dfd + 12, byte: 163 }]),
		/BasisLZ/,
	);
	ktx(
		'ktx2: truncated level index',
		patched('mal-ktx-cut.bin', uastc, [{ at: 40, word: 1000 }]),
		/level index is cut short/,
	);
	ktx(
		'ktx2: level data outside the file',
		patched('mal-ktx-offset.bin', uastc, [{ at: 80, word: 100000 }]),
		/outside the file/,
	);
	ktx(
		'ktx2: level decompresses past its texels',
		patched('mal-ktx-uncompressed.bin', uastc, [{ at: 96, word: 0x0fffffff }]),
		/decompresses/,
	);
	ktx(
		'ktx2: side larger than the device',
		patched('mal-ktx-side.bin', uastc, [
			{ at: 20, word: 8192 },
			{ at: 24, word: 4 },
		]),
		/larger than the 4096/,
	);
	ktx(
		'ktx2: too many layers',
		patched('mal-ktx-layers.bin', uastc, [{ at: 32, word: 257 }]),
		/257 layers, more than the 256/,
	);
	const checker = new Uint8Array(readFileSync(join(KTX2_TEST_FILES, 'checker-4096-uastc.ktx2')));
	ktx(
		'ktx2: texture bytes above the limit',
		patched('mal-ktx-bytes.bin', checker, [{ at: 32, word: 4 }]),
		/texels take more than/,
	);
	ktx('ktx2: request above the file levels', uastcPath, /fewer mip levels/, 'cTFRGBA32', '99', '1');
	ktx('ktx2: request above the file layers', uastcPath, /fewer layers/, 'cTFRGBA32', '0', '2');

	console.log(`malformed inputs: ${checks} cases refused cleanly`);
	return checks;
}

/** Runs every parity check and returns how many outputs were compared. */
export async function checkDecoderParity(cli: string): Promise<number> {
	const temp = mkdtempSync(join(tmpdir(), 'null3d-decoders-'));
	const driver = { cli, temp };
	try {
		const meshopt = await checkMeshopt(driver);
		const levels = await checkMeshoptLevels(driver);
		const ktx2 = await checkKtx2(driver);
		await checkMalformedInputs(driver);
		return meshopt + levels + ktx2;
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const cli = process.argv[2] ?? join(ROOT, 'target/native-decoders/build/host/decoders');
	const checks = await checkDecoderParity(cli);
	console.log(`the native meshopt and Basis output matches WebAssembly in all ${checks} checks`);
}
