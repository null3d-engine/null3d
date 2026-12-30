// The clock that a tool drives in a scene: the text that it changes in a build's scripts, the frames
// that it lets a loop run, and the frames that a run of pictures orders. The loop here is a copy of
// the engine's own call in its shipped form. No browser runs.
import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInThisContext } from 'node:vm';
import { createCinematic } from '../../examples/lib/cinematic';
import { SHOTS } from '../../examples/showcase/creek/route';
import { FrameClock } from '../../packages/engine/src/sketch/clock';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';
import { flightLine, momentsApart, passCosts, pictureDifference, runLabel } from '../route-cost';
import {
	type Arrival,
	burstRuns,
	CHANNEL,
	FRAME_PERIOD,
	flightRuns,
	flightTimes,
	type Moment,
	momentOf,
	type Order,
	onStepClock,
	placeCamera,
	type Run,
	runsTo,
	serveOnStepClock,
	stepClock,
} from './step-clock';

const RUNNER = join(import.meta.dirname, '../../packages/engine/src/sketch/runner.ts');

const closing: (() => unknown)[] = [];
afterEach(async () => {
	for (const close of closing.splice(0)) await close();
	Reflect.deleteProperty(globalThis, '__null3dStepClock');
});

/** The clock's channel as a page holds it, and a call that runs an order and awaits its answer. */
function pageSide(name: string) {
	const channel = new BroadcastChannel(name);
	closing.push(() => channel.close());
	let id = 0;
	return {
		run: (runs: readonly Run[]) =>
			new Promise<Arrival>((resolve) => {
				const order: Order = { id: ++id, runs };
				channel.onmessage = ({ data }: MessageEvent<Order | Arrival>) => {
					if ('done' in data && data.done === order.id) resolve(data);
				};
				channel.postMessage(order);
			}),
		release: () => channel.postMessage({ id: ++id, runs: null } satisfies Order),
	};
}

/** A sketch loop on the clock, with the engine's own frame clock, whose frames take `frameMs`. */
function loop(name: string, frameMs: () => number) {
	const time = stepClock(name, 0);
	const clock = new FrameClock();
	const steps: number[] = [];
	const moment = (): Moment => ({ now: clock.now, frame: steps.length });
	let running = true;
	void (async () => {
		while (running) {
			clock.advance(await time(moment), 0);
			steps.push(clock.dt);
			await Bun.sleep(frameMs());
		}
	})();
	closing.push(() => {
		running = false;
	});
	return { steps, clock };
}

describe('the step clock', () => {
	it('runs the ordered frames alone, each with its own step, whatever the speed of the loop', async () => {
		for (const frameMs of [1, 9]) {
			const name = `steps-${frameMs}`;
			const page = pageSide(name);
			const sketch = loop(name, () => frameMs);
			await Bun.sleep(40);
			const stopped = await page.run([]);
			expect(stopped.frame).toBeGreaterThan(1);
			const there = await page.run([
				{ frames: 3, step: 0.2 },
				{ frames: 0, step: 9 },
				{ frames: 5, step: 1 / 60 },
				{ frames: 2, step: 0 },
			]);
			expect(there.frame).toBe(stopped.frame + 10);
			expect(there.now).toBeCloseTo(stopped.now + 0.6 + 5 / 60, 9);
			const ran = sketch.steps.slice(stopped.frame);
			expect(ran.map((step) => Math.round(step * 1e6))).toEqual(
				[0.2, 0.2, 0.2, ...Array(5).fill(1 / 60), 0, 0].map((step) => Math.round(step * 1e6)),
			);
			// No frame runs until the next order, so the picture of the last one stands.
			await Bun.sleep(60);
			expect(sketch.steps.length).toBe(there.frame);
		}
	});

	it('follows the computer again once released', async () => {
		const page = pageSide('release');
		const sketch = loop('release', () => 5);
		const { frame, now } = await page.run([]);
		await Bun.sleep(150);
		page.release();
		await Bun.sleep(80);
		expect(sketch.steps.length).toBeGreaterThan(frame + 3);
		expect(sketch.clock.now).toBeGreaterThan(now + 0.02);
		// The first frame takes no leap over the time that the clock stood.
		expect(sketch.steps[frame] as number).toBeLessThan(0.05);
	});
});

describe('a camera on the route', () => {
	/** A scene that plays the real camera code of the showcases in frames of `frameMs`. */
	function scene(name: string, frameMs: number) {
		const page = pageSide(name);
		const time = { now: 0, frame: 0 };
		const camera = new StandInCamera();
		const film = createCinematic(
			{
				input: {
					wasPressed: () => false,
					isDown: () => false,
					pointer: { wheel: 0, pinch: 0, buttons: 0, x: 0, y: 0, locked: false, isTouch: false },
					touches: [],
				},
				time,
				page: { post: () => {}, onMessage: () => () => {} },
				engine: { viewport: { width: 1512, height: 860, pixelRatio: 2 } },
				scene: { raycast: () => false },
			} as never,
			camera as never,
			{ shots: SHOTS, target: [0, 5, 0] },
		);
		const moment = () => momentOf({ time, scene: { activeCamera: camera } });
		const next = stepClock(name, 0);
		const clock = new FrameClock();
		let running = true;
		closing.push(() => {
			running = false;
		});
		void (async () => {
			while (running) {
				clock.advance(await next(moment), 0);
				time.now = clock.now;
				time.frame++;
				film.update(clock.dt);
				await Bun.sleep(frameMs);
			}
		})();
		const stage = {
			freeze: () => page.run([]),
			// A message takes a while to reach the scene, and frames may run in between.
			post: async (_: string, value: string) => {
				await Bun.sleep(12);
				film.select(value);
			},
		};
		return { page, stage };
	}

	it('stands at one place in every run, whatever the speed and the time of the load', async () => {
		const seen: Moment[] = [];
		for (const [frameMs, loadMs] of [
			[2, 30],
			[17, 170],
		] as const) {
			const { page, stage } = scene(`place-${frameMs}`, frameMs);
			await Bun.sleep(loadMs);
			await placeCamera(stage, 40, true);
			const loaded = await page.run([{ frames: 1, step: 0 }]);
			seen.push(loaded);
			// The camera cuts away for the time before the steady seconds, and back.
			const [wait, steady] = runsTo(loaded, 120, 60) as [Run, Run];
			await placeCamera(stage, 70, true);
			const away = await page.run([{ ...wait, frames: 40 + frameMs }]);
			expect(momentsApart({ ...loaded, camera: away.camera ?? [] }, loaded)).toContain('m and');
			await placeCamera(stage, 40, true);
			await page.run([{ ...steady, frames: 30 }]);
			seen.push(await page.run([{ frames: 1, step: 0 }]));
			// A flight ends where the camera stands.
			await placeCamera(stage, 39.5, false);
			seen.push(await page.run([{ frames: 30, step: 1 / 60 }]));
		}
		const cameras = seen.map(({ camera }) => camera as number[]);
		expect(cameras.map((camera) => camera.length)).toEqual(Array(6).fill(7));
		for (let k = 0; k < 3; k++) expect(cameras[k + 3]).toEqual(cameras[k] as number[]);
		const [stands, stood, arrived] = cameras as [number[], number[], number[]];
		for (const other of [stood, arrived])
			for (let c = 0; c < 3; c++) expect(other[c]).toBeCloseTo(stands[c] as number, 2);
	});
});

describe('the frame times of a flight', () => {
	const frame = (intervalMs: number, first = false) => ({ intervalMs, first });

	it('counts the same part of the route at every speed, without the frame before the start', () => {
		for (const ms of [10, 100, 200]) {
			const times = flightTimes([frame(9000, true), ...Array(700).fill(frame(ms))], 4);
			expect(times.frames).toBe(4000 / ms);
			expect(times.mean).toBeCloseTo(ms, 9);
			expect([times.median, times.p95, times.worst]).toEqual([ms, ms, ms]);
			expect(times.flown).toBeCloseTo(4, 9);
		}
	});

	it('names the longest frame and its place, and what the route did not fly', () => {
		const frames = [frame(5, true), ...Array(100).fill(frame(10)), frame(750), frame(10)];
		const times = flightTimes(frames, 5);
		expect(times.mean).toBeCloseTo(1760 / 102, 9);
		expect([times.median, times.worst, times.frames]).toEqual([10, 750, 102]);
		expect(times.worstAt).toBeCloseTo(1, 9);
		// The route stands still for what a frame takes past the engine's longest step.
		expect(times.flown).toBeCloseTo(1.26, 9);
		expect(flightLine(frames, 97, 5)).toContain('ONLY 1.3 s');
		expect(flightLine(frames, 97, 5)).toContain('750.0 at worst, 98.0 s into the route');
		expect(flightLine(frames, 97, 1.2)).not.toContain('ONLY');
		expect(() => flightTimes([frame(5, true)], 5)).toThrow('no two frames');
	});
});

describe('the changed scripts', () => {
	it("changes the engine's own frame loop, and no other script", () => {
		const loop = readFileSync(RUNNER, 'utf8');
		expect(loop.match(/\.step\(performance\.now\(\)\)/g)).toHaveLength(1);
		const changed = onStepClock(loop);
		expect(changed).not.toContain('step(performance.now())');
		expect(changed).toContain('const published = sketch.step(await(');
		// The loop's function must be asynchronous, or the script would not parse.
		expect(new Bun.Transpiler({ loader: 'ts' }).transformSync(changed)).toContain(CHANNEL);
		const other = 'e.step(t);performance.now();e.step(performance.now()-t)';
		expect(onStepClock(other)).toBe(other);
	});

	it('works in the shipped form of the loop', async () => {
		const page = pageSide(CHANNEL);
		const text = onStepClock(
			'(async(e,s)=>{for(;s.on;){let n=e.step(performance.now());s.seen.push(n),await Bun.sleep(1)}})',
		);
		const time = { now: 0, frame: 0 };
		const sketch = {
			context: { time, scene: { activeCamera: new StandInCamera() } },
			step: (at: number) => {
				time.frame++;
				time.now = at;
				return at;
			},
		};
		const state = { on: true, seen: [] as number[] };
		closing.push(() => {
			state.on = false;
		});
		void runInThisContext(text)(sketch, state);
		await Bun.sleep(20);
		const stopped = await page.run([]);
		const there = await page.run([{ frames: 4, step: 0.01 }]);
		expect(there.frame).toBe(stopped.frame + 4);
		expect(there.now - stopped.now).toBeCloseTo(40, 6);
		expect(there.camera).toEqual([0, 0, 0, 0, 0, 0, 1]);
	});

	it('serves a build with its loop changed and every other file as it is', async () => {
		const files: Record<string, [string, string]> = {
			'/a.js': ['text/javascript', 'async e=>{e.step(performance.now())}'],
			'/b.js': ['text/javascript', 'e.step(1)'],
			'/c.wasm': ['application/wasm', 'step(performance.now())'],
		};
		const build = Bun.serve({
			port: 0,
			fetch(request) {
				const { pathname, search } = new URL(request.url);
				const file = files[pathname];
				if (!file) return new Response(`no ${pathname}${search}`, { status: 404 });
				return new Response(Bun.gzipSync(file[1]), {
					headers: {
						'content-type': file[0],
						'content-encoding': 'gzip',
						'cross-origin-opener-policy': 'same-origin',
					},
				});
			},
		});
		closing.push(() => build.stop(true));
		const stepped = serveOnStepClock(`http://localhost:${build.port}`);
		closing.push(() => stepped.stop());
		const get = async (path: string) => {
			const answer = await fetch(stepped.url + path);
			return { answer, text: await answer.text() };
		};
		const loop = await get('/a.js');
		expect(loop.text).toContain(CHANNEL);
		expect(loop.answer.headers.get('cross-origin-opener-policy')).toBe('same-origin');
		expect(loop.answer.headers.get('content-type')).toContain('text/javascript');
		expect((await get('/b.js')).text).toBe('e.step(1)');
		expect((await get('/c.wasm')).text).toBe('step(performance.now())');
		const missing = await get('/d.js?x=1');
		expect([missing.answer.status, missing.text]).toEqual([404, 'no /d.js?x=1']);
		expect(stepped.changed).toEqual(['/a.js']);
	});
});

describe('the frames of a run of pictures', () => {
	const after = (at: Moment, runs: readonly Run[]) => ({
		now: runs.reduce((now, run) => now + run.frames * run.step, at.now),
		frame: runs.reduce((frame, run) => frame + run.frames, at.frame),
	});

	it('ends at one time and one turn, however long the scene loaded and at any step', () => {
		for (const at of [
			{ now: 4.1, frame: 40 },
			{ now: 61.37, frame: 5003 },
			{ now: 116.9999, frame: 255 },
		])
			for (const fps of [10, 60, 120]) {
				const runs = runsTo(at, 120, fps);
				const there = after(at, runs);
				expect(there.now).toBeCloseTo(120, 9);
				expect(there.frame % FRAME_PERIOD).toBe(0);
				expect(Math.max(...runs.map(({ step }) => step))).toBeLessThanOrEqual(0.25);
				expect(runs.at(-1)).toEqual({ frames: 3 * fps, step: 1 / fps });
			}
	});

	it('refuses a time that the scene has passed', () => {
		expect(() => runsTo({ now: 118, frame: 7 }, 120, 60)).toThrow('--clock');
	});

	it('flies every frame of a flight, and ends each part in a picture', () => {
		for (const [fps, pictures] of [
			[60, 6],
			[10, 7],
		] as const) {
			const parts = flightRuns(3, fps, pictures);
			expect(parts).toHaveLength(pictures);
			expect(after({ now: 0, frame: 0 }, parts).frame).toBe(3 * fps);
			expect(parts.every(({ frames, step }) => frames > 0 && step === 1 / fps)).toBe(true);
		}
		expect(() => flightRuns(3, 10, 31)).toThrow('30 frames');
	});

	it('flies a burst on and then stops at each of its last frames', () => {
		const runs = burstRuns(3, 60, 16);
		expect(runs[0]?.frames).toBe(164);
		expect(runs).toHaveLength(17);
		expect(runs.slice(1).every(({ frames }) => frames === 1)).toBe(true);
		expect(() => burstRuns(0.1, 60, 6)).toThrow('6 frames');
	});
});

describe('a pair of pictures', () => {
	it('names what a run drew, so two runs into one folder keep their pictures', () => {
		const run = { scene: 'creek', preset: 'high', at: 90, query: '', step: 60 };
		const labels = [
			run,
			{ ...run, preset: 'medium' },
			{ ...run, query: 'without=trees' },
			{ ...run, hour: '17.6' },
			{ ...run, step: 10 },
		].map(runLabel);
		expect(new Set(labels).size).toBe(labels.length);
		expect(labels.every((label) => /^[\w.=-]+$/.test(label))).toBe(true);
	});

	it('counts the pixels that differ, and those that differ by more than a rounding', () => {
		const a = Uint8Array.from([10, 10, 10, 255, 20, 20, 20, 255, 0, 0, 0, 255, 9, 9, 9, 255]);
		const b = Uint8Array.from([10, 12, 10, 255, 20, 20, 26, 255, 0, 0, 0, 255, 9, 9, 9, 0]);
		expect(pictureDifference(a, b)).toEqual({ any: 0.5, seen: 0.25, mean: 8 / 12, most: 6 });
	});

	it('names two pictures that show other moments', () => {
		const at = { now: 120, frame: 512 };
		expect(momentsApart(at, { now: 120 + 1e-9, frame: 1024 })).toBeUndefined();
		expect(momentsApart(at, { now: 120.02, frame: 512 })).toContain('120.0200');
		expect(momentsApart(at, { now: 120, frame: 513 })).toContain('turns');
		expect(momentsApart(at, undefined)).toContain('no moment');
		const camera = [100, 50, -20, 0, 0, 0, 1];
		const from = { ...at, camera };
		expect(momentsApart(from, { ...at, camera: [...camera] })).toBeUndefined();
		expect(momentsApart(from, { ...at, camera: [100, 50.02, -20, 0, 0, 0, 1] })).toContain(
			'0.0200 m',
		);
		expect(momentsApart(from, { ...at, camera: [100, 50, -20, 0, 1e-4, 0, 1] })).toContain(
			'degrees',
		);
	});
});

describe('the cost of a pass', () => {
	const ms = (count: number, value: number) => ({
		count,
		median: value,
		p95: value,
		p99: value,
		min: value,
		max: value,
		mean: value,
	});

	it('counts a pass that skips frames against the opaque pass, which the timer times in turns', () => {
		const costs = passCosts({
			gpuPassMs: [
				{ name: 'still cascade 1', ms: ms(5, 8) },
				{ name: 'opaque', ms: ms(100, 10) },
				{ name: 'between passes', ms: ms(100, 1) },
			],
		});
		expect(costs).toEqual([
			{ name: 'opaque', perFrame: 10, whenRun: 10, share: 1 },
			{ name: 'still cascade 1', perFrame: 0.4, whenRun: 8, share: 0.05 },
		]);
	});
});
