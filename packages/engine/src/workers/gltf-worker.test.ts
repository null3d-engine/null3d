import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
	armBuilder,
	blenderMorphBuilder,
	colorMorphBuilder,
	morphBuilder,
	shipBuilder,
} from '../../../../tests/pages/lib/gltf-files';
import { builtFile } from '../../../../tests/pages/lib/gltf-properties';
import type { GltfAnswer, GltfRequest } from './gltf-worker';

/**
 * Models that reach every place where the parser makes a joint: joints that a skin binds and joints
 * that it leaves out, joints that hold morph weights, and the joint that carries the length of a
 * clip of properties. The last model has no joint.
 */
const MODELS: readonly [name: string, make: () => Uint8Array][] = [
	['a skinned arm with a rigid sword', () => armBuilder().glb()],
	['morph weights', () => morphBuilder().glb()],
	['sparse morph targets', () => blenderMorphBuilder().glb()],
	['morphed colors', () => colorMorphBuilder().glb()],
	['a clip of properties alone', builtFile],
	['a model that does not move', () => shipBuilder().glb()],
];

/** Files that wait for the worker's answer, by request. */
const waiting = new Map<number, (answer: GltfAnswer) => void>();
const { port1: loader, port2: worker } = new MessageChannel();
let requests = 0;

/** Sends a file to the worker as the loader does, moving its bytes, and gives the parsed data. */
async function load(file: Uint8Array) {
	const id = ++requests;
	const bytes = Uint8Array.from(file).buffer;
	const request: GltfRequest = {
		id,
		file: bytes,
		url: 'https://example.com/model.glb',
		extensions: [],
	};
	const answer = await new Promise<GltfAnswer>((resolve) => {
		waiting.set(id, resolve);
		loader.postMessage(request, [bytes]);
	});
	if ('data' in answer) return answer.data;
	throw new Error('error' in answer ? answer.error.message : 'the worker asks for more files');
}

describe('the glTF worker', () => {
	beforeAll(async () => {
		// The query loads a copy of the entry file, so it runs here whatever else imported it.
		const scope = globalThis as unknown as {
			onmessage: ((event: { data: unknown }) => void) | null;
		};
		const original = scope.onmessage;
		await import(`${import.meta.dirname}/gltf-worker.ts?answers`);
		scope.onmessage?.({ data: { type: 'gltf-port', port: worker } });
		scope.onmessage = original;
		loader.onmessage = ({ data }: MessageEvent<GltfAnswer>) => {
			waiting.get(data.id)?.(data);
			waiting.delete(data.id);
		};
	});

	afterAll(() => {
		loader.close();
		worker.close();
	});

	// An answer moves its arrays out of the worker, so an array that outlives one file would reach
	// the next file empty.
	test('gives every model the same data after the answers of earlier models', async () => {
		const first = [];
		for (const [, make] of MODELS) first.push(await load(make()));
		for (const [k, [name, make]] of MODELS.entries())
			expect(await load(make()), name).toEqual(first[k] as (typeof first)[number]);
	});

	test('answers models that arrive together', async () => {
		const alone = await load(armBuilder().glb());
		const together = await Promise.all([1, 2, 3].map(() => load(armBuilder().glb())));
		for (const data of together) expect(data).toEqual(alone);
	});
});
