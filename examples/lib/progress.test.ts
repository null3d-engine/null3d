import { describe, expect, it } from 'bun:test';
import {
	FIRST_FRAME_SHARE,
	LaterTextures,
	LoadMeter,
	LoadPhases,
	percentOf,
	reportLoading,
	StartMeter,
} from './progress';
import { settleFailure } from './run';

describe('reportLoading', () => {
	/** The messages that a scene posts, driven by the assets progress that it registers. */
	function scene() {
		const posted: { name: string; data: unknown }[] = [];
		let handler: ((loaded: number, total: number) => void) | undefined;
		reportLoading({
			assets: {
				onProgress: (next: (loaded: number, total: number) => void) => {
					handler = next;
					return () => {};
				},
			},
			page: { post: (name: string, data: unknown) => posted.push({ name, data }) },
		} as unknown as Parameters<typeof reportLoading>[0]);
		return { posted, send: (loaded: number, total: number) => handler?.(loaded, total) };
	}

	it('posts the bytes that arrived against the bytes that the responses announced', () => {
		const { posted, send } = scene();
		send(2 * 1024 * 1024, 8 * 1024 * 1024);
		expect(posted).toEqual([
			{
				name: 'loading',
				data: {
					text: 'Downloading scene files',
					kind: 'files',
					detail: '2.0 MB of 8.0 MB',
					value: 0.25,
				},
			},
		]);
	});

	it('posts a count without a fraction while no response has announced a length', () => {
		const { posted, send } = scene();
		send(640 * 1024, 0);
		const data = posted[0]?.data as { value?: number; detail?: string };
		expect(data.value).toBeUndefined();
		expect(data.detail).toBe('640 KB so far');
	});
});

describe('LoadPhases', () => {
	it('holds one phase per lane, and a new phase ends the one it replaces', () => {
		const phases = new LoadPhases();
		expect(phases.list()).toEqual([]);
		phases.show('engine', { key: 'engine-download', text: 'Downloading the engine' });
		phases.show('engine', { key: 'core', text: 'Starting the engine' });
		expect(phases.list()).toEqual([
			{ lane: 'engine', phase: { key: 'core', text: 'Starting the engine' } },
		]);
	});

	it('keeps a phase of each lane, drawn in lane order', () => {
		const phases = new LoadPhases();
		phases.show('scene', { key: 'text:Building', text: 'Building the studio' });
		phases.show('files', { key: 'files:Downloading', text: 'Downloading scene files' });
		phases.show('engine', { key: 'workers', text: 'Starting the workers' });
		expect(phases.list()).toEqual([
			{ lane: 'engine', phase: { key: 'workers', text: 'Starting the workers' } },
			{ lane: 'files', phase: { key: 'files:Downloading', text: 'Downloading scene files' } },
			{ lane: 'scene', phase: { key: 'text:Building', text: 'Building the studio' } },
		]);
	});

	it('ends a lane phase when its work is over', () => {
		const phases = new LoadPhases();
		phases.show('engine', { key: 'core', text: 'Starting the engine' });
		phases.show('scene', { key: 'build', text: 'Building the scene', value: 0.5 });
		phases.clear('scene');
		expect(phases.list()).toEqual([
			{ lane: 'engine', phase: { key: 'core', text: 'Starting the engine' } },
		]);
	});

	it('leaves no bar for a counted phase that has reached its whole', () => {
		const phases = new LoadPhases();
		phases.show('scene', { key: 'build', text: 'Building the scene', value: 0.99 });
		expect(phases.list()).toHaveLength(1);
		phases.show('scene', { key: 'build', text: 'Building the scene', value: 1 });
		expect(phases.list()).toEqual([]);
		// An uncounted phase has no whole to reach, so it keeps its bar until its lane moves on.
		phases.show('engine', { key: 'core', text: 'Starting the engine' });
		expect(phases.list()).toHaveLength(1);
	});
});

describe('LoadMeter', () => {
	it("holds a measure's percentage while it runs, and starts again after its whole", () => {
		const meter = new LoadMeter();
		const show = (value: number) =>
			meter.show({ key: 'files:Downloading', text: 'Downloading scene files', value }).value;
		expect(show(0.8)).toBe(0.8);
		expect(show(0.2)).toBe(0.8);
		expect(show(1)).toBe(1);
		expect(show(0.1)).toBe(0.1);
		expect(show(0.05)).toBe(0.1);
	});

	it('shows a later measure under the same label, which the first measure had hidden', () => {
		const phases = new LoadPhases();
		const meter = new LoadMeter();
		const show = (value: number) =>
			phases.show(
				'files',
				meter.show({ key: 'files:Downloading', text: 'Downloading scene files', value }),
			);
		show(0.4);
		expect(phases.list()).toHaveLength(1);
		show(1);
		expect(phases.list()).toEqual([]);
		show(0.1);
		expect(phases.list()).toEqual([
			{
				lane: 'files',
				phase: { key: 'files:Downloading', text: 'Downloading scene files', value: 0.1 },
			},
		]);
		show(0.9);
		expect(phases.list()[0]?.phase.value).toBe(0.9);
	});
});

describe('StartMeter', () => {
	/** A share of the start's part of the bar, as the whole bar shows it. */
	const ofStart = (share: number) => FIRST_FRAME_SHARE * share;

	it('fills a fixed share of the start for each counted stretch of it', () => {
		const meter = new StartMeter();
		expect(meter.value(0)).toBe(0);
		meter.engine(0.5);
		expect(meter.value(0)).toBeCloseTo(ofStart(0.1), 5);
		meter.engine(1);
		expect(meter.value(0)).toBeCloseTo(ofStart(0.2), 5);
		meter.files(0.5);
		expect(meter.value(0)).toBeCloseTo(ofStart(0.575), 5);
		meter.build(1);
		expect(meter.value(0)).toBeCloseTo(ofStart(0.98), 5);
	});

	it('never falls when a growing total makes the counted share smaller', () => {
		const meter = new StartMeter();
		meter.files(0.8);
		expect(meter.value(0)).toBeCloseTo(ofStart(0.71), 5);
		meter.files(0.2);
		expect(meter.value(0)).toBeCloseTo(ofStart(0.71), 5);
	});

	it('eases through work without a count, and holds below the first frame', () => {
		const meter = new StartMeter();
		meter.begin(0);
		expect(meter.value(0)).toBeCloseTo(0, 5);
		meter.core(0);
		expect(meter.value(0)).toBeCloseTo(0, 5);
		expect(meter.value(2600)).toBeGreaterThan(ofStart(0.2));
		expect(meter.value(2600)).toBeLessThan(ofStart(0.45));
		expect(meter.moving(2600)).toBe(true);
		expect(meter.value(100_000)).toBeCloseTo(ofStart(0.45), 3);
		expect(meter.moving(100_000)).toBe(false);
	});

	it('keeps easing after a counted stretch ends, until the next count or the frame', () => {
		const meter = new StartMeter();
		meter.files(1, 0);
		expect(meter.value(0)).toBeCloseTo(ofStart(0.8), 5);
		expect(meter.value(100_000)).toBeCloseTo(ofStart(0.9), 3);
		meter.build(1, 0);
		expect(meter.value(100_000)).toBeCloseTo(ofStart(0.99), 3);
	});

	it('fills the start part at the first frame, and counts the work after it', () => {
		const meter = new StartMeter();
		meter.begin(0);
		meter.frameDrawn(0);
		expect(meter.value(0)).toBeCloseTo(FIRST_FRAME_SHARE, 5);
		expect(meter.moving(0)).toBe(true);
		// Counted work fills most of the stretch after the frame, and the settle's last work the rest.
		meter.settling(0.5, 0);
		expect(meter.value(0)).toBeCloseTo(FIRST_FRAME_SHARE + (1 - FIRST_FRAME_SHARE) * 0.425, 5);
		meter.settling(1, 0);
		expect(meter.value(0)).toBeCloseTo(FIRST_FRAME_SHARE + (1 - FIRST_FRAME_SHARE) * 0.85, 5);
		expect(meter.moving(0)).toBe(true);
		// Work after the frame never shows 100 per cent, in the whole percent that the card shows,
		// until the scene settles.
		expect(Math.round(meter.value(100_000) * 100)).toBe(99);
	});

	it('counts a settled scene as a whole bar', () => {
		const meter = new StartMeter();
		meter.begin(0);
		meter.frameDrawn(0);
		meter.finish();
		expect(meter.value(0)).toBe(1);
		expect(meter.moving(0)).toBe(false);
	});
});

describe('LoadMeter', () => {
	it('rounds a phase down to the whole percent that a card shows, so only a whole measure is full', () => {
		const meter = new LoadMeter();
		expect(meter.show({ key: 'files', text: 'Files', value: 0.004 }).value).toBe(0);
		expect(meter.show({ key: 'files', text: 'Files', value: 0.29 }).value).toBe(0.29);
		expect(meter.show({ key: 'files', text: 'Files', value: 0.335 }).value).toBe(0.33);
		expect(meter.show({ key: 'files', text: 'Files', value: 0.996 }).value).toBe(0.99);
		expect(meter.show({ key: 'files', text: 'Files', value: 1 }).value).toBe(1);
	});

	it('keeps a phase from falling when more files grow its total', () => {
		const meter = new LoadMeter();
		expect(meter.show({ key: 'files', text: 'Files', value: 0.8 }).value).toBe(0.8);
		// A further file's length arrives, so the bytes so far are a smaller share of the new total.
		expect(meter.show({ key: 'files', text: 'Files', value: 0.42 }).value).toBe(0.8);
		expect(meter.show({ key: 'files', text: 'Files', value: 0.91 }).value).toBe(0.91);
	});

	it('starts a new measure when the phase changes', () => {
		const meter = new LoadMeter();
		expect(meter.show({ key: 'engine', text: 'Engine', value: 1 }).value).toBe(1);
		expect(meter.show({ key: 'files', text: 'Files', value: 0.2 }).value).toBe(0.2);
	});

	it('leaves a phase without a figure indeterminate, and clamps one outside 0 to 1', () => {
		expect(new LoadMeter().show({ key: 'build', text: 'Building' }).value).toBeUndefined();
		expect(
			new LoadMeter().show({ key: 'build', text: 'Building', value: Number.NaN }).value,
		).toBeUndefined();
		expect(new LoadMeter().show({ key: 'build', text: 'Building', value: 2 }).value).toBe(1);
		expect(new LoadMeter().show({ key: 'build', text: 'Building', value: -1 }).value).toBe(0);
	});
});

describe('LaterTextures', () => {
	const textures = (done: number, total: number, group?: string, fraction?: number) =>
		({ done, total, unit: 'textures', group, fraction }) as const;

	it("weighs every later group's share of done work by its textures, and leaves the first view to the overlay", () => {
		const later = new LaterTextures();
		expect(later.note(textures(10, 10, 'first-view', 0.5))).toBe(false);
		expect(later.note({ done: 5, total: 10, unit: 'bytes' })).toBe(false);
		expect(later.share()).toBeUndefined();
		expect(later.note(textures(2, 8, 'detail', 0))).toBe(true);
		expect(later.note(textures(1, 8, 'detail', 0.125))).toBe(true);
		expect(later.note(textures(0, 2, 'far', 0))).toBe(true);
		// An eighth of the detail group's 8 textures, and none of the far group's 2.
		expect(later.share()).toBe(10);
		later.note(textures(7, 8, 'detail', 0.875));
		later.note(textures(2, 2, 'far', 1));
		expect(later.share()).toBe(90);
		later.note(textures(8, 8, 'detail', 1));
		expect(later.share()).toBe(100);
	});

	it('holds its share while a model that arrives adds a group, and shows no full bar before the end', () => {
		const later = new LaterTextures();
		later.note(textures(4, 4, 'detail', 0.9));
		expect(later.share()).toBe(90);
		later.note(textures(0, 12, 'boat', 0));
		expect(later.share()).toBe(90);
		later.note(textures(12, 12, 'boat', 0.995));
		later.note(textures(4, 4, 'detail', 0.999));
		expect(later.share()).toBe(99);
	});

	it('reads 100 only for a finished count', () => {
		expect(percentOf(417, 418)).toBe(99);
		expect(percentOf(418, 418)).toBe(100);
		expect(percentOf(3, 0)).toBe(0);
	});
});

describe('the overlay when the scene cannot settle', () => {
	it('a texture stall shows the drawn scene, whenever it stalls', () => {
		expect(settleFailure('E1109', true)).toBe('show');
		expect(settleFailure('E1109', false)).toBe('show');
	});

	it('named work that fails shows the drawn scene without its part', () => {
		expect(settleFailure('E1448', true)).toBe('show');
		expect(settleFailure('E1448', false)).toBe('show');
	});

	it("a stop that no failure caused is the page's own, so the overlay ignores it", () => {
		expect(settleFailure('E1420', true)).toBe('ignore');
		expect(settleFailure('E1420', false)).toBe('ignore');
	});

	it('a failure says why once a scene was drawn, and leaves an earlier one to the first frame', () => {
		expect(settleFailure('E1404', true)).toBe('fail');
		expect(settleFailure(undefined, true)).toBe('fail');
		expect(settleFailure('E1404', false)).toBe('ignore');
	});
});
