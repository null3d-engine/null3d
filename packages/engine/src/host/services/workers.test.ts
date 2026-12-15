import { afterEach, describe, expect, test } from 'bun:test';
import { sketchWorker } from './sketch-worker.ts';
import {
	gltfWorker,
	jobWorker,
	panoramaWorker,
	probeWorker,
	renderWorker,
	taskWorker,
} from './workers.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_WORKER = GLOBALS.Worker;

class StubWorker {
	constructor(
		readonly url: URL,
		readonly options: { type?: string; name?: string },
	) {}
}

afterEach(() => {
	if (PREVIOUS_WORKER === undefined) Reflect.deleteProperty(GLOBALS, 'Worker');
	else GLOBALS.Worker = PREVIOUS_WORKER;
});

describe('worker host service', () => {
	test('constructs each engine worker with its literal script and options', () => {
		GLOBALS.Worker = StubWorker;
		const cases: [() => Worker, string, string][] = [
			[() => jobWorker('null3d-job-2'), '/workers/job-worker.ts', 'null3d-job-2'],
			[gltfWorker, '/workers/gltf-worker.ts', 'null3d-gltf'],
			[panoramaWorker, '/workers/panorama-worker.ts', 'null3d-panorama'],
			[taskWorker, '/workers/task-worker.ts', 'null3d-tasks'],
			[sketchWorker, '/workers/sketch-worker.ts', 'null3d-sketch'],
			[renderWorker, '/workers/render-worker.ts', 'null3d-render'],
			[probeWorker, '/workers/probe-worker.ts', 'null3d-probe'],
		];
		for (const [make, suffix, name] of cases) {
			const worker = make() as unknown as StubWorker;
			expect(worker.url.pathname).toEndWith(suffix);
			expect(worker.options).toEqual({ type: 'module', name });
		}
	});
});
