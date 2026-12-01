// The checks of malformed glTF and KTX2 files that the fuzz harness cannot express: every
// cut-short copy of a GLB file must be refused rather than read, each parse must end within a short
// time, and some changed KTX2 file must reach the Basis transcoder and fail there. The harness
// accepts a cut file that reads, and it has no time or reach check, so this file holds those three.
// The fixtures are the harness's own seed files, so the checks need no sample content.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shippedDecoder } from '../../../../tests/lib/meshopt-checks';
import { serveTasks, type TaskAnswer, type TaskRequest, type TaskSource } from '../workers/tasks';
import { type DracoDecoder, dracoDecoder } from './gltf-draco';
import { GltfError, parseGltf, readContainer } from './gltf-parse';
import { Ktx2Refusal, readKtx2Header, transcodedBytes } from './ktx2-file';

const ROOT = join(import.meta.dir, '../../../..');
const FIXTURES = join(ROOT, 'tests/fixtures/fuzz');
const URL_OF = 'https://example.com/fuzz/file.glb';
const DRACO_WASM = join(ROOT, 'packages/engine/vendor/draco/draco_decoder_gltf.wasm');
const BASIS_WASM = join(ROOT, 'packages/engine/vendor/basis/basis_transcoder.wasm');

/** How long one malformed file may take to parse or fail, in milliseconds. */
const QUICK_MS = 1500;
/** The cut lengths of each file. */
const CUTS = 500;
/** The changes of each KTX2 file that go to the transcoder. */
const ATTEMPTS = 125;

/** A small seeded generator of whole numbers below `n` (mulberry32). */
function seeded(seed: number): (n: number) => number {
	let state = seed >>> 0;
	return (n) => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
	};
}

/** `count` lengths from 0 to the file's length, every one for a small file, evenly spread otherwise. */
function cutLengths(length: number, count = CUTS): number[] {
	if (length <= count) return Array.from({ length }, (_, k) => k);
	return Array.from({ length: count }, (_, k) => Math.floor((k * length) / count));
}

/** A copy of `bytes` with 1 to 4 bytes from `from` on set to random values. */
function withRandomBytes(bytes: Uint8Array, random: (n: number) => number, from = 0): Uint8Array {
	const copy = bytes.slice();
	const changes = 1 + random(4);
	for (let k = 0; k < changes; k++) copy[from + random(bytes.length - from)] = random(256);
	return copy;
}

/** A glTF seed, and the decoder that its parse needs. */
interface GltfSeed {
	name: string;
	decode?: 'meshopt' | 'draco';
}

const GLTF_SEEDS: readonly GltfSeed[] = [
	{ name: 'arm.glb' },
	{ name: 'asset-scene.glb' },
	{ name: 'morph.glb' },
	{ name: 'morph.gltf' },
	{ name: 'optimized-scene.glb', decode: 'meshopt' },
	{ name: 'simple-instancing-meshopt.glb', decode: 'meshopt' },
	{ name: 'texture-coordinates-draco.glb', decode: 'draco' },
];

const meshopt = await shippedDecoder();
let dracoModule: Promise<WebAssembly.Module> | undefined;
let draco: DracoDecoder | undefined;

/** The Draco decoder, made again when an earlier failure spent it. */
async function dracoOf(): Promise<DracoDecoder> {
	dracoModule ??= WebAssembly.compile(readFileSync(DRACO_WASM));
	if (!draco || draco.spent) draco = await dracoDecoder(await dracoModule);
	return draco;
}

/**
 * Parses `file`, and returns how it ended: 'read', or the refusal's code. Throws when the parser
 * fails with any error but its own, or takes too long. `change` names the change in the message.
 */
async function parseOutcome(file: Uint8Array, change: string, decode?: 'meshopt' | 'draco') {
	const started = performance.now();
	let outcome: string;
	try {
		const decoders =
			decode === 'draco' ? { meshopt, draco: (await dracoOf()).decode } : { meshopt };
		parseGltf(readContainer(file, URL_OF), new Map(), URL_OF, decoders);
		outcome = 'read';
	} catch (error) {
		if (!(error instanceof GltfError))
			throw new Error(`${change}: the parser failed with ${String(error)}`);
		outcome = error.code;
	}
	const took = performance.now() - started;
	if (took > QUICK_MS) throw new Error(`${change}: the parser took ${took.toFixed(0)} ms`);
	return outcome;
}

describe('malformed glTF files', () => {
	for (const { name, decode } of GLTF_SEEDS) {
		test(`${name} reads as it is, and is refused at every cut length`, async () => {
			const original = new Uint8Array(readFileSync(join(FIXTURES, 'gltf', name)));
			expect(await parseOutcome(original, `${name} as it is`, decode)).toBe('read');
			for (const length of cutLengths(original.length)) {
				const cut = original.subarray(0, length);
				expect(
					await parseOutcome(cut, `${name} cut to ${length} bytes`, decode),
					`${name} cut to ${length} bytes`,
				).not.toBe('read');
			}
		});
	}
});

/** The KTX2 files of the harness's seeds, one of each codec and one with alpha. */
const KTX2_SEEDS = [
	'budget-checker-etc1s.ktx2',
	'model-texture.ktx2',
	'quarters-etc1s.ktx2',
	'quarters-hdr.ktx2',
	'quarters-uastc.ktx2',
];

/** The transcoder's task, as the loader runs it in a job worker. */
async function transcoder() {
	const module = await WebAssembly.compile(readFileSync(BASIS_WASM));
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
		return answers.find((answer) => answer[0] === sent);
	};
	return { transcode };
}

/** The bytes of a task's answer, or undefined for an answer with none. */
const answerBytes = (answer: TaskAnswer | undefined) =>
	(answer?.[1] as ArrayBuffer | undefined)?.byteLength;

describe('malformed KTX2 files', () => {
	test('a changed file reaches the transcoder and fails there', async () => {
		const { transcode } = await transcoder();
		const good = new Uint8Array(readFileSync(join(FIXTURES, 'ktx2/quarters-uastc.ktx2')));
		const goodHeader = readKtx2Header(good);
		const goodBytes = transcodedBytes(
			'rgba8unorm',
			goodHeader.width,
			goodHeader.height,
			goodHeader.levels,
			1,
		);
		expect(answerBytes(await transcode(good))).toBe(goodBytes);
		let failed = 0;
		for (const name of KTX2_SEEDS) {
			const original = new Uint8Array(readFileSync(join(FIXTURES, 'ktx2', name)));
			const random = seeded(original.length + 1);
			for (let k = 0; k < ATTEMPTS; k++) {
				const changed = withRandomBytes(original, random, 48);
				let header: ReturnType<typeof readKtx2Header>;
				try {
					header = readKtx2Header(changed);
				} catch (error) {
					if (error instanceof Ktx2Refusal) continue;
					throw new Error(`change ${k} of ${name}: the header reader failed with ${String(error)}`);
				}
				const answer = await transcode(changed);
				if (answer?.length === 4) {
					failed++;
					expect(answer[2], `change ${k} of ${name}`).toBe('run');
				} else {
					const format = header.codec === 'uastc-hdr' ? 'rgb9e5ufloat' : 'rgba8unorm';
					const promised = transcodedBytes(
						format,
						header.width,
						header.height,
						header.levels,
						header.layers,
					);
					expect(answerBytes(answer), `change ${k} of ${name}`).toBe(promised);
				}
				expect(answerBytes(await transcode(good)), `after change ${k} of ${name}`).toBe(goodBytes);
			}
		}
		// Some changes must reach the transcoder and fail there, or the test proves nothing.
		expect(failed).toBeGreaterThan(0);
	});
});
