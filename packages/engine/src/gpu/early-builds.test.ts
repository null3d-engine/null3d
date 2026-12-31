import { describe, expect, it } from 'bun:test';
import {
	OP_CREATE_COMPUTE_PIPELINE,
	OP_CREATE_RENDER_PIPELINE,
	TEMPLATE_CUSTOM_FIRST,
} from '../generated/gpu';
import {
	EarlyBuilds,
	isPipelineList,
	type ListedCommand,
	type ListedTemplate,
	lateCodeOf,
	operandsAfterId,
	PIPELINE_LIST_LIMIT,
	type PipelineList,
	PipelineListing,
} from './early-builds';

const RENDER = OP_CREATE_RENDER_PIPELINE;
const COMPUTE = OP_CREATE_COMPUTE_PIPELINE;

/** A create command's operands with its id first, as a draw list holds them. */
const command = (id: number, template: number, ...operands: number[]) =>
	Uint32Array.of(id, template, ...operands);

/** A render pipeline's eight operands after its template. */
const renderOperands = (permutation: number, flags = 0) => [permutation, 1, 2, 1, flags, 3, 0, 0];

/** A render command of a pipeline list. */
const render = (template: ListedTemplate, permutation = 5, flags = 0): ListedCommand => ({
	op: RENDER,
	template,
	operands: renderOperands(permutation, flags),
});

/** A compute command of a pipeline list. */
const compute = (template: ListedTemplate, permutation = 6): ListedCommand => ({
	op: COMPUTE,
	template,
	operands: [permutation],
});

/** A pipeline list of `commands`. */
const pipelineList = (...commands: ListedCommand[]): PipelineList => ({ commands });

/** Waits for the promise callbacks that resolved builds run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the pipeline listing', () => {
	it('lists each command as its op, its template and its operands after the template', () => {
		const listing = new PipelineListing();
		listing.add(RENDER, command(7, 3, ...renderOperands(5)), 0);
		listing.add(COMPUTE, command(9, 4, 6), 0);
		const listed = listing.take();
		expect(listed?.pipelines).toBe(2);
		expect(listed?.list).toEqual(pipelineList(render(3, 5), compute(4, 6)));
	});

	it('names custom templates by their content key and place, and engine templates by number', () => {
		const listing = new PipelineListing();
		listing.add(RENDER, command(1, 3, ...renderOperands(5)), 0);
		listing.add(COMPUTE, command(2, TEMPLATE_CUSTOM_FIRST, 6), 0);
		const listed = listing.take(0, (template) =>
			template === TEMPLATE_CUSTOM_FIRST ? { key: 'material-key', place: 1 } : template,
		);
		expect(listed?.list).toEqual(
			pipelineList(render(3, 5), compute({ key: 'material-key', place: 1 }, 6)),
		);
	});

	it('marks the code on first use apart from a permutation of the same value', () => {
		const listed = (permutation: number, lateCode?: number) => {
			const listing = new PipelineListing();
			listing.add(COMPUTE, command(9, 4, permutation), 0);
			return listing.take(lateCode)?.list as PipelineList;
		};
		expect(lateCodeOf(listed(6, 1))).toBe(1);
		expect(lateCodeOf(listed(0xff, 0x7f))).toBe(0x7f);
		expect(lateCodeOf(listed(6))).toBe(0);
		expect(lateCodeOf(listed(6, 0))).toBe(0);
		expect(lateCodeOf(listed(0xff01))).toBe(0);
		expect(listed(0xff, 0x7f)?.commands[0]?.operands).toEqual([0xff]);
	});

	it('reads operands at the command place in a longer list', () => {
		const listing = new PipelineListing();
		const words = Uint32Array.of(0xff, 0xff, 12, 8, ...renderOperands(1));
		listing.add(RENDER, words, 2);
		expect(listing.take()?.list).toEqual(pipelineList(render(8, 1)));
	});

	it('gives its list once, and no list for frames that created no pipeline', () => {
		const listing = new PipelineListing();
		expect(listing.take()).toEqual({ pipelines: 0, list: undefined });
		const after = new PipelineListing();
		after.add(COMPUTE, command(1, 2, 3), 0);
		expect(after.take()?.list).toBeDefined();
		after.add(COMPUTE, command(1, 2, 3), 0);
		expect(after.take()).toBeUndefined();
	});

	it('lists and counts commands of equal operands once', () => {
		const listing = new PipelineListing();
		listing.add(COMPUTE, command(1, 4, 6), 0);
		listing.add(COMPUTE, command(2, 4, 6), 0);
		expect(listing.take()).toEqual({ pipelines: 1, list: pipelineList(compute(4, 6)) });
	});

	it('stops its list at its limit, and counts the pipelines past it', () => {
		const listing = new PipelineListing();
		for (let k = 0; k < PIPELINE_LIST_LIMIT + 10; k++) listing.add(COMPUTE, command(k, k, 0), 0);
		const listed = listing.take();
		expect(listed?.list?.commands.length).toBe(PIPELINE_LIST_LIMIT);
		expect(listed?.pipelines).toBe(PIPELINE_LIST_LIMIT + 10);
		expect(operandsAfterId(COMPUTE)).toBe(2);
	});

	it('leaves out a custom command whose template cannot be named', () => {
		const listing = new PipelineListing();
		listing.add(RENDER, command(1, 3, ...renderOperands(5)), 0);
		listing.add(COMPUTE, command(2, TEMPLATE_CUSTOM_FIRST, 6), 0);
		expect(
			listing.take(0, (template) => (template === TEMPLATE_CUSTOM_FIRST ? undefined : template))
				?.list,
		).toEqual(pipelineList(render(3, 5)));
	});
});

describe('the pipeline list format', () => {
	it('accepts whole commands of named templates, and rejects anything else', () => {
		const list = pipelineList(render(3, 5), compute({ key: 'a', place: 1 }, 6));
		expect(isPipelineList(list)).toBe(true);
		expect(isPipelineList({ ...list, lateCode: 5 })).toBe(true);
		expect(isPipelineList({ ...list, lateCode: 256 })).toBe(false);
		expect(isPipelineList({ commands: [{ ...render(3), operands: [5] }] })).toBe(false);
		expect(isPipelineList({ commands: [{ ...render(3), template: { key: '', place: 0 } }] })).toBe(
			false,
		);
		expect(
			isPipelineList({ commands: [{ ...render(3), template: { key: 'a', place: 1.5 } }] }),
		).toBe(false);
		expect(
			isPipelineList({ commands: [{ ...render(3), operands: [5, 1, 2, 1, 0, 3, 0, -1] }] }),
		).toBe(false);
		expect(isPipelineList({ commands: [render(3), { op: 99 }] })).toBe(false);
		expect(isPipelineList([RENDER, ...renderOperands(5)])).toBe(false);
		expect(
			isPipelineList({
				commands: Array.from({ length: PIPELINE_LIST_LIMIT + 1 }, (_, k) => compute(k)),
			}),
		).toBe(false);
		expect(isPipelineList({ commands: [compute(4, 6), { op: 99 }] })).toBe(false);
	});
});

describe('the early builds', () => {
	const list = pipelineList(render(3, 5), compute(4, 6));

	it('starts each listed build with its operands after a zero id', async () => {
		const started: number[][] = [];
		const builds = new EarlyBuilds<string>(list, (op, operands) => {
			started.push([op, ...operands]);
			return Promise.resolve(`pipeline ${op}`);
		});
		expect(started).toEqual([
			[RENDER, 0, 3, ...renderOperands(5)],
			[COMPUTE, 0, 4, 6],
		]);
		expect(builds.startedCount).toBe(2);
		await settle();
		const renderBuild = builds.take(RENDER, command(11, 3, ...renderOperands(5)), 0);
		expect(renderBuild?.pipeline).toBe(`pipeline ${RENDER}`);
		// A build leaves the list when a command takes it.
		expect(builds.take(RENDER, command(12, 3, ...renderOperands(5)), 0)).toBeUndefined();
		builds.stop();
	});

	it('gives a command a build that is still running, which resolves to its pipeline', async () => {
		let finish: (pipeline: string) => void = () => {};
		const builds = new EarlyBuilds<string>(
			pipelineList(compute(4, 6)),
			() => new Promise((resolve) => (finish = resolve)),
		);
		const taken = builds.take(COMPUTE, command(2, 4, 6), 0);
		expect(taken?.pipeline).toBeUndefined();
		finish('late');
		expect(await taken?.done).toBe('late');
	});

	it('leaves no build for a command whose listed build failed, so the command meets the error', async () => {
		const builds = new EarlyBuilds<string>(pipelineList(compute(4, 6)), () =>
			Promise.reject(new Error('no such shader')),
		);
		await settle();
		expect(builds.take(COMPUTE, command(2, 4, 6), 0)).toBeUndefined();
	});

	it('takes no build for a command with other operands', async () => {
		const builds = new EarlyBuilds<string>(list, () => Promise.resolve('built'));
		await settle();
		expect(builds.take(RENDER, command(1, 3, ...renderOperands(6)), 0)).toBeUndefined();
		expect(builds.take(COMPUTE, command(1, 4, 7), 0)).toBeUndefined();
		builds.stop();
	});

	it('starts a build whose shader arrives later, and none whose command came first', async () => {
		let ready = false;
		const starts: number[] = [];
		const builds = new EarlyBuilds<string>(list, (op) => {
			if (!ready) return undefined;
			starts.push(op);
			return Promise.resolve('built');
		});
		expect(starts).toEqual([]);
		// The compute command comes before its shader: it builds its own pipeline.
		expect(builds.take(COMPUTE, command(3, 4, 6), 0)).toBeUndefined();
		ready = true;
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(starts).toEqual([RENDER]);
		builds.stop();
	});

	it('drops a listed build that cannot build here, without trying again', async () => {
		let calls = 0;
		const builds = new EarlyBuilds<string>(pipelineList(compute(4, 6)), () => {
			calls++;
			throw new Error('unknown template');
		});
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(calls).toBe(1);
		expect(builds.startedCount).toBe(0);
	});

	it('builds a pipeline that a list names twice once', () => {
		let starts = 0;
		new EarlyBuilds<string>(pipelineList(compute(4, 6), compute(4, 6)), () => {
			starts++;
			return Promise.resolve('built');
		});
		expect(starts).toBe(1);
	});

	it('waits for a keyed template to arrive, then starts it and matches its command', async () => {
		const starts: number[] = [];
		const templates = new Map<string, number>();
		const builds = new EarlyBuilds<string>(
			pipelineList(render({ key: 'a', place: 0 }, 5), compute({ key: 'a', place: 1 }, 6)),
			(op, operands) => {
				starts.push(operands[1] as number);
				return Promise.resolve(`${op} ${operands[1]}`);
			},
			(name) => templates.get(`${name.key}/${name.place}`),
		);
		expect(starts).toEqual([]);
		// The menu's material finishes loading, and its shader takes the first custom template.
		templates.set('a/0', TEMPLATE_CUSTOM_FIRST);
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(starts).toEqual([TEMPLATE_CUSTOM_FIRST]);
		await settle();
		const taken = builds.take(RENDER, command(1, TEMPLATE_CUSTOM_FIRST, ...renderOperands(5)), 0);
		expect(taken?.pipeline).toBe(`${RENDER} ${TEMPLATE_CUSTOM_FIRST}`);
		// Its second template is still waiting.
		templates.set('a/1', TEMPLATE_CUSTOM_FIRST + 1);
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(starts).toEqual([TEMPLATE_CUSTOM_FIRST, TEMPLATE_CUSTOM_FIRST + 1]);
		builds.stop();
	});

	it('matches a keyed list when two materials load in the other order, where numbers would not', async () => {
		// Start one gave material a the first custom template and material b the next.
		const first = new Map([
			['a', TEMPLATE_CUSTOM_FIRST],
			['b', TEMPLATE_CUSTOM_FIRST + 1],
		]);
		// Start two loads b first, so b takes the first and a the next.
		const second = new Map([
			['b', TEMPLATE_CUSTOM_FIRST],
			['a', TEMPLATE_CUSTOM_FIRST + 1],
		]);
		const keyed = pipelineList(
			render({ key: 'a', place: 0 }, 5),
			render({ key: 'b', place: 0 }, 6),
		);
		const buildFor = (templates: Map<string, number>) =>
			new EarlyBuilds<string>(
				keyed,
				(op, operands) => Promise.resolve(`${op} ${operands[1]}`),
				(name) => templates.get(name.key),
			);
		const keyedSecond = buildFor(second);
		await settle();
		const a = keyedSecond.take(
			RENDER,
			command(1, second.get('a') as number, ...renderOperands(5)),
			0,
		);
		const b = keyedSecond.take(
			RENDER,
			command(2, second.get('b') as number, ...renderOperands(6)),
			0,
		);
		expect([a?.pipeline, b?.pipeline]).toEqual([
			`${RENDER} ${TEMPLATE_CUSTOM_FIRST + 1}`,
			`${RENDER} ${TEMPLATE_CUSTOM_FIRST}`,
		]);
		keyedSecond.stop();
		// A list of the first start's numbers names the next template for a and the first for b. In
		// the swapped start neither command takes its build, so both would build again.
		const numbered = pipelineList(
			render(first.get('a') as number, 5),
			render(first.get('b') as number, 6),
		);
		const numberedSecond = new EarlyBuilds<string>(numbered, (op, operands) =>
			Promise.resolve(`${op} ${operands[1]}`),
		);
		await settle();
		expect(
			numberedSecond.take(RENDER, command(1, second.get('a') as number, ...renderOperands(5)), 0),
		).toBeUndefined();
		expect(
			numberedSecond.take(RENDER, command(2, second.get('b') as number, ...renderOperands(6)), 0),
		).toBeUndefined();
		numberedSecond.stop();
	});

	it('stops waiting, and forgets the builds that no command took', async () => {
		let starts = 0;
		const builds = new EarlyBuilds<string>(list, (op) => {
			if (op === RENDER) return undefined;
			starts++;
			return Promise.resolve('built');
		});
		builds.stop();
		expect(builds.take(COMPUTE, command(1, 4, 6), 0)).toBeUndefined();
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(starts).toBe(1);
	});

	it('does not start a stale keyed list whose template never arrives', async () => {
		let starts = 0;
		const builds = new EarlyBuilds<string>(
			pipelineList(render({ key: 'gone', place: 0 }, 5)),
			() => {
				starts++;
				return Promise.resolve('built');
			},
			() => undefined,
		);
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(starts).toBe(0);
		expect(
			builds.take(RENDER, command(1, TEMPLATE_CUSTOM_FIRST, ...renderOperands(5)), 0),
		).toBeUndefined();
		builds.stop();
	});
});
