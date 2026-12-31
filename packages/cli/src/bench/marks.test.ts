import { describe, expect, it } from 'bun:test';
import { markAttribute, PIPELINES_COUNT_ATTRIBUTE, START_MARKS } from './marks.js';
import {
	comparePipelines,
	countPipelines,
	listConditions,
	PIPELINE_COMMANDS,
	PIPELINE_KEY,
	readMarks,
	readStoredLists,
} from './start-run.js';

// The engine's page modules name the DOM's types, which the tool's type check lacks, so the test
// loads them by paths that the check does not follow.
const READINESS_MODULE = '../../../engine/src/page/readiness-marks.ts';
const engineMarks: { READINESS_MARKS: readonly string[]; PIPELINES_COUNT_ATTRIBUTE: string } =
	await import(READINESS_MODULE);
const PIPELINE_STORE_MODULE = '../../../engine/src/page/pipeline-store.ts';
const engineStore: {
	PipelineStore: new (
		sketchUrl: string,
		conditions: string,
		storage: Storage,
	) => { save(list: unknown): void };
	pipelineConditions(tier: string, bits: number, preset: string, format: string): string;
} = await import(PIPELINE_STORE_MODULE);

/** A page's localStorage, held in memory. */
function memoryStorage(): Storage {
	const items = new Map<string, string>();
	return {
		get length() {
			return items.size;
		},
		key: (index) => [...items.keys()][index] ?? null,
		getItem: (key) => items.get(key) ?? null,
		setItem: (key, value) => void items.set(key, value),
		removeItem: (key) => void items.delete(key),
		clear: () => items.clear(),
	};
}

describe('the readiness marks that bench start reads', () => {
	it("are the engine's own marks, in its order, on its attributes", () => {
		const marks: readonly string[] = START_MARKS;
		expect(marks).toEqual(
			engineMarks.READINESS_MARKS.filter((name) => name !== 'scene-built' && name !== 'settled'),
		);
		expect(PIPELINES_COUNT_ATTRIBUTE).toBe(engineMarks.PIPELINES_COUNT_ATTRIBUTE);
		expect(markAttribute('first-frame')).toBe('data-null3d-first-frame');
	});

	it('reads the times and the count of the canvas as the canvas gives them, and orders the marks by time', () => {
		const read = readMarks({
			'engine-start': '212.4',
			'core-ready': '640.1',
			'setup-start': '702.0',
			'decode-done': '1834.6',
			'setup-end': '1900.2',
			'upload-done': '2210.0',
			'textures-resident': '2210.0',
			'pipelines-ready': '2300.5',
			'first-frame': '2410.9',
			'pipelines-count': '23',
		});
		expect(read.marks).toEqual({
			'engine-start': 212.4,
			'core-ready': 640.1,
			'setup-start': 702,
			'decode-done': 1834.6,
			'setup-end': 1900.2,
			'pipelines-ready': 2300.5,
			'upload-done': 2210,
			'textures-resident': 2210,
			'first-frame': 2410.9,
		});
		// Two marks of one time keep the engine's order.
		expect(read.order).toEqual([
			'engine-start',
			'core-ready',
			'setup-start',
			'decode-done',
			'setup-end',
			'upload-done',
			'textures-resident',
			'pipelines-ready',
			'first-frame',
		]);
		expect(read.missing).toEqual([]);
		expect(read.pipelines).toBe(23);
	});

	it('lists the marks that a start did not reach, and gives no count without one', () => {
		const read = readMarks({ 'engine-start': '10.0', 'core-ready': 'soon' });
		expect(read.marks).toEqual({ 'engine-start': 10 });
		expect(read.missing).toEqual(START_MARKS.slice(1));
		expect(read.pipelines).toBeNull();
		expect(readMarks({ 'pipelines-count': '' }).pipelines).toBeNull();
	});
});

describe("the engine's stored pipeline list", () => {
	it("takes the engine's ops for each create command", () => {
		const commands: Record<'render' | 'compute', { op: number }> = PIPELINE_COMMANDS;
		expect(commands.render).toEqual({ op: 7 });
		expect(commands.compute).toEqual({ op: 8 });
	});

	it('counts render and compute pipelines, up to a command it does not know', () => {
		const render = { op: 7, template: 1, operands: [] };
		const compute = { op: 8, template: 1, operands: [] };
		expect(countPipelines({ commands: [render, compute, render] })).toEqual({
			render: 2,
			compute: 1,
		});
		expect(countPipelines({ commands: [render, { op: 99 }, compute] })).toEqual({
			render: 1,
			compute: 0,
		});
		expect(countPipelines({ commands: [] })).toEqual({ render: 0, compute: 0 });
		expect(countPipelines(null)).toEqual({ render: 0, compute: 0 });
	});

	it('reads the list that the engine stores, under its key, with its GPU path and preset', () => {
		const storage = memoryStorage();
		storage.setItem('other', '1');
		const conditions = engineStore.pipelineConditions('webgpu', 3, 'low', 'bgra8unorm');
		new engineStore.PipelineStore('https://x.test/sketch.js', conditions, storage).save({
			commands: [
				{ op: 7, template: 1, operands: [0, 1, 2, 1, 0, 3, 0, 0] },
				{ op: 7, template: 2, operands: [0, 1, 2, 1, 0, 3, 0, 0] },
				{ op: 8, template: 1, operands: [0] },
			],
		});
		const lists = readStoredLists(storage, PIPELINE_KEY);
		expect(lists.map(({ key }) => key)).toEqual([`${PIPELINE_KEY}https://x.test/sketch.js`]);
		expect(countPipelines(lists[0]?.list ?? null)).toEqual({ render: 2, compute: 1 });
		expect(listConditions(lists[0]?.conditions ?? null)).toEqual({ tier: 'webgpu', preset: 'low' });
		expect(listConditions('not json')).toBeNull();
		storage.setItem(`${PIPELINE_KEY}broken`, '{');
		expect(readStoredLists(storage, PIPELINE_KEY)[1]).toEqual({
			key: `${PIPELINE_KEY}broken`,
			conditions: null,
			list: null,
		});
	});

	it("compares the canvas's count with the stored list that matches it, or the largest", () => {
		const list = (render: number, compute: number) => ({ render, compute });
		expect(comparePipelines(12, [list(11, 1)])).toEqual({
			listedPipelines: 12,
			pipelinesAgree: true,
		});
		expect(comparePipelines(0, [list(11, 1)])).toEqual({
			listedPipelines: 12,
			pipelinesAgree: false,
		});
		expect(comparePipelines(4, [list(9, 1), list(3, 1)])).toEqual({
			listedPipelines: 4,
			pipelinesAgree: true,
		});
		expect(comparePipelines(null, [list(3, 0)])).toEqual({
			listedPipelines: 3,
			pipelinesAgree: null,
		});
		expect(comparePipelines(7, [])).toEqual({ listedPipelines: null, pipelinesAgree: null });
	});
});
