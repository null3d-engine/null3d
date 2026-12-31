import { describe, expect, it } from 'bun:test';
import { OP_CREATE_COMPUTE_PIPELINE, OP_CREATE_RENDER_PIPELINE } from '../generated/gpu';
import {
	isPipelineList,
	lateCodeOf,
	type PipelineList,
	PipelineListing,
} from '../gpu/early-builds';
import { controlViews, createControlBuffer, Slot } from '../shared/control';
import {
	BuildOrderNote,
	BuildStallNote,
	PipelineStore,
	parsePipelineListFile,
	pipelineConditions,
	STALL_HOLD_MS,
	shippedConditions,
	shippedPipelineList,
} from './pipeline-store';

const SKETCH = 'https://example.com/sketch.js';
const RENDER = OP_CREATE_RENDER_PIPELINE;
const COMPUTE = OP_CREATE_COMPUTE_PIPELINE;
const LIST: PipelineList = {
	commands: [
		{ op: RENDER, template: 3, operands: [5, 1, 2, 1, 0, 3, 0, 0] },
		{ op: COMPUTE, template: { key: 'material-key', place: 1 }, operands: [6] },
	],
};

/** A localStorage stand-in that keeps its items in a map, or refuses every call when `blocked`. */
function memoryStorage(blocked = false) {
	const items = new Map<string, string>();
	const refuse = () => {
		throw new Error('SecurityError');
	};
	const storage = {
		getItem: (key: string) => (blocked ? refuse() : (items.get(key) ?? null)),
		setItem: (key: string, value: string) => (blocked ? refuse() : void items.set(key, value)),
		removeItem: (key: string) => (blocked ? refuse() : void items.delete(key)),
	};
	return { items, storage: storage as unknown as Storage };
}

const CONDITIONS = pipelineConditions('webgpu', 0, 'medium', 'bgra8unorm');

describe('the stored pipeline list', () => {
	it('gives back the list that a start with the same conditions stored, keys and all', () => {
		const { storage } = memoryStorage();
		new PipelineStore(SKETCH, CONDITIONS, storage).save(LIST);
		expect(new PipelineStore(SKETCH, CONDITIONS, storage).read()).toEqual(LIST);
	});

	it('keeps the list of a start whose shaders took code on first use, and its mark', () => {
		const listing = new PipelineListing();
		listing.add(COMPUTE, Uint32Array.of(1, 4, 6), 0);
		const list = listing.take(5)?.list as PipelineList;
		const { storage } = memoryStorage();
		const store = new PipelineStore(SKETCH, CONDITIONS, storage);
		store.save(list);
		const read = store.read();
		expect(read).toEqual(list);
		expect(lateCodeOf(read)).toBe(5);
	});

	it('applies to the same sketch only', () => {
		const { storage } = memoryStorage();
		new PipelineStore(SKETCH, CONDITIONS, storage).save(LIST);
		expect(new PipelineStore(`${SKETCH}?other`, CONDITIONS, storage).read()).toBeUndefined();
	});

	it('applies to a start on the same path, shader bits, preset and canvas format only', () => {
		const { storage } = memoryStorage();
		new PipelineStore(SKETCH, CONDITIONS, storage).save(LIST);
		for (const conditions of [
			pipelineConditions('webgpu-compat', 0, 'medium', 'bgra8unorm'),
			pipelineConditions('webgpu', 1, 'medium', 'bgra8unorm'),
			pipelineConditions('webgpu', 0, 'low', 'bgra8unorm'),
			pipelineConditions('webgpu', 0, 'medium', 'rgba8unorm'),
		])
			expect(new PipelineStore(SKETCH, conditions, storage).read()).toBeUndefined();
	});

	it('reads a missing, stale, broken or old-shaped list as none', () => {
		const { items, storage } = memoryStorage();
		const store = new PipelineStore(SKETCH, CONDITIONS, storage);
		expect(store.read()).toBeUndefined();
		items.set(
			`null3d.pipelines:${SKETCH}`,
			JSON.stringify({
				conditions: pipelineConditions('webgl2', 0, 'medium', 'bgra8unorm'),
				list: LIST,
			}),
		);
		expect(store.read()).toBeUndefined();
		for (const text of [
			'not json',
			'null',
			'{"conditions":1}',
			JSON.stringify({ conditions: CONDITIONS, list: [RENDER, 3, 5] }),
			JSON.stringify({ conditions: CONDITIONS, list: { commands: [{ op: RENDER }] } }),
		]) {
			items.set(`null3d.pipelines:${SKETCH}`, text);
			expect(store.read()).toBeUndefined();
		}
	});

	it('reads storage that refuses as empty, and stores nothing there', () => {
		const blocked = memoryStorage(true);
		const refused = new PipelineStore(SKETCH, CONDITIONS, blocked.storage);
		refused.save(LIST);
		expect(refused.read()).toBeUndefined();
	});

	it('takes whole commands of named templates only', () => {
		expect(isPipelineList(LIST)).toBe(true);
		expect(isPipelineList({ commands: [] })).toBe(true);
		expect(isPipelineList([RENDER, 3, 5])).toBe(false);
		expect(isPipelineList({ commands: [{ op: COMPUTE, template: 4 }] })).toBe(false);
		expect(isPipelineList({ commands: [{ op: COMPUTE, template: 4, operands: [-1] }] })).toBe(
			false,
		);
		expect(isPipelineList({ commands: [{ op: 0, template: 4, operands: [6] }] })).toBe(false);
		expect(isPipelineList({ commands: [LIST.commands[1]], lateCode: 256 })).toBe(false);
	});
});

describe('the shipped pipeline list file', () => {
	const conditions = shippedConditions('webgl2', 1, 'high');
	const other: PipelineList = { commands: [{ op: COMPUTE, template: 9, operands: [1] }] };
	const file = (entries: readonly object[], version: unknown = 1) =>
		parsePipelineListFile(JSON.stringify({ version, lists: entries }));

	it("gives each sketch its own list alone, and a sketch without one none of another's", () => {
		const lists = file([
			{ sketch: '0123abcd', conditions, list: LIST },
			{ sketch: '4567cdef', conditions, list: other },
		]);
		expect(shippedPipelineList('0123abcd', conditions, lists)).toEqual(LIST);
		expect(shippedPipelineList('4567cdef', conditions, lists)).toEqual(other);
		expect(shippedPipelineList('89ab0123', conditions, lists)).toBeUndefined();
		expect(shippedPipelineList(undefined, conditions, lists)).toBeUndefined();
	});

	it('applies on the same GPU path, shader bits and preset', () => {
		const lists = file([{ sketch: '0123abcd', conditions, list: LIST }]);
		for (const start of [
			shippedConditions('webgpu', 1, 'high'),
			shippedConditions('webgl2', 0, 'high'),
			shippedConditions('webgl2', 1, 'low'),
		])
			expect(shippedPipelineList('0123abcd', start, lists)).toBeUndefined();
	});

	it('leaves a broken entry or file out', () => {
		const whole = { sketch: '0123abcd', conditions, list: LIST };
		const lists = file([
			{ ...whole, sketch: 'broken', list: { commands: [{ op: 1 }] } },
			{ conditions, list: LIST },
			null as unknown as object,
			whole,
		]);
		expect(lists.size).toBe(1);
		expect(shippedPipelineList('0123abcd', conditions, lists)).toEqual(LIST);
		expect(parsePipelineListFile('not json').size).toBe(0);
		expect(parsePipelineListFile('null').size).toBe(0);
		for (const version of [null, 0, 2]) expect(file([whole], version).size).toBe(0);
	});

	it('gives none in a build that shipped no file', () => {
		expect(shippedPipelineList('0123abcd', conditions)).toBeUndefined();
	});
});

describe('BuildOrderNote', () => {
	/** One visit that reads the note, finds `found` and stores it. Returns what the note gave. */
	const visit = (storage: Storage, found: number, facts = 'Safari 27') => {
		const { slots } = controlViews(createControlBuffer(false));
		const note = new BuildOrderNote(facts, storage);
		note.start(slots);
		const given = Atomics.load(slots, Slot.BuildOrder);
		if (found !== 0) Atomics.store(slots, Slot.BuildOrder, found);
		note.follow(slots);
		return given;
	};

	it('tells the next start of builds one after another, until the browser changes or they end out of order', () => {
		const { items, storage } = memoryStorage();
		expect(visit(storage, 0)).toBe(0);
		expect(items.size).toBe(0);
		expect(visit(storage, 1)).toBe(0);
		expect(visit(storage, 0, 'Safari 28')).toBe(0);
		expect(visit(storage, 0)).toBe(1);
		expect(visit(storage, 2)).toBe(1);
		expect(items.size).toBe(0);
		expect(visit(storage, 0)).toBe(0);
	});

	it('counts storage that refuses as holding no note', () => {
		expect(visit(memoryStorage(true).storage, 1)).toBe(0);
	});
});

describe('BuildStallNote', () => {
	const DAY_MS = 24 * 60 * 60 * 1000;
	const SAFARI = JSON.stringify(['1.0.0', 'Safari 18']);

	/**
	 * One visit with the note at the page's time `now`: `stalls` frames stall while its builds ahead
	 * run, or a list gives the stalls of each pass in turn, and `ended` says that the last pass ended.
	 * Returns whether the visit's start was marked to build none ahead.
	 */
	const visit = (
		storage: Storage,
		stalls: number | readonly number[],
		ended = true,
		facts = SAFARI,
		now = 0,
	) => {
		const { slots } = controlViews(createControlBuffer(false));
		const note = new BuildStallNote(SKETCH, facts, storage, () => now);
		note.start(slots);
		const skipped = Atomics.load(slots, Slot.BuildsAheadStall) !== 0;
		if (skipped) return true;
		const passes = typeof stalls === 'number' ? [stalls] : stalls;
		passes.forEach((pass, i) => {
			Atomics.store(slots, Slot.BuildingAhead, 1);
			note.follow(slots);
			for (let k = 0; k < pass; k++) {
				Atomics.add(slots, Slot.BuildsAheadStall, 1);
				note.follow(slots);
			}
			if (ended || i < passes.length - 1) Atomics.store(slots, Slot.BuildingAhead, 2);
			note.follow(slots);
		});
		return false;
	};

	it("stores no note for one stall, as a Chrome start's long pause gives, and a clean start clears it", () => {
		const { items, storage } = memoryStorage();
		expect(visit(storage, 1)).toBe(false);
		// The next start builds ahead again, and its builds end with no stall.
		expect(visit(storage, 0)).toBe(false);
		expect(items.size).toBe(0);
		expect(visit(storage, 1)).toBe(false);
		expect(visit(storage, 0)).toBe(false);
	});

	it("skips the builds ahead after a stall in each of two starts, or two in one, as WebKit's give", () => {
		const twice = memoryStorage();
		expect(visit(twice.storage, 1)).toBe(false);
		expect(visit(twice.storage, 1)).toBe(false);
		expect(visit(twice.storage, 0)).toBe(true);
		const inOne = memoryStorage();
		expect(visit(inOne.storage, 3)).toBe(false);
		expect(visit(inOne.storage, 0)).toBe(true);
		// Another sketch measures its own builds.
		const { slots } = controlViews(createControlBuffer(false));
		new BuildStallNote(`${SKETCH}?other`, SAFARI, inOne.storage).start(slots);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(0);
	});

	it('stores the note at once for a stall that the probe before the first frame found', () => {
		const { storage } = memoryStorage();
		const { slots } = controlViews(createControlBuffer(false));
		const note = new BuildStallNote(SKETCH, SAFARI, storage);
		note.start(slots);
		// The probe found one stall while the first frame waited, before any build ahead began.
		Atomics.store(slots, Slot.StallProbe, 2);
		Atomics.store(slots, Slot.BuildsAheadStall, 1);
		note.follow(slots);
		expect(visit(storage, 0)).toBe(true);
		// The in-play rule still needs two stalls without the probe's.
		const play = memoryStorage();
		expect(visit(play.storage, 1)).toBe(false);
	});

	it('forgets the note for a new browser, which may build without a stall', () => {
		const { items, storage } = memoryStorage();
		visit(storage, 2);
		expect(visit(storage, 0, true, JSON.stringify(['1.0.0', 'Safari 19']))).toBe(false);
		expect(items.size).toBe(0);
		expect(visit(storage, 0)).toBe(false);
	});

	it('tries the builds ahead again in the start after one that built none, and a clean pass clears the note', () => {
		const { items, storage } = memoryStorage();
		expect(visit(storage, 2)).toBe(false);
		expect(visit(storage, 0)).toBe(true);
		// The browser kept the shaders that the first start compiled, so this pass ends clean.
		expect(visit(storage, 0)).toBe(false);
		expect(items.size).toBe(0);
		expect(visit(storage, 0)).toBe(false);
	});

	it("counts a stall in a later pass of the try after its first pass ended clean, as any start's", () => {
		const { storage } = memoryStorage();
		visit(storage, 2);
		visit(storage, 0);
		// The first pass clears the note; a later one, as when the named work arrives, stalls twice.
		expect(visit(storage, [0, 2])).toBe(false);
		expect(visit(storage, 0)).toBe(true);
	});

	it('holds the note for its whole time once the try stalls too, with no further try', () => {
		const { storage } = memoryStorage();
		visit(storage, 2);
		visit(storage, 0);
		expect(visit(storage, 1, true, SAFARI, 1000)).toBe(false);
		for (const day of [0, 1, 15, 29])
			expect(visit(storage, 0, true, SAFARI, 1000 + day * DAY_MS)).toBe(true);
		expect(visit(storage, 0, true, SAFARI, 1000 + STALL_HOLD_MS - 1)).toBe(true);
	});

	it('tries once more after the hold lapses, and holds again where that try stalls', () => {
		const { items, storage } = memoryStorage();
		visit(storage, 2);
		visit(storage, 0);
		visit(storage, 1);
		const lapsed = STALL_HOLD_MS + DAY_MS;
		expect(visit(storage, 1, true, SAFARI, lapsed)).toBe(false);
		expect(visit(storage, 0, true, SAFARI, lapsed + DAY_MS)).toBe(true);
		expect(visit(storage, 0, true, SAFARI, lapsed + STALL_HOLD_MS)).toBe(false);
		expect(items.size).toBe(0);
	});

	it('counts storage that refuses as holding no note', () => {
		const { storage } = memoryStorage(true);
		expect(visit(storage, 2)).toBe(false);
		expect(visit(storage, 0)).toBe(false);
	});
});
