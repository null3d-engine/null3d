import { afterEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { Slot } from '../shared/control';
import { TEXTURE_STALL_SECONDS } from '../shared/texture-progress';
import { createEngine } from './engine';
import { type SceneStart, textureWarning } from './texture-warning';
import { TextureLoadWatch } from './texture-watch';

afterEach(() => {
	jest.useRealTimers();
});

function watcher(start?: SceneStart) {
	const warnings: string[] = [];
	let hidden = false;
	const watch = new TextureLoadWatch({
		warn: (message) => warnings.push(message),
		hidden: () => hidden,
		explain: start && ((current) => textureWarning(current, start)),
	});
	return {
		warnings,
		watch,
		setHidden(value: boolean) {
			hidden = value;
		},
	};
}

describe('texture load watch', () => {
	test('warns when a start begins and no report arrives', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('30 seconds');
		watch.destroy();
	});

	test('warns only after the stall period without a report', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report('first-view', 0.5, {
			address: '/press.ktx2',
			reason: 'upload',
			seconds: 1,
			stalled: false,
		});
		jest.advanceTimersByTime(29_999);
		expect(warnings).toEqual([]);
		jest.advanceTimersByTime(1);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/press.ktx2');
		expect(warnings[0]).toContain('(upload)');
		watch.destroy();
	});

	test('names the reason that the last report gave', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report('first-view', 0.5, {
			address: '/later.glb',
			reason: 'turn',
			seconds: 4,
			stalled: false,
		});
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/later.glb');
		expect(warnings[0]).toContain('(turn)');
		watch.destroy();
	});

	test('a report resets the wait, and the next silence warns again', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report('first-view', 0.5, {
			address: '/first.ktx2',
			reason: 'upload',
			seconds: 1,
			stalled: false,
		});
		jest.advanceTimersByTime(20_000);
		watch.report('first-view', 0.5, {
			address: '/second.ktx2',
			reason: 'upload',
			seconds: 2,
			stalled: false,
		});
		jest.advanceTimersByTime(20_000);
		expect(warnings).toEqual([]);
		jest.advanceTimersByTime(10_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/second.ktx2');
		watch.destroy();
	});

	test('a hidden document gets no warning', () => {
		jest.useFakeTimers();
		const { warnings, watch, setHidden } = watcher();
		setHidden(true);
		watch.begin();
		watch.report('first-view', 0.5, {
			address: '/hidden.ktx2',
			reason: 'upload',
			seconds: 1,
			stalled: false,
		});
		jest.advanceTimersByTime(60_000);
		expect(warnings).toEqual([]);
		setHidden(false);
		watch.report('first-view', 0.5, {
			address: '/visible.ktx2',
			reason: 'upload',
			seconds: 2,
			stalled: false,
		});
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/visible.ktx2');
		watch.destroy();
	});

	test('residency stops the wait, and a swap arms the watch again', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report('first-view', 0.5, {
			address: '/resident.ktx2',
			reason: 'upload',
			seconds: 1,
			stalled: false,
		});
		watch.resident();
		jest.advanceTimersByTime(30_000);
		expect(warnings).toEqual([]);
		// A swap begins, and its thread then reports nothing.
		watch.begin();
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		watch.destroy();
	});

	test("arms after residency only while a later group's reports give work left", () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report('first-view', 1);
		watch.resident();
		// A later group loads after the start, and its last report gives the work finished.
		watch.report('detail', 0.4, {
			address: '/detail.ktx2',
			reason: 'full-chain',
			seconds: 1,
			stalled: false,
		});
		watch.report('detail', 1);
		jest.advanceTimersByTime(60_000);
		expect(warnings).toEqual([]);
		// Another later group goes quiet with work left, and the watch names its last wait.
		watch.report('boat', 0.2, { address: '/boat.glb', reason: 'load', seconds: 1, stalled: false });
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/boat.glb');
		watch.destroy();
	});

	test('stays armed while one group has work left after another finished', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.resident();
		watch.report('detail', 0.5, {
			address: '/detail.ktx2',
			reason: 'upload',
			seconds: 1,
			stalled: false,
		});
		watch.report('far', 0.5);
		watch.report('far', 1);
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		watch.destroy();
	});

	test('a destroy stops the watch for good, and a later start does not arm it', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report('first-view', 0.5, {
			address: '/done.ktx2',
			reason: 'upload',
			seconds: 1,
			stalled: false,
		});
		watch.destroy();
		watch.begin();
		jest.advanceTimersByTime(60_000);
		expect(warnings).toEqual([]);
	});

	test('keeps the last named texture when a later report names none', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report('first-view', 0.5, {
			address: '/last.ktx2',
			reason: 'upload',
			seconds: 1,
			stalled: false,
		});
		watch.report('first-view', 0.5);
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/last.ktx2');
		watch.destroy();
	});

	test('keeps the last name when a later report has no address', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report('first-view', 0.5, {
			address: '/named.ktx2',
			reason: 'upload',
			seconds: 1,
			stalled: false,
		});
		watch.report('first-view', 0.5, { address: '', reason: 'upload', seconds: 2, stalled: false });
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/named.ktx2');
		watch.destroy();
	});
});

describe('the warning of a development build', () => {
	/** The warning of a start that reports nothing but `address`, if one is given. */
	function warningOf(start: Partial<SceneStart>, address?: string): string {
		jest.useFakeTimers();
		const { warnings, watch } = watcher({
			setupStarted: true,
			slots: new Int32Array(Slot.PipelinesStarted + Slot.PipelinesPending + 1),
			buildsBefore: 0,
			...start,
		});
		watch.begin();
		if (address !== undefined)
			watch.report('first-view', 0.5, { address, reason: 'turn', seconds: 4, stalled: false });
		jest.advanceTimersByTime(TEXTURE_STALL_SECONDS * 1000);
		watch.destroy();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(`for ${TEXTURE_STALL_SECONDS} seconds`);
		return warnings[0] as string;
	}

	/** Slots that hold `started` pipeline builds, of which `pending` still run. */
	function builds(started: number, pending: number): Int32Array {
		const slots = new Int32Array(Slot.PipelinesStarted + Slot.PipelinesPending + 1);
		slots[Slot.PipelinesStarted] = started;
		slots[Slot.PipelinesPending] = pending;
		return slots;
	}

	test('says that the setup has not started, and points at the dev server', () => {
		const warning = warningOf({ setupStarted: false });
		expect(warning).toContain("the scene's setup has not started");
		expect(warning).toContain("the server's console");
		expect(warning).not.toContain('may be blocked');
	});

	test('counts the GPU programs that a scene still builds, without those of the scene before', () => {
		const warning = warningOf({ slots: builds(30, 4), buildsBefore: 20 });
		expect(warning).toContain('still builds 4 of 10 GPU programs');
		expect(warning).not.toContain('may be blocked');
	});

	test('names the item that a report named and what it waited for, builds or not', () => {
		const warning = warningOf({ slots: builds(30, 4) }, '/later.glb');
		expect(warning).toContain('/later.glb');
		expect(warning).toContain('its turn behind an earlier residency group');
		expect(warning).toContain('may be blocked');
	});

	test('says that the thread may be blocked when nothing else explains the silence', () => {
		expect(warningOf({})).toContain('may be blocked');
	});
});

describe('the engine texture watch', () => {
	test('arms the watch when a start begins and stops it when the scene is destroyed', async () => {
		const realClearTimeout = globalThis.clearTimeout;
		const realFetch = globalThis.fetch;
		const isolated = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
		// The silence timer that each start's watch armed, read from the watch itself: the engine
		// starts other timers of the same length, such as the one that keeps a stopped core's
		// memory for the next engine.
		const armed: unknown[] = [];
		const cleared: unknown[] = [];
		const begin = TextureLoadWatch.prototype.begin;
		const spy = spyOn(TextureLoadWatch.prototype, 'begin').mockImplementation(function (
			this: TextureLoadWatch,
		) {
			begin.call(this);
			armed.push((this as unknown as { timer?: unknown }).timer);
		});
		globalThis.clearTimeout = ((timer?: ReturnType<typeof setTimeout>) => {
			if (timer !== undefined) cleared.push(timer);
			return realClearTimeout(timer);
		}) as typeof clearTimeout;
		// The core's download never ends here. A failed start leaves it running, and a core that
		// arrived later would make its shared memory, and keep it, in the middle of another test.
		const fetched: string[] = [];
		globalThis.fetch = ((input: string | URL | Request) => {
			fetched.push(String(input));
			return new Promise<Response>(() => {});
		}) as typeof fetch;
		// A threaded start loads no sketch module on the page, so the start fails at its GPU probe.
		Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
		try {
			const start = createEngine({
				canvas: { setAttribute() {}, removeAttribute() {} } as unknown as HTMLCanvasElement,
				sketch: 'https://example.com/sketch.js',
			});
			const error = await start.then(
				() => undefined,
				(reason: unknown) => reason,
			);
			expect(error).toBeInstanceOf(Error);
			expect(armed).toHaveLength(1);
			expect(armed[0]).toBeDefined();
			expect(cleared).toContain(armed[0]);
			// The start asked for the core through the fetch above, so no core loads behind this test.
			expect(fetched.some((url) => url.endsWith('.wasm'))).toBe(true);
		} finally {
			spy.mockRestore();
			globalThis.clearTimeout = realClearTimeout;
			globalThis.fetch = realFetch;
			if (isolated) Object.defineProperty(globalThis, 'crossOriginIsolated', isolated);
			else delete (globalThis as { crossOriginIsolated?: unknown }).crossOriginIsolated;
		}
	});
});
