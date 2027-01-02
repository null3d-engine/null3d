// The fuzz harness's TypeScript targets: every reader in the packages that takes the bytes or the
// text of a file that a user supplies. Each target reads one input and returns when the reader
// took it, or throws. A throw that the reader makes on purpose, which names what is wrong with the
// file, is a refusal. Any other throw, such as a TypeError or a RangeError from a read past the
// end, is a fault, as are a hang, a trap in a WebAssembly module and an allocation past the
// file's allowance, which the child process checks (child.ts).
//
// The Rust targets are tests of the null3d-fuzz crate (crates/null3d-fuzz/tests/targets.rs).
// `.dev/tests.md` lists which readers the two cover, and why the others are left out.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	directionDiff,
	directionStats,
	directionWeight,
	lightMapStats,
	markZeroRadiance,
	radianceDiff,
	radianceStats,
	sampleDirection,
	sampleRadiance,
} from '@null3d/baked-light/stats';
import { readUfbx } from '../../../packages/cli/src/assets/fbx.js';
import { decodeTga, readHeights } from '../../../packages/cli/src/assets/image-files.js';
import { readPlyData } from '../../../packages/cli/src/assets/ply.js';
import { readStl, weldSolid } from '../../../packages/cli/src/assets/stl.js';
import { EngineError, errorFixesReady } from '../../../packages/engine/src/errors/engine-error.ts';
import { readLampFile } from '../../../packages/engine/src/lamps/lamp-file.ts';
import {
	directionLevelSize,
	type LightMapChecks,
	lightMapFileMemory,
	measuresPayloads,
	metadataWarnings,
	readBakedLight,
	readLightMapPayloads,
} from '../../../packages/engine/src/scene/baked-light.ts';
import { readEntry } from '../../../packages/engine/src/scene/derived-cache.ts';
import { readEnvironmentFile } from '../../../packages/engine/src/scene/environment-file.ts';
import { imageSize, imageTooLarge } from '../../../packages/engine/src/scene/file-limits.ts';
import { readStage, readStageBand } from '../../../packages/engine/src/scene/gltf.ts';
import { type DracoDecoder, dracoDecoder } from '../../../packages/engine/src/scene/gltf-draco.ts';
import {
	GltfError,
	type MeshoptDecode,
	parseGltf,
	readContainer,
} from '../../../packages/engine/src/scene/gltf-parse.ts';
import {
	Ktx2Refusal,
	readKtx2Header,
	transcodedBytes,
} from '../../../packages/engine/src/scene/ktx2-file.ts';
import { checkLightMapPayloads } from '../../../packages/engine/src/scene/light-map-checks.ts';
import { LutFileError, parseLut } from '../../../packages/engine/src/scene/lut-files.ts';
import { readPanorama } from '../../../packages/engine/src/scene/panorama-files.ts';
import { decodeRecording, RecordingError } from '../../../packages/engine/src/shared/recording.ts';
import {
	serveTasks,
	type TaskAnswer,
	type TaskRequest,
	type TaskSource,
} from '../../../packages/engine/src/workers/tasks.ts';
import { checkImpostorFile } from '../../../packages/impostors/src/atlas-file.ts';
import { decodeSpz } from '../../../packages/splats/src/spz.ts';
import { parseStreamIndex } from '../../../packages/splats/src/stream.ts';
import { shippedDecoder } from '../../../tests/lib/meshopt-checks.ts';
import { imageAllowance } from './guard.ts';
import {
	BYTE_MUTATORS,
	hashOf,
	type Mutator,
	type Random,
	seeded,
	TEXT_MUTATORS,
} from './mutate.ts';

/** The repository. */
const ROOT = join(import.meta.dirname, '../../..');

/** The folder of each target's seed files, by the target's name. */
export const FIXTURES = join(ROOT, 'tests/fixtures/fuzz');

/** One reader that the harness feeds. */
export interface Target {
	/** The target's name, which names its seed folder. */
	readonly name: string;
	/** What the target reads, for the list of covered readers. */
	readonly reads: string;
	/** The changes that its cases make. */
	readonly mutators: readonly Mutator[];
	/** The share of the run's case count that this target runs: costly readers run fewer. */
	readonly weight?: number;
	/**
	 * The bytes that a case of this input may allocate, in place of the model allowance, for a
	 * format that the input itself allows to expand further, such as a compressed image.
	 */
	allowance?(inputBytes: number): number;
	/** Makes what the reads need once per process, such as a WebAssembly decoder. */
	setup?(): Promise<unknown>;
	/** Reads one input. Throws a refusal or a fault. */
	read(bytes: Uint8Array, context: unknown): unknown;
	/** True for an error that is the reader's own refusal of a broken file. */
	refuses(error: unknown): boolean;
}

/**
 * A fault that a target's own check finds after the reader returned, such as a transcoder that
 * wrote other bytes than the header promised. It is never a refusal.
 */
class HarnessFault extends Error {}

/** True for an `Error` that is not one of the language's own errors, as a reader throws on purpose. */
function plainError(error: unknown): boolean {
	return error instanceof Error && error.constructor === Error;
}

/** True for an error of the splats package, whose message names its code. */
function splatsRefusal(error: unknown): boolean {
	return plainError(error) && /^splats E21\d\d: /.test((error as Error).message);
}

/** An address for the readers that resolve relative files, which the fuzz files never name. */
const BASE = 'https://example.com/fuzz/file.glb';

/** The text of `bytes`. */
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** The largest light map payload that the harness makes for a case. */
const PAYLOAD_MOST = 4 * 1024 * 1024;

/**
 * A light map payload of `length` bytes in texels of `size` bytes, made from `bytes`: about a third
 * of the texels are zero, so the padding and the figures meet lit and dark texels, and the rest hold
 * any bytes, so they meet half floats that are not finite and directions that are not unit length.
 */
function payloadOf(bytes: Uint8Array, length: number, size: number): ArrayBuffer {
	const random = seeded(hashOf(text(bytes), length));
	const out = new Uint8Array(length);
	for (let at = 0; at + size <= length; at += size)
		if (random(3) > 0) for (let k = 0; k < size; k++) out[at + k] = random(256);
	return out.buffer;
}

/** A copy of `bytes` in an `ArrayBuffer` of its own, as a download gives it. */
const ownBuffer = (bytes: Uint8Array) => bytes.slice().buffer;

// --- glTF ----------------------------------------------------------------------------------------

/** A GLB file's JSON and binary chunk, or undefined for bytes that are not a whole GLB file. */
function splitGlb(file: Uint8Array): { json: unknown; bin: Uint8Array } | undefined {
	if (file.length < 28) return undefined;
	const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
	if (view.getUint32(0, true) !== 0x46546c67) return undefined;
	const jsonLength = view.getUint32(12, true);
	if (20 + jsonLength + 8 > file.length) return undefined;
	try {
		const json = JSON.parse(text(file.subarray(20, 20 + jsonLength)));
		const binAt = 20 + jsonLength + 8;
		return { json, bin: file.subarray(binAt, binAt + view.getUint32(20 + jsonLength, true)) };
	} catch {
		return undefined;
	}
}

/** A GLB file of `json` and `bin`. */
function joinGlb(json: unknown, bin: Uint8Array): Uint8Array {
	const encoded = new TextEncoder().encode(JSON.stringify(json));
	const jsonLength = Math.ceil(encoded.length / 4) * 4;
	const total = 28 + jsonLength + bin.length;
	const out = new Uint8Array(total);
	const view = new DataView(out.buffer);
	view.setUint32(0, 0x46546c67, true);
	view.setUint32(4, 2, true);
	view.setUint32(8, total, true);
	view.setUint32(12, jsonLength, true);
	view.setUint32(16, 0x4e4f534a, true);
	out.fill(0x20, 20, 20 + jsonLength);
	out.set(encoded, 20);
	view.setUint32(20 + jsonLength, bin.length, true);
	view.setUint32(24 + jsonLength, 0x004e4942, true);
	out.set(bin, 28 + jsonLength);
	return out;
}

/** The path of every value in `value` below its top. */
function valuePaths(value: unknown, path: (string | number)[] = []): (string | number)[][] {
	const here = path.length > 0 ? [path] : [];
	if (Array.isArray(value))
		return [...here, ...value.flatMap((item, k) => valuePaths(item, [...path, k]))];
	if (value && typeof value === 'object')
		return [
			...here,
			...Object.entries(value).flatMap(([key, item]) => valuePaths(item, [...path, key])),
		];
	return here;
}

/**
 * Values of the wrong range or kind for glTF's JSON: indices and counts past every array, below
 * zero, not whole and past 32 bits, values of other types, and no value at all.
 */
const WRONG_VALUES: readonly unknown[] = [
	undefined,
	-1,
	0,
	1.5,
	255,
	65_535,
	2 ** 31,
	2 ** 32 + 3,
	Number.MAX_SAFE_INTEGER,
	1e300,
	null,
	'1',
	'constructor',
	'__proto__',
	true,
	[],
	[-1],
	{},
];

/** Keys that a glTF object may gain, which reach the readers of extensions and of primitives. */
const ADDED_KEYS = [
	'extensions',
	'extras',
	'children',
	'skin',
	'camera',
	'animations',
	'mode',
	'sparse',
	'targets',
	'indices',
	'weights',
	'primitives',
	'KHR_lights_punctual',
	'KHR_materials_transmission',
	'KHR_materials_volume',
	'NEEDLE_components',
	'NEEDLE_lightmaps',
	'NULL3D_clusters',
	'MSFT_lod',
];

/**
 * Sets one value of a GLB file's JSON to a value of the wrong kind or range, or leaves it out, or
 * adds a key that the object did not have. The added key reaches a reader that no seed names.
 */
const gltfJson: Mutator = (bytes: Uint8Array, random: Random) => {
	const glb = splitGlb(bytes);
	if (!glb) return { bytes: bytes.slice(), what: 'no GLB JSON to change' };
	const paths = valuePaths(glb.json);
	if (paths.length === 0) return { bytes: bytes.slice(), what: 'no GLB JSON value to change' };
	const path = paths[random(paths.length)] as (string | number)[];
	const value = WRONG_VALUES[random(WRONG_VALUES.length)];
	let at = glb.json as Record<string | number, unknown>;
	for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
	if (!Array.isArray(at) && random(3) === 0) {
		const key = ADDED_KEYS[random(ADDED_KEYS.length)] as string;
		at[key] = value;
		return {
			bytes: joinGlb(glb.json, glb.bin),
			what: `add ${key} = ${JSON.stringify(value)} at ${path.join('.')}`,
		};
	}
	const last = path[path.length - 1] as string | number;
	if (value === undefined && !Array.isArray(at)) delete at[last];
	else at[last] = value;
	return {
		bytes: joinGlb(glb.json, glb.bin),
		what: `set ${path.join('.')} to ${JSON.stringify(value)}`,
	};
};

/**
 * Changes only the binary chunk of a GLB file, with a byte change that keeps its length, so the
 * JSON still parses and the parser reaches the data that its accessors and decoders read.
 */
const gltfBinary: Mutator = (bytes: Uint8Array, random: Random, seeds) => {
	const glb = splitGlb(bytes);
	if (!glb || glb.bin.length === 0)
		return { bytes: bytes.slice(), what: 'no GLB binary chunk to change' };
	const keepsLength = BYTE_MUTATORS.filter((mutator) =>
		['flipBit', 'setByte', 'edgeWord', 'nudgeWord', 'overwrite', 'fill'].includes(mutator.name),
	);
	const change = (keepsLength[random(keepsLength.length)] as Mutator)(glb.bin, random, seeds);
	const out = bytes.slice();
	out.set(change.bytes.subarray(0, glb.bin.length), glb.bin.byteOffset - bytes.byteOffset);
	return { bytes: out, what: `in the binary chunk, ${change.what}` };
};

/** The decoders of compressed glTF data, made again when a failure spends the Draco one. */
interface GltfDecoders {
	meshopt: MeshoptDecode;
	draco: () => Promise<DracoDecoder>;
}

/** The Draco decoder's module, which each new decoder instantiates. */
const DRACO_WASM = join(ROOT, 'packages/engine/vendor/draco/draco_decoder_gltf.wasm');

// --- KTX2 ----------------------------------------------------------------------------------------

/** The transcoder's task, as the loader runs it in a job worker. */
interface Transcoder {
	transcode(file: Uint8Array): Promise<TaskAnswer | undefined>;
	/** The bytes that a good file transcodes to, and the file. */
	good: { file: Uint8Array; bytes: number };
}

/** The basis transcoder's task, served as a job worker serves it. */
async function transcoder(): Promise<Transcoder> {
	const vendor = join(ROOT, 'packages/engine/vendor/basis');
	const module = await WebAssembly.compile(readFileSync(join(vendor, 'basis_transcoder.wasm')));
	const answers: TaskAnswer[] = [];
	const source: TaskSource = { onmessage: null, postMessage: (answer) => answers.push(answer) };
	const tasks = serveTasks(source);
	let id = 0;
	const transcode = async (file: Uint8Array): Promise<TaskAnswer | undefined> => {
		const header = readKtx2Header(file);
		const format = header.codec === 'uastc-hdr' ? 'cTFRGB_9E5' : 'cTFRGBA32';
		const sent = ++id;
		const request: TaskRequest = [
			sent,
			'ktx2',
			{
				file: file.slice().buffer,
				format,
				levels: header.levels,
				layers: header.layers,
				maxSize: 4096,
			},
			undefined,
			sent === 1 ? [['basis', module]] : undefined,
		];
		source.onmessage?.(new MessageEvent('message', { data: request }));
		await tasks.whenIdle(() => answers.some((answer) => answer[0] === sent));
		const at = answers.findIndex((answer) => answer[0] === sent);
		return at < 0 ? undefined : answers.splice(at, 1)[0];
	};
	const file = new Uint8Array(readFileSync(join(FIXTURES, 'ktx2/quarters-uastc.ktx2')));
	const header = readKtx2Header(file);
	const bytes = transcodedBytes('rgba8unorm', header.width, header.height, header.levels, 1);
	return { transcode, good: { file, bytes } };
}

/** The bytes of a task's answer, or undefined for an answer with none. */
const answerBytes = (answer: TaskAnswer | undefined) =>
	(answer?.[1] as ArrayBuffer | undefined)?.byteLength;

/**
 * The JPEG markers of a frame header (SOF0 to SOF15, less DHT, JPG and DAC), which give the size.
 */
const JPEG_FRAMES = new Set([
	0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

/**
 * Sets both size fields of a JPEG file's frame header to a size that a file that small cannot hold,
 * so the reader's bound on the claimed pixels is reached.
 */
const jpegSize: Mutator = (bytes) => {
	const out = bytes.slice();
	if (out.length < 4 || out[0] !== 0xff || out[1] !== 0xd8)
		return { bytes: out, what: 'no JPEG frame header to change' };
	const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
	for (let at = 2; at + 9 <= out.length; ) {
		if (out[at] !== 0xff) break;
		const kind = out[at + 1] as number;
		if (kind === 0xff) {
			at++;
			continue;
		}
		if (kind === 0x01 || (kind >= 0xd0 && kind <= 0xd7)) {
			at += 2;
			continue;
		}
		const length = view.getUint16(at + 2);
		if (length < 2) break;
		if (JPEG_FRAMES.has(kind)) {
			const side = 16384;
			view.setUint16(at + 5, side);
			view.setUint16(at + 7, side);
			return { bytes: out, what: `set the JPEG frame to ${side} x ${side} pixels` };
		}
		at += 2 + length;
	}
	return { bytes: out, what: 'no JPEG frame header to change' };
};

// --- The targets ---------------------------------------------------------------------------------

/** The changes for binary files. */
const BINARY = BYTE_MUTATORS;
/** The changes for text files: their numbers and lines, and their bytes. */
const TEXT = [...TEXT_MUTATORS, ...TEXT_MUTATORS, ...BYTE_MUTATORS];

/** Every TypeScript target. */
export const TARGETS: readonly Target[] = [
	{
		name: 'gltf',
		reads:
			"glTF files in both forms, with meshopt and Draco data, through the glTF worker's parser (`readContainer`, `parseGltf`)",
		mutators: [
			...BINARY,
			...TEXT_MUTATORS,
			...Array(6).fill(gltfJson),
			...Array(6).fill(gltfBinary),
		],
		async setup(): Promise<GltfDecoders> {
			const compiled = await WebAssembly.compile(readFileSync(DRACO_WASM));
			let draco: DracoDecoder | undefined;
			return {
				meshopt: await shippedDecoder(),
				// A decoder that failed must not decode again, as the glTF worker makes a new one.
				draco: async () => {
					if (!draco || draco.spent) draco = await dracoDecoder(compiled);
					return draco;
				},
			};
		},
		async read(bytes, context) {
			const decoders = context as GltfDecoders;
			const container = readContainer(bytes, BASE);
			parseGltf(container, new Map(), BASE, {
				meshopt: decoders.meshopt,
				draco: (await decoders.draco()).decode,
			});
		},
		refuses: (error) => error instanceof GltfError,
	},
	{
		name: 'gltf-stages',
		reads:
			'the stage files of a staged model, levels and cluster bands (`readStage`, `readStageBand`)',
		mutators: BINARY,
		read(bytes) {
			const buffer = ownBuffer(bytes);
			// The loader knows the count of the node's primitives; the file's own makes it agree.
			const count = bytes.length >= 16 ? new DataView(buffer).getUint32(12, true) : 0;
			const read = readStage(buffer, count) ?? readStageBand(buffer);
			if (!read) throw new Error('the stage file is refused');
		},
		refuses: plainError,
	},
	{
		name: 'ktx2',
		reads:
			"KTX2 textures: the header (`readKtx2Header`), then the Basis transcoder's task on each file whose header reads, which must write the bytes the header promises and keep working after a failure",
		mutators: BINARY,
		weight: 0.5,
		setup: transcoder,
		async read(bytes, context) {
			const { transcode, good } = context as Transcoder;
			const header = readKtx2Header(bytes);
			const answer = await transcode(bytes);
			if (answer?.length === 4) {
				if (answer[2] !== 'run')
					throw new HarnessFault(
						`the transcoder failed with ${String(answer[2])}: ${String(answer[3])}`,
					);
				if (answerBytes(await transcode(good.file)) !== good.bytes)
					throw new HarnessFault('the transcoder fails on a good file after a failure');
				throw new Ktx2Refusal(String(answer[3]));
			}
			const format = header.codec === 'uastc-hdr' ? 'rgb9e5ufloat' : 'rgba8unorm';
			const promised = transcodedBytes(
				format,
				header.width,
				header.height,
				header.levels,
				header.layers,
			);
			const wrote = answerBytes(answer);
			if (wrote !== promised)
				throw new HarnessFault(
					`the transcoder wrote ${wrote} bytes, and the header promises ${promised}`,
				);
		},
		refuses: (error) => error instanceof Ktx2Refusal,
	},
	{
		name: 'environment-map',
		reads: 'environment maps, the KTX2 cube maps of `assets env` (`readEnvironmentFile`)',
		mutators: BINARY,
		read: (bytes) => readEnvironmentFile(ownBuffer(bytes)),
		refuses: plainError,
	},
	{
		name: 'panorama',
		reads:
			'Radiance (.hdr) and OpenEXR (.exr) panoramas with every compression the engine reads (`readPanorama`)',
		mutators: [...BINARY, ...TEXT_MUTATORS],
		weight: 0.5,
		read: (bytes) => readPanorama(ownBuffer(bytes), 64),
		refuses: plainError,
	},
	{
		name: 'image-headers',
		reads:
			'the size in PNG, JPEG, WebP and AVIF headers, which decoders read before they decode (`imageSize`)',
		mutators: BINARY,
		read(bytes) {
			const size = imageSize(bytes);
			if (size && !(Number.isInteger(size[0]) && Number.isInteger(size[1])))
				throw new HarnessFault(`the header reader gave the size ${size.join(' x ')}`);
			if (imageTooLarge(size, 4096)) throw new Error('the image is too large');
		},
		refuses: plainError,
	},
	{
		name: 'lut',
		reads: 'color grading tables in `.cube` and `.3dl` files (`parseLut`)',
		mutators: TEXT,
		read: (bytes) => parseLut(text(bytes)),
		refuses: (error) => error instanceof LutFileError,
	},
	{
		name: 'lamp',
		reads: "lamp makers' photometric files, `.ies` (`readLampFile`)",
		mutators: TEXT,
		// Each file that reads makes a picture of the whole sphere, which takes milliseconds.
		weight: 0.05,
		// Errors wait in a list for the text of their fixes, and the cases leave no time for that
		// file to load, so it loads before them.
		setup: errorFixesReady,
		read: (bytes) => readLampFile(bytes),
		refuses: (error) => error instanceof EngineError && error.code === 'E1452',
	},
	{
		name: 'baked-light',
		reads:
			"baked light files, probe grids and light maps (`readBakedLight`), a light map's payloads at the sizes its metadata gives (`readLightMapPayloads`), the load's decisions, warnings and report of them (`measuresPayloads`, `metadataWarnings`, `checkLightMapPayloads`), and the shared light-map figures of the same payloads",
		mutators: TEXT,
		read(bytes) {
			const file = readBakedLight(text(bytes));
			if (file.kind !== 'light-map') return;
			// Payloads of the sizes that the metadata names, which a download gives whole, so the
			// direction resamples between the sizes that the changed metadata names. Sizes past a
			// few megabytes are refused here: the harness would make the payloads itself.
			const radiance = file.width * file.height * (file.encoding === 'rgb8' ? 3 : 8);
			const direction = file.directionWidth * file.directionHeight * 3;
			if (!(radiance <= PAYLOAD_MOST && direction <= PAYLOAD_MOST))
				throw new Error("the payloads are past the harness's size");
			const radianceBytes = payloadOf(bytes, radiance, file.encoding === 'rgb8' ? 3 : 8);
			const directionBytes =
				file.directionFile === undefined ? undefined : payloadOf(bytes, direction, 3);
			const checks: LightMapChecks = {
				report: true,
				dev: true,
				directionCheck: 'warn',
				padding: 8,
			};
			const memory = lightMapFileMemory(file, 8, measuresPayloads(file, checks));
			// Little room and a small budget, so every map passes them and the warning's text is made.
			const room = { engineRoomBytes: 0, textureBudgetBytes: 1 };
			metadataWarnings(file, 'fuzz/light-map.json', memory, room, { engineBytes: 1, gpuBytes: 1 });
			const map = readLightMapPayloads(
				file,
				radianceBytes,
				directionBytes,
				directionLevelSize(file.width, file.height),
			);
			const address = 'fuzz/light-map.json';
			const { warnings } = checkLightMapPayloads(
				file,
				radianceBytes,
				directionBytes,
				map,
				address,
				checks,
			);
			// The shared figures, as the asset tool calls them on the files and on the loaded payloads.
			const { width, height, encoding, scale } = file;
			const fileRadiance = { bytes: new Uint8Array(radianceBytes), width, height, encoding, scale };
			const loadedRadiance = { ...fileRadiance, bytes: map.radiance };
			markZeroRadiance(fileRadiance, new Uint8Array(width * height));
			radianceStats(loadedRadiance);
			radianceDiff({ file: fileRadiance, loaded: loadedRadiance }, { file: fileRadiance }, 0.5);
			const out = [0, 0, 0];
			sampleRadiance(out, loadedRadiance, 0.3, 0.7);
			if (directionBytes && map.direction) {
				const fileDirection = {
					bytes: new Int8Array(directionBytes),
					width: file.directionWidth,
					height: file.directionHeight,
				};
				const loadedDirection = {
					bytes: map.direction,
					width: map.directionWidth,
					height: map.directionHeight,
				};
				lightMapStats(fileRadiance, fileDirection);
				directionStats(loadedDirection, fileRadiance);
				directionDiff(
					{ direction: loadedDirection, radiance: fileRadiance },
					{ direction: fileDirection, radiance: fileRadiance },
					1,
				);
				for (const read of ['rgb8', 'rgba16float', undefined] as const) {
					const stored = sampleDirection(out, loadedDirection, 0.6, 0.2, read);
					directionWeight([0, 0, 0], stored, [0, 0, 1], [0.6, 0, 0.8]);
				}
			}
			// A strict load refuses exactly the maps whose checks raise a direction fault. Its refusal is
			// the answer that the map asks for, so the case still counts as read, and a disagreement
			// between the two loads is a fault of the harness's own kind.
			const faulted = warnings.some(({ code }) => code === 'W1441' || code === 'W1442');
			let refused = false;
			try {
				checkLightMapPayloads(file, radianceBytes, directionBytes, map, address, {
					...checks,
					report: false,
					dev: false,
					directionCheck: 'error',
				});
			} catch (error) {
				if (!plainError(error)) throw error;
				refused = true;
			}
			if (refused !== faulted)
				throw new TypeError(
					`a strict load ${refused ? 'refused' : 'kept'} a map whose checks raised ${faulted ? 'a' : 'no'} direction fault`,
				);
		},
		refuses: plainError,
	},
	{
		name: 'cache-entries',
		reads:
			"the entries of the cache of derived data, which the browser's storage hands back (`readEntry`)",
		mutators: BINARY,
		read(bytes) {
			if (!readEntry(bytes, 'fuzz/entry')) throw new Error('the entry is refused');
		},
		refuses: plainError,
	},
	{
		name: 'recordings',
		reads: "recordings of a sketch's input, which replays load (`decodeRecording`)",
		mutators: BINARY,
		read: (bytes) => decodeRecording(bytes),
		refuses: (error) => error instanceof RecordingError,
	},
	{
		name: 'impostor-atlas',
		reads: 'impostor atlas files, the JSON of `assets impostor` (`checkImpostorFile`)',
		mutators: TEXT,
		read(bytes) {
			let value: unknown;
			try {
				value = JSON.parse(text(bytes));
			} catch {
				throw new Error('the file is not JSON');
			}
			checkImpostorFile(value, 'atlas.json');
		},
		refuses: plainError,
	},
	{
		name: 'spz',
		reads: 'SPZ splat clouds, gzip and zstd forms (`decodeSpz`)',
		mutators: BINARY,
		read: (bytes) => decodeSpz(bytes),
		refuses: splatsRefusal,
	},
	{
		name: 'splat-stream-index',
		reads: 'splat stream indices (`parseStreamIndex`)',
		mutators: TEXT,
		read: (bytes) => parseStreamIndex(text(bytes), BASE),
		refuses: splatsRefusal,
	},
	{
		name: 'ply',
		reads: 'PLY files in text and binary form, for `assets convert` (`readPlyData`)',
		mutators: [...BINARY, ...TEXT_MUTATORS],
		read: (bytes) => readPlyData(bytes),
		refuses: plainError,
	},
	{
		name: 'stl',
		reads: 'STL files in text and binary form, for `assets convert` (`readStl`)',
		mutators: [...BINARY, ...TEXT_MUTATORS],
		read(bytes) {
			for (const solid of readStl(bytes, 'model.stl')) weldSolid(solid);
		},
		refuses: plainError,
	},
	{
		name: 'tga',
		reads: 'Truevision TGA images, for the asset commands (`decodeTga`)',
		mutators: BINARY,
		allowance: imageAllowance,
		read: (bytes) => decodeTga(bytes),
		refuses: plainError,
	},
	{
		name: 'height-maps',
		reads: 'height maps in 8-bit and 16-bit PNG and in JPEG, for `assets terrain` (`readHeights`)',
		mutators: [...BINARY, jpegSize],
		weight: 0.5,
		allowance: imageAllowance,
		read(bytes) {
			const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
			readHeights(bytes, jpeg ? 'heights.jpg' : 'heights.png');
		},
		refuses: plainError,
	},
	{
		name: 'fbx-obj',
		reads:
			'FBX and OBJ files, through the ufbx reader in WebAssembly, for `assets convert` (`readUfbx`)',
		mutators: [...BINARY, ...TEXT_MUTATORS],
		weight: 0.5,
		async read(bytes) {
			const head = text(bytes.subarray(0, 32));
			const obj = !head.startsWith('Kaydara FBX Binary') && !head.startsWith('; FBX');
			await readUfbx(bytes, { obj });
		},
		refuses: plainError,
	},
];

/** The target called `name`. */
export function targetNamed(name: string): Target | undefined {
	return TARGETS.find((target) => target.name === name);
}
