// The engine's workers while a native app ends: they drop the work that the engine asked for, and still
// run the tasks of the game, which can pack a save.
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { shipBuilder } from '../../../../tests/pages/lib/gltf-files';
import { levelMeshopt } from '../scene/level-meshopt.native';
import type { GltfAnswer } from './gltf-worker';
import { serveTasks, type TaskAnswer, type TaskMessage, type TaskRequest } from './tasks';

let ends = false;
mock.module('../host/services/app-end', () => ({ appEnds: () => ends }));

/** A task module that answers with its input. */
const ECHO = 'data:text/javascript,export function run(input) { return { output: input }; }';

describe('a worker of the engine while the app ends', () => {
	afterEach(() => {
		ends = false;
	});

	test("drops the engine's own task without an answer, and runs the game's", async () => {
		const answers: TaskAnswer[] = [];
		let finished = 0;
		const source = {
			onmessage: null as ((event: MessageEvent<TaskMessage>) => unknown) | null,
			postMessage: (answer: TaskAnswer) => void answers.push(answer),
		};
		serveTasks(source, () => finished++);
		const ask = async (request: TaskRequest) => {
			const before = finished;
			source.onmessage?.({ data: request } as MessageEvent<TaskMessage>);
			while (finished === before) await Bun.sleep(1);
		};
		// The task fails for its empty input, which the engine hears only while the app runs.
		await ask([1, 'grade', undefined, undefined, undefined]);
		expect(answers.map(([id, , stage]) => [id, stage])).toEqual([[1, 'run']]);
		ends = true;
		await ask([2, 'grade', undefined, undefined, undefined]);
		await ask([3, 'pack', 'the save', ECHO, undefined]);
		expect(answers.slice(1).map(([id, output]) => [id, output])).toEqual([[3, 'the save']]);
	});

	test('reads no glTF file that comes after the player left', async () => {
		const { port1: loader, port2: worker } = new MessageChannel();
		const scope = globalThis as unknown as {
			onmessage: ((event: { data: unknown }) => void) | null;
		};
		const original = scope.onmessage;
		await import(`${import.meta.dirname}/gltf-worker.ts?ends`);
		scope.onmessage?.({ data: { type: 'gltf-port', port: worker } });
		scope.onmessage = original;
		const answered: number[] = [];
		loader.onmessage = ({ data }: MessageEvent<GltfAnswer>) => void answered.push(data.id);
		const ask = (id: number) => {
			const file = Uint8Array.from(shipBuilder().glb()).buffer;
			loader.postMessage({ id, file, url: 'https://example.com/ship.glb', extensions: [] });
		};
		try {
			ends = true;
			ask(1);
			await Bun.sleep(50);
			ends = false;
			ask(2);
			while (answered.length === 0) await Bun.sleep(1);
			expect(answered).toEqual([2]);
		} finally {
			loader.close();
			worker.close();
		}
	});
});

describe('a level plan in a native app', () => {
	const scope = globalThis as { __null3dHost?: unknown };
	const host = scope.__null3dHost;
	afterEach(() => {
		if (host === undefined) Reflect.deleteProperty(scope, '__null3dHost');
		else scope.__null3dHost = host;
	});

	test('stops at its next question and at its next call of meshoptimizer', async () => {
		let leaving = false;
		let calls = 0;
		scope.__null3dHost = {
			lifecycle: { leaving: () => leaving },
			meshoptSimplify: () => void calls++,
			meshoptCacheOrder: () => {
				calls++;
				return new Uint32Array([0, 1, 2]).buffer;
			},
			meshoptBuildMeshlets: () => void calls++,
		};
		const { checkStop } = await import(`${import.meta.dirname}/../../levels/level-stop.native.js`);
		const planner = await levelMeshopt();
		checkStop();
		planner.cacheOrder(new Uint32Array(3));
		expect(calls).toBe(1);
		leaving = true;
		expect(checkStop).toThrow('the app ends');
		const list = new Uint32Array(3);
		expect(() => planner.cacheOrder(list)).toThrow('the app ends');
		expect(() => planner.clusterOrder(list, new Float32Array(9))).toThrow('the app ends');
		expect(calls).toBe(1);
	});

	test('asks in each pass over the triangles of a large list, and not only between the passes', async () => {
		const steps = 4096;
		/** How often each question was asked, by its function and its place in the file. */
		const asked = new Map<string, Map<string, number>>();
		mock.module('../../levels/level-stop.js', () => ({
			STOP_STEPS: steps,
			checkStop: () => {
				const frames = (new Error().stack ?? '')
					.split('\n')
					.filter((line) => line.includes('pieces.js'));
				const place = /pieces\.js:\d+:\d+/.exec(frames[0] ?? '')?.[0] ?? '';
				const names = frames.map((line) => /at (\w+)/.exec(line)?.[1] ?? '');
				const name = names.find((one) => one !== '' && one !== 'anonymous') ?? '';
				const places = asked.get(name) ?? new Map<string, number>();
				asked.set(name, places.set(place, (places.get(place) ?? 0) + 1));
			},
		}));
		const { planPieces } = await import('../../levels/pieces.js');
		// A wavy ground, so its triangles face many ways.
		const cells = 160;
		const positions = new Float32Array((cells + 1) ** 2 * 3);
		for (let z = 0, p = 0; z <= cells; z++)
			for (let x = 0; x <= cells; x++, p += 3)
				positions.set([x, 8 * Math.sin(x / 5) * Math.cos(z / 7), z], p);
		const indices = new Uint32Array(cells * cells * 6);
		for (let z = 0, i = 0; z < cells; z++)
			for (let x = 0; x < cells; x++, i += 6) {
				const v = z * (cells + 1) + x;
				indices.set([v, v + cells + 1, v + 1, v + 1, v + cells + 1, v + cells + 2], i);
			}
		expect(planPieces(positions, indices, 16)?.counts.length).toBe(16);
		const pass = Math.ceil(indices.length / 3 / steps);
		const counts = (name: string) => [...(asked.get(name)?.values() ?? [])];
		expect(counts('triangleFacings')).toEqual([pass]);
		// The groups take their triangles in eight rounds and once more at the end.
		expect(counts('assign')).toEqual([9 * pass]);
		// The box of a split and the sort behind it, then the box of a piece and its reach.
		for (const name of ['splitBySpace', 'pieceBounds']) {
			expect(counts(name)).toHaveLength(2);
			for (const count of counts(name)) expect(count).toBeGreaterThanOrEqual(pass);
		}
	});
});
