// Compares the native meshopt and Basis Universal decoders with the WebAssembly modules that the
// web build ships. Every decoded buffer, and every transcoded mip level of every KTX2 test file,
// must equal the WebAssembly output byte for byte. Run by tools/native/build-decoders.ts after it
// builds the native command-line driver, or on its own after that build:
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

/** Runs every parity check and returns how many outputs were compared. */
export async function checkDecoderParity(cli: string): Promise<number> {
	const temp = mkdtempSync(join(tmpdir(), 'null3d-decoders-'));
	const driver = { cli, temp };
	try {
		const meshopt = await checkMeshopt(driver);
		const ktx2 = await checkKtx2(driver);
		return meshopt + ktx2;
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const cli = process.argv[2] ?? join(ROOT, 'target/native-decoders/build/host/decoders');
	const checks = await checkDecoderParity(cli);
	console.log(`the native decoders match the WebAssembly modules in all ${checks} checks`);
}
