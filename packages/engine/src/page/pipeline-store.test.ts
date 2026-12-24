import { describe, expect, it } from 'bun:test';
import { OP_CREATE_COMPUTE_PIPELINE, OP_CREATE_RENDER_PIPELINE } from '../generated/gpu';
import { controlViews, createControlBuffer, Slot } from '../shared/control';
import {
	BuildStallNote,
	isPipelineList,
	PipelineStore,
	pipelineConditions,
} from './pipeline-store';

const SKETCH = 'https://example.com/sketch.js';
const LIST = Uint32Array.of(
	OP_CREATE_RENDER_PIPELINE,
	3,
	5,
	1,
	2,
	1,
	0,
	3,
	0,
	0,
	OP_CREATE_COMPUTE_PIPELINE,
	4,
	6,
);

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
	it('gives back the list that a start with the same conditions stored', () => {
		const { storage } = memoryStorage();
		new PipelineStore(SKETCH, CONDITIONS, storage).save(LIST);
		expect(Array.from(new PipelineStore(SKETCH, CONDITIONS, storage).read() ?? [])).toEqual(
			Array.from(LIST),
		);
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

	it('reads storage that refuses or holds other text as empty, and stores nothing there', () => {
		const blocked = memoryStorage(true);
		const refused = new PipelineStore(SKETCH, CONDITIONS, blocked.storage);
		refused.save(LIST);
		expect(refused.read()).toBeUndefined();
		const { items, storage } = memoryStorage();
		const store = new PipelineStore(SKETCH, CONDITIONS, storage);
		for (const text of [
			'not json',
			'null',
			'{"conditions":1}',
			JSON.stringify({ conditions: CONDITIONS, list: [1, 2] }),
		]) {
			items.set(`null3d.pipelines:${SKETCH}`, text);
			expect(store.read()).toBeUndefined();
		}
	});

	it('takes whole create commands of whole numbers only', () => {
		expect(isPipelineList(Array.from(LIST))).toBe(true);
		expect(isPipelineList([])).toBe(false);
		expect(isPipelineList([OP_CREATE_COMPUTE_PIPELINE, 4])).toBe(false);
		expect(isPipelineList([OP_CREATE_COMPUTE_PIPELINE, 4, 1.5])).toBe(false);
		expect(isPipelineList([OP_CREATE_COMPUTE_PIPELINE, 4, -1])).toBe(false);
		expect(isPipelineList([0, 4, 6])).toBe(false);
	});
});

describe('BuildStallNote', () => {
	const SAFARI = JSON.stringify(['1.0.0', 'Safari 18']);
	it('skips the builds ahead of a later start with the same engine and browser', () => {
		const { storage } = memoryStorage();
		expect(new BuildStallNote(SKETCH, SAFARI, storage).read()).toBe(false);
		new BuildStallNote(SKETCH, SAFARI, storage).save();
		expect(new BuildStallNote(SKETCH, SAFARI, storage).read()).toBe(true);
		// Another sketch measures its own builds.
		expect(new BuildStallNote(`${SKETCH}?other`, SAFARI, storage).read()).toBe(false);
	});

	it("marks the next visit's stall at its start, and stores a stall that a start measured once", () => {
		const { items, storage } = memoryStorage();
		const visit = () => {
			const { slots } = controlViews(createControlBuffer(false));
			const note = new BuildStallNote(SKETCH, SAFARI, storage);
			note.start(slots);
			return { slots, note };
		};
		const first = visit();
		expect(Atomics.load(first.slots, Slot.BuildsAheadStall)).toBe(0);
		first.note.follow(first.slots);
		expect(items.size).toBe(0);
		Atomics.store(first.slots, Slot.BuildsAheadStall, 1);
		first.note.follow(first.slots);
		expect(items.size).toBe(1);
		// The next visit builds nothing ahead from its start.
		expect(Atomics.load(visit().slots, Slot.BuildsAheadStall)).toBe(1);
		// A new browser measures again.
		const { slots } = controlViews(createControlBuffer(false));
		new BuildStallNote(SKETCH, JSON.stringify(['1.0.0', 'Safari 19']), storage).start(slots);
		expect(Atomics.load(slots, Slot.BuildsAheadStall)).toBe(0);
	});

	it('forgets the note for a new browser, which may build without a stall', () => {
		const { items, storage } = memoryStorage();
		new BuildStallNote(SKETCH, SAFARI, storage).save();
		const updated = JSON.stringify(['1.0.0', 'Safari 19']);
		expect(new BuildStallNote(SKETCH, updated, storage).read()).toBe(false);
		expect(items.size).toBe(0);
		expect(new BuildStallNote(SKETCH, SAFARI, storage).read()).toBe(false);
	});

	it('counts storage that refuses as holding no note', () => {
		const { storage } = memoryStorage(true);
		const note = new BuildStallNote(SKETCH, SAFARI, storage);
		note.save();
		expect(note.read()).toBe(false);
	});
});
