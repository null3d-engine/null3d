import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { SLOT_COUNT, Slot } from '../shared/control';
import type { GpuState, LossFacts } from '../shared/gpu-state';
import { LAST_LOSS, LONG_WORK_MS } from './loss-rule';
import { Drawing, type Recoverable } from './recovery';

/** The new starts in a row before a loss ends the engine. */
const MAX_RECOVERIES = LAST_LOSS - 1;

type Loop = { stop(): void; stopped: boolean; shown: () => void };
type Size = { width: number; height: number };
type FakeRenderer = Recoverable & {
	canvas: Size;
	lose(reason: string): void;
	/** Answers the proofs asked so far: true for a finished frame, false for a lost device. */
	finish(alive: boolean): Promise<void>;
	/** How long the GPU had its latest frame at its loss, in ms, and when it got that frame. */
	worked?: number;
	gotAt: number;
	/** How many proofs the drawing asked for. */
	proofs: number;
	destroyed: boolean;
	/** How many times the renderer was destroyed. */
	destroys: number;
	/** The canvas's size at each blank frame, and when the renderer was destroyed. */
	blanks: Size[];
	destroyedAt?: Size;
	/** The signals that the drawing asked the renderer to keep its context offered with. */
	offered: AbortSignal[];
	/** How many times the drawing gave the context up. */
	gaveUp: number;
};

/**
 * A renderer whose loss the test triggers, and which records its blank frames and whether it was
 * destroyed.
 */
function fakeRenderer(): FakeRenderer {
	let lose: (reason: string) => void = () => {};
	const lost = new Promise<string>((resolve) => {
		lose = resolve;
	});
	let waiting: ((alive: boolean) => void)[] = [];
	const renderer: FakeRenderer = {
		canvas: { width: 640, height: 360 },
		lost,
		destroyed: false,
		destroys: 0,
		blanks: [],
		lose,
		gotAt: 0,
		completions: {
			longestUnproved: (_at: number, after: number): number | undefined =>
				renderer.gotAt > after ? renderer.worked : undefined,
		},
		proofs: 0,
		finished() {
			this.proofs++;
			return new Promise<boolean>((resolve) => {
				waiting.push(resolve);
			});
		},
		async finish(alive) {
			for (const resolve of waiting) resolve(alive);
			waiting = [];
			await settle();
		},
		simulateLoss() {
			lose('simulated');
		},
		drawBlank() {
			this.blanks.push({ ...this.canvas });
		},
		destroy() {
			this.destroys++;
			this.destroyed = true;
			this.destroyedAt = { ...this.canvas };
		},
		offered: [],
		gaveUp: 0,
		keepOffered(done) {
			this.offered.push(done);
		},
		giveUp() {
			this.gaveUp++;
		},
	};
	return renderer;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Long enough for the frames that a stop waits for, which the test's frame timer runs at once. */
const frames = () => new Promise((resolve) => setTimeout(resolve, 5));

const thread = globalThis as { requestAnimationFrame?: (callback: () => void) => unknown };
const browserFrames = thread.requestAnimationFrame;
beforeAll(() => {
	thread.requestAnimationFrame = (callback) => setTimeout(callback, 0);
});
afterAll(() => {
	thread.requestAnimationFrame = browserFrames;
});

function setup(
	create?: () => Promise<FakeRenderer>,
	recovers = true,
	heard?: (drawing: Drawing<FakeRenderer>) => void,
) {
	const slots = new Int32Array(SLOT_COUNT);
	const renderers = [fakeRenderer()];
	const loops: Loop[] = [];
	const failures: string[] = [];
	const facts: LossFacts[] = [];
	const changes: GpuState[] = [];
	const drawing = new Drawing<FakeRenderer>(
		renderers[0] as FakeRenderer,
		create ??
			(async () => {
				const next = fakeRenderer();
				renderers.push(next);
				return next;
			}),
		(_renderer, shown) => {
			const loop: Loop = {
				stopped: false,
				shown: () => shown(performance.now()),
				stop() {
					loop.stopped = true;
				},
			};
			loops.push(loop);
			return loop;
		},
		slots,
		(reason, known) => {
			failures.push(reason);
			facts.push(known);
		},
		recovers,
		undefined,
		(state) => {
			changes.push(state);
			heard?.(drawing);
		},
	);
	const last = () => renderers[renderers.length - 1] as FakeRenderer;
	/** Loses the GPU that had its latest frame for `worked` ms. */
	const loseAfter = async (worked: number) => {
		last().worked = worked;
		last().lose('GPU hang');
		await settle();
	};
	/** Gives the GPU a frame that it does not finish. */
	const draw = () => {
		last().gotAt = performance.now();
		loops.at(-1)?.shown();
	};
	return { slots, renderers, loops, failures, facts, changes, drawing, last, loseAfter, draw };
}

describe('Drawing', () => {
	it('takes a capture on the new device when the GPU goes away before or during it', async () => {
		const run = setup();
		const took: FakeRenderer[] = [];
		const take = async (renderer: FakeRenderer) => {
			took.push(renderer);
			// The browser says that the device is gone only after the capture failed on it.
			if (took.length < 2) {
				setTimeout(() => renderer.lose('driver reset'), 1);
				throw new Error('a command failed');
			}
			return renderer;
		};
		// A paused engine draws no frame, so a capture does not wait for one.
		Atomics.store(run.slots, Slot.Paused, 1);
		run.last().lose('driver reset');
		await Promise.resolve();
		expect(await run.drawing.capture(take)).toBe(run.last());
		expect(took).toEqual(run.renderers.slice(1));
	});

	it('fails a capture with its own error on a GPU that is there', async () => {
		const run = setup();
		Atomics.store(run.slots, Slot.Paused, 1);
		const take = () => Promise.reject(new Error('no pipeline'));
		expect(run.drawing.capture(take)).rejects.toThrow('no pipeline');
	});

	it('fails a capture with the loss when no new device starts', async () => {
		const run = setup(() => Promise.reject(new Error('no adapter')));
		Atomics.store(run.slots, Slot.Paused, 1);
		run.last().lose('driver reset');
		await Promise.resolve();
		const take = () => Promise.resolve('a picture');
		expect(run.drawing.capture(take)).rejects.toThrow(/^E1302: .*driver reset.*no adapter/);
	});

	it('replaces a lost renderer, starts a new loop and tells the sketch thread', async () => {
		const { slots, renderers, loops, failures, drawing, last } = setup();
		last().lose('driver reset');
		await settle();
		expect(renderers).toHaveLength(2);
		expect(renderers[0]?.destroyed).toBe(true);
		expect(drawing.renderer).toBe(last());
		expect(loops).toHaveLength(2);
		expect(loops[0]?.stopped).toBe(true);
		expect(Atomics.load(slots, Slot.GpuEpoch)).toBe(1);
		expect(failures).toEqual([]);
	});

	it('forgets what the lost device built and could not build', async () => {
		const { slots, last } = setup();
		const reports = [
			Slot.PipelinesBuilt,
			Slot.FramePipelinesBuilt,
			Slot.PipelineLost0,
			Slot.PipelineLost7,
			Slot.PipelinesLostWaiting,
		];
		for (const slot of reports) Atomics.store(slots, slot, 9);
		last().lose('driver reset');
		await settle();
		expect(reports.map((slot) => Atomics.load(slots, slot))).toEqual([0, 0, 0, 0, 0]);
	});

	it('says that the GPU is lost at once, and ready once the first frame after it is done', async () => {
		const { loops, changes, last } = setup();
		last().lose('driver reset');
		await settle();
		expect(loops).toHaveLength(2);
		expect(changes).toEqual(['lost']);
		loops[1]?.shown();
		expect(changes).toEqual(['lost']);
		await last().finish(true);
		expect(changes).toEqual(['lost', 'ready']);
	});

	it('says that the GPU is lost before it gives the old device back', async () => {
		const destroyed: boolean[] = [];
		const { last } = setup(undefined, true, (drawing) => {
			destroyed.push(drawing.renderer.destroyed);
		});
		last().lose('driver reset');
		await settle();
		expect(destroyed).toEqual([false]);
	});

	it('does not call a GPU ready that was lost again before its first frame was done', async () => {
		const { loops, renderers, changes, last } = setup();
		last().lose('driver reset');
		await settle();
		last().lose('driver reset');
		await settle();
		await renderers[1]?.finish(true);
		expect(changes).not.toContain('ready');
		loops[2]?.shown();
		await last().finish(true);
		expect(changes.at(-1)).toBe('ready');
	});

	it('does not call a GPU ready that was lost with its first frame', async () => {
		const { loops, changes, last } = setup();
		last().lose('driver reset');
		await settle();
		loops[1]?.shown();
		await last().finish(false);
		expect(changes).toEqual(['lost']);
	});

	it('says lost, and never ready, at the loss that ends the engine', async () => {
		const { changes, failures, last } = setup(async () => {
			throw new Error('no adapter');
		});
		last().lose('driver reset');
		await settle();
		expect(failures).toHaveLength(1);
		expect(changes).toEqual(['lost']);
	});

	it('makes no new renderer when a handler stops the engine as it hears of the loss', async () => {
		const { renderers, loops, failures, changes, last } = setup(undefined, true, (drawing) => {
			void drawing.stop();
		});
		last().lose('driver reset');
		await settle();
		expect(renderers).toHaveLength(1);
		expect(renderers[0]?.destroys).toBe(1);
		expect(loops).toHaveLength(1);
		expect(failures).toEqual([]);
		expect(changes).toEqual(['lost']);
	});

	it('says nothing in hold mode, for a page in the page cache, and after a stop', async () => {
		const hold = setup(undefined, false);
		hold.last().lose('driver reset');
		await settle();
		expect(hold.changes).toEqual([]);

		const cached = setup();
		cached.drawing.enterPageCache();
		await cached.drawing.leavePageCache();
		expect(cached.changes).not.toContain('lost');

		const stopped = setup();
		stopped.last().lose('driver reset');
		await settle();
		stopped.loops[1]?.shown();
		const { finish } = stopped.last();
		await stopped.drawing.stop();
		await finish(true);
		expect(stopped.changes).toEqual(['lost']);
	});

	it('lets the first frame of the new device count as a first frame', async () => {
		const { slots, drawing, last } = setup();
		Atomics.store(slots, Slot.PipelinesBuilt, 240);
		last().lose('driver reset');
		await settle();
		expect(Atomics.load(slots, Slot.GpuEpoch)).toBe(1);
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(0);
		// The same for a page that comes back from the back/forward cache.
		Atomics.store(slots, Slot.PipelinesBuilt, 300);
		drawing.enterPageCache();
		await drawing.leavePageCache();
		expect(Atomics.load(slots, Slot.PipelinesBuilt)).toBe(0);
	});

	it('reports the loss when no picture held on any device', async () => {
		const { slots, failures, last } = setup();
		for (let loss = 0; loss <= MAX_RECOVERIES; loss++) {
			last().lose('driver reset');
			await settle();
		}
		expect(Atomics.load(slots, Slot.GpuEpoch)).toBe(MAX_RECOVERIES);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain(
			`lost ${LAST_LOSS} times in a row before a picture held for a minute, also after a start for the lowest`,
		);
	});

	it('reports the total losses when long work at the lowest level ends after held pictures', async () => {
		const clock = performance.now;
		let now = 1000;
		performance.now = () => now;
		try {
			const run = setup();
			for (let loss = 0; loss < 4; loss++) {
				run.loops.at(-1)?.shown();
				await run.last().finish(true);
				now += 61_000;
				run.draw();
				await run.loseAfter(2030);
			}
			expect(run.renderers).toHaveLength(4);
			expect(run.failures).toEqual([
				'GPU hang, and the GPU was lost 4 times, also after a start for the lowest quality level',
			]);
			expect(run.facts).toEqual([{ cause: 'too-heavy', losses: 4, milliseconds: 2030 }]);
		} finally {
			performance.now = clock;
		}
	});

	it('reports the loss when no new renderer starts', async () => {
		const { failures, last } = setup(async () => {
			throw new Error('no adapter');
		});
		last().lose('driver reset');
		await settle();
		expect(failures).toEqual(['driver reset, and no new GPU device started: no adapter']);
	});

	it('reports the first loss at once when it may not recover, as in hold mode', async () => {
		const { slots, renderers, loops, failures, last } = setup(undefined, false);
		last().lose('driver reset');
		await settle();
		expect(renderers).toHaveLength(1);
		expect(renderers[0]?.destroyed).toBe(true);
		expect(loops[0]?.stopped).toBe(true);
		expect(Atomics.load(slots, Slot.GpuEpoch)).toBe(0);
		expect(failures).toEqual(['driver reset, in hold mode, which draws on one device only']);
	});

	it('destroys a replacement that arrives after the engine stopped', async () => {
		let release: (renderer: FakeRenderer) => void = () => {};
		const replacement = fakeRenderer();
		const { drawing, failures, last } = setup(
			() =>
				new Promise<FakeRenderer>((resolve) => {
					release = resolve;
				}),
		);
		last().lose('driver reset');
		await settle();
		const stopped = drawing.stop();
		release(replacement);
		await stopped;
		await frames();
		expect(replacement.destroyed).toBe(true);
		expect(failures).toEqual([]);
	});

	it('waits for a recovery under way before a stop resolves, and never releases a renderer twice', async () => {
		let release: (renderer: FakeRenderer) => void = () => {};
		const replacement = fakeRenderer();
		const { drawing, loops, renderers, last } = setup(
			() =>
				new Promise<FakeRenderer>((resolve) => {
					release = resolve;
				}),
		);
		last().lose('driver reset');
		await settle();
		let resolved = false;
		const stopped = drawing.stop().then(() => {
			resolved = true;
		});
		await frames();
		// The stop holds until the new renderer exists, so that it cannot take the canvas later.
		expect(resolved).toBe(false);
		release(replacement);
		await stopped;
		expect(replacement.destroys).toBe(1);
		expect(replacement.blanks).toEqual([{ width: 1, height: 1 }]);
		expect(renderers[0]?.destroys).toBe(1);
		expect(renderers[0]?.blanks).toEqual([]);
		expect(loops).toHaveLength(1);
	});

	it('releases no renderer again after a recovery that failed', async () => {
		const { drawing, failures, renderers, last } = setup(async () => {
			throw new Error('no adapter');
		});
		last().lose('driver reset');
		await settle();
		await drawing.stop();
		expect(failures).toHaveLength(1);
		expect(renderers[0]?.destroys).toBe(1);
		expect(renderers[0]?.blanks).toEqual([]);
	});

	it('shows a blank frame of one pixel before it destroys the renderer, then restores the canvas', async () => {
		const { drawing, loops, last } = setup();
		const renderer = last();
		const stopped = drawing.stop();
		expect(loops[0]?.stopped).toBe(true);
		expect(renderer.blanks).toEqual([{ width: 1, height: 1 }]);
		expect(renderer.destroyed).toBe(false);
		await stopped;
		expect(renderer.destroyedAt).toEqual({ width: 1, height: 1 });
		expect(renderer.canvas).toEqual({ width: 640, height: 360 });
	});

	it('destroys a renderer whose blank frame fails', async () => {
		const { drawing, last } = setup();
		const renderer = last();
		renderer.drawBlank = () => {
			throw new Error('the GPU is lost');
		};
		await drawing.stop();
		expect(renderer.destroyed).toBe(true);
		expect(renderer.canvas).toEqual({ width: 640, height: 360 });
	});

	it('gives the GPU back while the page is in the back/forward cache, and takes a new one after', async () => {
		const { slots, renderers, loops, failures, drawing, last } = setup();
		const first = last();
		Atomics.store(slots, Slot.LossLevel, 1);
		drawing.enterPageCache();
		// The return repeats no lower level that an earlier loss asked for.
		expect(Atomics.load(slots, Slot.LossLevel)).toBe(0);
		expect(first.destroys).toBe(1);
		expect(loops[0]?.stopped).toBe(true);
		// A second entry changes nothing.
		drawing.enterPageCache();
		expect(first.destroys).toBe(1);
		await drawing.leavePageCache();
		expect(renderers).toHaveLength(2);
		expect(drawing.renderer).toBe(last());
		expect(loops).toHaveLength(2);
		expect(Atomics.load(slots, Slot.GpuEpoch)).toBe(1);
		// The cache counts no loss: two real losses within the minute still recover.
		for (let loss = 0; loss < MAX_RECOVERIES; loss++) {
			last().lose('driver reset');
			await settle();
		}
		expect(failures).toEqual([]);
		// A stop releases the renderer that the return made, once.
		await drawing.stop();
		expect(last().destroys).toBe(1);
		expect(first.destroys).toBe(1);
	});

	it('keeps its renderer in the back/forward cache in hold mode, and a stop while cached releases nothing again', async () => {
		const held = setup(undefined, false);
		held.drawing.enterPageCache();
		expect(held.last().destroys).toBe(0);
		const { drawing, last } = setup();
		const first = last();
		drawing.enterPageCache();
		await drawing.stop();
		await drawing.leavePageCache();
		expect(first.destroys).toBe(1);
		expect(first.blanks).toEqual([]);
	});

	/** Draws a frame with the newest loop and has its GPU finish it. */
	async function picture({ loops, last }: ReturnType<typeof setup>) {
		loops.at(-1)?.shown();
		await last().finish(true);
	}

	it('asks for one proof per device and one after each return of the player', async () => {
		const run = setup();
		for (let frame = 0; frame < 3; frame++) run.loops[0]?.shown();
		expect(run.last().proofs).toBe(1);
		await run.last().finish(true);
		run.loops[0]?.shown();
		expect(run.last().proofs).toBe(1);
		Atomics.add(run.slots, Slot.Resumes, 1);
		run.loops[0]?.shown();
		run.loops[0]?.shown();
		expect(run.last().proofs).toBe(2);
		expect(run.changes).toEqual([]);
	});

	it('starts at the lowest level after a device that never finished its frame, and ends when that one does not either', async () => {
		const run = setup();
		run.loops[0]?.shown();
		run.last().lose('deadlock');
		await settle();
		expect(Atomics.load(run.slots, Slot.LossLevel)).toBe(1);
		run.loops[1]?.shown();
		run.last().lose('deadlock');
		await settle();
		expect(run.renderers).toHaveLength(2);
		expect(run.failures).toEqual([
			'deadlock, and the GPU was lost 2 times in a row before a picture held for a minute, also after a start for the lowest quality level',
		]);
	});

	it('waits for the player before it makes a new device, and counts no loss', async () => {
		const run = setup();
		for (let trip = 0; trip < 5; trip++) {
			await picture(run);
			Atomics.store(run.slots, Slot.Hidden, 1);
			run.last().lose('taken in the background');
			await frames();
			expect(run.renderers).toHaveLength(trip + 1);
			Atomics.store(run.slots, Slot.Hidden, 0);
			Atomics.add(run.slots, Slot.Resumes, 1);
			await frames();
			expect(run.renderers).toHaveLength(trip + 2);
		}
		expect(run.failures).toEqual([]);
		expect(Atomics.load(run.slots, Slot.LossLevel)).toBe(0);
		// A return starts a renderer that takes the context on, so the old one does not give it up.
		expect(run.renderers.every((renderer) => renderer.gaveUp === 0)).toBe(true);
	});

	it('counts no loss whose news comes after the first frame that follows the return', async () => {
		const run = setup();
		for (let trip = 0; trip < 5; trip++) {
			await picture(run);
			Atomics.add(run.slots, Slot.Resumes, 1);
			run.loops.at(-1)?.shown();
			await run.last().finish(false);
			run.last().lose('taken in the background');
			await settle();
		}
		expect(run.failures).toEqual([]);
	});

	it('counts a black picture that the player leaves', async () => {
		const run = setup();
		run.loops[0]?.shown();
		Atomics.store(run.slots, Slot.Hidden, 1);
		run.last().lose('deadlock');
		await frames();
		Atomics.store(run.slots, Slot.Hidden, 0);
		await frames();
		expect(Atomics.load(run.slots, Slot.LossLevel)).toBe(1);
	});

	it('ends the wait for the player when the engine stops', async () => {
		const run = setup();
		Atomics.store(run.slots, Slot.Hidden, 1);
		run.last().lose('taken in the background');
		await settle();
		await run.drawing.stop();
		expect(run.last().offered).toHaveLength(1);
		expect(run.last().offered[0]?.aborted).toBe(true);
		expect(run.last().gaveUp).toBe(1);
		Atomics.store(run.slots, Slot.Hidden, 0);
		await frames();
		expect(run.renderers).toHaveLength(1);
		expect(run.failures).toEqual([]);
	});

	it('ends the wait for the player when the page goes into the back/forward cache', async () => {
		const run = setup();
		Atomics.store(run.slots, Slot.Hidden, 1);
		run.last().lose('taken in the background');
		await settle();
		run.drawing.enterPageCache();
		await settle();
		expect(run.last().offered).toHaveLength(1);
		expect(run.last().offered[0]?.aborted).toBe(true);
		expect(run.last().gaveUp).toBe(1);
		Atomics.store(run.slots, Slot.Hidden, 0);
		await frames();
		expect(run.renderers).toHaveLength(1);
		await run.drawing.leavePageCache();
		expect(run.renderers).toHaveLength(2);
		await run.drawing.stop();
		expect(run.last().destroys).toBe(1);
	});

	it('calls the scene too heavy when the lowest level is lost behind long work too', async () => {
		const run = setup();
		run.draw();
		await run.loseAfter(2030);
		expect(run.failures).toEqual([]);
		run.draw();
		await run.loseAfter(2041);
		expect(run.facts).toEqual([{ cause: 'too-heavy', losses: 2, milliseconds: 2041 }]);
	});

	it('does not call the scene too heavy behind short work, or before the lowest level was tried', async () => {
		const short = setup();
		for (let loss = 0; loss < 2; loss++) {
			short.draw();
			await short.loseAfter(LONG_WORK_MS - 1);
		}
		expect(short.facts).toEqual([{ cause: 'lost', losses: 2, milliseconds: LONG_WORK_MS - 1 }]);
		const first = setup(async () => {
			throw new Error('no adapter');
		});
		first.draw();
		await first.loseAfter(2030);
		expect(first.facts).toEqual([{ cause: 'lost', losses: 1, milliseconds: 2030 }]);
		const hold = setup(undefined, false);
		hold.draw();
		await hold.loseAfter(2030);
		expect(hold.facts).toEqual([{ cause: 'lost', losses: 1, milliseconds: 2030 }]);
	});

	it('calls the scene too heavy when the browser refuses a device after the lowest level was lost', async () => {
		let made = 0;
		const second = fakeRenderer();
		const run = setup(async () => {
			if (made++ > 0) throw new Error('no adapter');
			run.renderers.push(second);
			return second;
		});
		run.draw();
		await run.loseAfter(2030);
		run.draw();
		await second.finish(true);
		await run.loseAfter(2035);
		expect(run.failures[0]).toContain('no new GPU device started');
		expect(run.facts).toEqual([{ cause: 'too-heavy', losses: 2, milliseconds: 2035 }]);
	});

	it('measures no time for a frame from before the player left', async () => {
		const run = setup();
		run.draw();
		await run.loseAfter(2030);
		// The phone sleeps during the first frame of the lowest level, and the loss comes as it wakes,
		run.draw();
		await frames();
		Atomics.add(run.slots, Slot.Resumes, 1);
		await run.loseAfter(600_000);
		expect(run.facts).toEqual([{ cause: 'lost', losses: 2, milliseconds: undefined }]);
		// or while it still shows another app.
		const behind = setup();
		behind.draw();
		await behind.loseAfter(2030);
		behind.draw();
		Atomics.store(behind.slots, Slot.Hidden, 1);
		await behind.loseAfter(600_000);
		expect(behind.facts).toEqual([{ cause: 'lost', losses: 2, milliseconds: undefined }]);
	});

	it('measures a frame that the GPU got after the player came back', async () => {
		const run = setup();
		run.draw();
		await run.loseAfter(2030);
		run.draw();
		await frames();
		Atomics.add(run.slots, Slot.Resumes, 1);
		run.draw();
		await run.loseAfter(2030);
		expect(run.facts[0]?.cause).toBe('too-heavy');
	});

	it('keeps the lowest level for good when a loss follows the raise', async () => {
		const run = setup();
		run.loops[0]?.shown();
		run.last().lose('deadlock');
		await settle();
		await picture(run);
		const now = Math.trunc(performance.timeOrigin + performance.now()) | 0;
		Atomics.store(run.slots, Slot.LevelRaisedAt, now);
		run.last().lose('deadlock');
		await settle();
		expect(Atomics.load(run.slots, Slot.LossLevel)).toBe(2);
		expect(Atomics.load(run.slots, Slot.LevelRaisedAt)).toBe(0);
	});
});
