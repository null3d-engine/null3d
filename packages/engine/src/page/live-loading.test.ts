// The live loading state that a recording or a check reads: the groups a scene named, which are
// resident, which still load, and the pipeline builds. It is written on the canvas as JSON, only
// when it changes, and removed when the engine stops. A page starts it only for a shader tool's own
// switch, never the benchmark switch, so no benchmark pays for its loop.
import { describe, expect, it } from 'bun:test';
import { Slot } from '../shared/control';
import { LIVE_LOADING_ATTRIBUTE, LiveLoading, writesLiveLoading } from './live-loading';

/** A canvas that keeps the attributes written on it, and counts the writes. */
function fakeCanvas() {
	const attributes = new Map<string, string>();
	const writes = { count: 0 };
	return {
		attributes,
		writes,
		setAttribute(name: string, value: string) {
			writes.count++;
			attributes.set(name, value);
		},
		removeAttribute(name: string) {
			attributes.delete(name);
		},
	};
}

/** The state that `canvas` holds, or null. */
function state(canvas: ReturnType<typeof fakeCanvas>) {
	const text = canvas.attributes.get(LIVE_LOADING_ATTRIBUTE);
	return text === undefined ? null : JSON.parse(text);
}

describe('writesLiveLoading', () => {
	it('starts only for a shader tool switch, never the benchmark switch alone', () => {
		expect(writesLiveLoading({ permutations: 'record', shaderTools: false })).toBe(true);
		expect(writesLiveLoading({ permutations: undefined, shaderTools: true })).toBe(true);
		expect(writesLiveLoading({ permutations: undefined, shaderTools: false })).toBe(false);
		// `bench` is not one of the fields, so a benchmark page cannot turn it on.
		const benchOnly = { permutations: undefined, shaderTools: false, bench: true };
		expect(writesLiveLoading(benchOnly)).toBe(false);
	});
});

describe('LiveLoading', () => {
	it('names the first view from the start, and clears only once every named group is resident', () => {
		const canvas = fakeCanvas();
		const slots = new Int32Array(71);
		const live = new LiveLoading(canvas, slots);
		live.start();
		expect(state(canvas)).toEqual({
			loading: true,
			groups: ['first-view'],
			resident: [],
			running: [],
			builds: 0,
			building: false,
		});
		live.named('later', 1);
		live.loads(0b10);
		expect(state(canvas)).toMatchObject({
			loading: true,
			groups: ['first-view', 'later'],
			running: ['later'],
		});
		live.loads(0);
		live.resident('first-view');
		expect(state(canvas)).toMatchObject({ loading: true, resident: ['first-view'] });
		live.resident('later');
		expect(state(canvas)).toMatchObject({
			loading: false,
			groups: ['first-view', 'later'],
			resident: ['first-view', 'later'],
			running: [],
		});
	});

	it('reports the pipeline builds that the drawing thread publishes', () => {
		const canvas = fakeCanvas();
		const slots = new Int32Array(71);
		const live = new LiveLoading(canvas, slots);
		live.start();
		live.resident('first-view');
		expect(state(canvas)).toMatchObject({ loading: false, builds: 0, building: false });
		Atomics.store(slots, Slot.PipelinesStarted, 7);
		Atomics.store(slots, Slot.PipelinesBuilding, 1);
		live.refresh();
		expect(state(canvas)).toMatchObject({ loading: true, builds: 7, building: true });
		Atomics.store(slots, Slot.PipelinesBuilding, 0);
		live.refresh();
		expect(state(canvas)).toMatchObject({ loading: false, builds: 7, building: false });
	});

	it('writes nothing when a frame changes nothing', () => {
		const canvas = fakeCanvas();
		const slots = new Int32Array(71);
		const live = new LiveLoading(canvas, slots);
		live.start();
		live.resident('first-view');
		const written = canvas.writes.count;
		for (let k = 0; k < 10; k++) live.refresh();
		expect(canvas.writes.count).toBe(written);
	});

	it('removes its attribute when the engine stops', () => {
		const canvas = fakeCanvas();
		const live = new LiveLoading(canvas, new Int32Array(71));
		live.start();
		expect(state(canvas)).not.toBeNull();
		live.stop();
		expect(state(canvas)).toBeNull();
	});
});
