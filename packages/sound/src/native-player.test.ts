import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { SketchContext } from '@null3d/engine';
import type { NativeAudioHooks } from '@null3d/engine/host/services/audio';
import { CONNECT_MESSAGE, type ConnectData } from './layout';
import { NativePlayer } from './native-player';
import { createSound } from './sound';

/** The timers and frame callbacks that the player waits on, which each test runs by hand. */
let timers: Map<number, { wait: number; run: () => void }>;
let frames: (() => void)[];
let warnings: string[];
const own = {
	setTimeout: globalThis.setTimeout,
	clearTimeout: globalThis.clearTimeout,
	fetch: globalThis.fetch,
	warn: console.warn,
};

beforeEach(() => {
	timers = new Map();
	frames = [];
	warnings = [];
	let next = 1;
	Object.assign(globalThis, {
		setTimeout: (run: () => void, wait: number) => {
			timers.set(next, { wait, run });
			return next++;
		},
		clearTimeout: (id: number) => timers.delete(id),
		requestAnimationFrame: (run: () => void) => frames.push(run),
		cancelAnimationFrame: () => {
			frames = [];
		},
		fetch: async (file: string) =>
			new Response(new Uint8Array(8), { status: file === 'missing.wav' ? 404 : 200 }),
	});
	console.warn = (...said: unknown[]) => warnings.push(said.join(' '));
});
afterEach(() => {
	const { warn, ...globals } = own;
	Object.assign(globalThis, globals, {
		requestAnimationFrame: undefined,
		cancelAnimationFrame: undefined,
	});
	console.warn = warn;
});

/** Runs the waiting timers of `wait` milliseconds. */
function runTimers(wait: number): void {
	for (const [id, timer] of [...timers]) if (timer.wait === wait && timers.delete(id)) timer.run();
}
function runFrame(): void {
	for (const run of frames.splice(0)) run();
}
/** Lets the loads and the decodes that wait settle. */
async function settle(): Promise<void> {
	for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** A host whose hooks record each call, and a sketch's sounds that the player has taken. */
function start({ preset = 'medium', opens = true, capacity = 4 } = {}) {
	const calls: string[] = [];
	const host = { runs: true, plays: new Set<number>() };
	const note =
		(name: string) =>
		(...values: unknown[]) =>
			void calls.push(`${name} ${values.map((value) => JSON.stringify(value)).join(' ')}`);
	let clips = 0;
	const hooks: NativeAudioHooks = {
		start: () => {
			calls.push('start');
			if (!opens) throw new Error('no output');
		},
		table: (layout) => note('table')(layout.capacity),
		panning: note('panning'),
		copy: (table) => {
			calls.push(`copy ${table.length}`);
			return host.runs;
		},
		add: (id, kind, _first, count, _positional, _near, _far, _muffle, voices) =>
			note('add')(id, kind, count, voices),
		remove: note('remove'),
		free: note('free'),
		loop: note('loop'),
		shot: (voice, ...rest) => {
			host.plays.add(voice);
			note('shot')(voice, ...rest);
		},
		fade: (voice) => {
			note('fade')(voice);
			return host.plays.delete(voice);
		},
		decode: async () => ({
			clip: ++clips,
			frames: 48_000,
			sampleRate: 48_000,
			start: 0.25,
			end: 0.75,
		}),
		stats: () => ({
			...{ frames: 0, silentFrames: 0, peak: 0, underruns: 0 },
			...{ running: true, hrtf: false },
		}),
	};
	let onMessage: (type: string, data: unknown) => void = () => {};
	let onQuality: (quality: { preset: string }) => void = () => {};
	const setPreset = (changed: string) => onQuality({ preset: changed });
	const context = {
		time: { now: 0 },
		page: {
			onMessage: (handler: typeof onMessage) => {
				onMessage = handler;
				return () => {};
			},
		},
		quality: {
			preset,
			onChange(handler: (quality: { preset: string }) => void) {
				onQuality = handler;
				return () => {};
			},
		},
	} as unknown as SketchContext;
	const player = new NativePlayer(hooks);
	const sounds = () => {
		const sound = createSound(context, {
			listener: { getWorldPosition: () => {}, getWorldQuaternion: () => {} },
			capacity,
		});
		player.take((data: ConnectData) => onMessage(CONNECT_MESSAGE, data));
		return sound;
	};
	return { calls, host, sounds, setPreset, sound: sounds(), since: () => calls.splice(0) };
}

test('a loop plays from its own point of the file, once the file has loaded', async () => {
	const { sound, since } = start();
	expect(since()).toEqual(['start', 'table 4']);
	sound.loop({ file: 'a.wav' });
	expect(since()).toEqual(['add 1 0 1 [0]']);
	await settle();
	expect(since()).toEqual(['loop 0 1 0.25 0.75 0.25']);
	runFrame();
	runFrame();
	expect(since()).toEqual(['copy 36', 'copy 36']);
});

test('the voices of a group start at different points of one decoded file', async () => {
	const { sound, since } = start();
	sound.group({ file: 'a.wav', count: 3, voices: 2 });
	sound.loop({ file: 'a.wav' });
	await settle();
	const loops = since().filter((call) => call.startsWith('loop'));
	expect(loops.map((call) => call.split(' ').slice(1, 3))).toEqual([
		['0', '1'],
		['1', '1'],
		['2', '1'],
	]);
	expect(new Set(loops.map((call) => call.split(' ')[5])).size).toBe(3);
});

test('a play takes a copy of the table first, then starts after a short wait', async () => {
	const { sound, since } = start();
	const shot = sound.shot({ file: 'a.wav' });
	await settle();
	since();
	shot.play(1, 2, 3);
	await settle();
	expect(since()).toEqual(['copy 36', 'fade 0', 'shot 0 1 0.25 0.75 0.02']);
});

test('a play that replaces another waits for its fade, and the newest play wins', async () => {
	const { sound, since } = start();
	const shot = sound.shot({ file: 'a.wav', voices: 1 });
	shot.play(1, 0, 0);
	await settle();
	since();
	shot.play(2, 0, 0);
	shot.play(3, 0, 0);
	await settle();
	expect(since().filter((call) => call.startsWith('shot'))).toEqual([]);
	expect(timers.size).toBe(1);
	runTimers(60);
	expect(since()).toEqual(['copy 36', 'shot 0 1 0.25 0.75 0.02']);
});

test('a play is dropped while the output stands still', async () => {
	const { sound, since, host } = start();
	const shot = sound.shot({ file: 'a.wav', voices: 1 });
	await settle();
	host.runs = false;
	shot.play(1, 0, 0);
	await settle();
	expect(since().some((call) => call.startsWith('shot'))).toBe(false);
});

test('a removed sound keeps its voices for its fade, unless another sound takes them', async () => {
	const { sound, since } = start({ capacity: 40 });
	const [first, second] = [sound.loop({ file: 'a.wav' }), sound.loop({ file: 'a.wav' })];
	await settle();
	since();
	first.destroy();
	expect(since()).toEqual(['remove 1']);
	runTimers(200);
	expect(since()).toEqual(['free 0']);
	second.destroy();
	sound.group({ file: 'a.wav', count: 32, voices: 32 });
	since();
	runTimers(200);
	expect(since()).toEqual([]);
});

test('the next sound system of an app uses the same output and the same files', async () => {
	const { sound, sounds, since } = start();
	sound.loop({ file: 'a.wav' });
	await settle();
	sound.destroy();
	expect(frames).toEqual([]);
	since();
	sounds().loop({ file: 'a.wav' });
	await settle();
	const calls = since();
	expect(calls).not.toContain('start');
	expect(calls.find((call) => call.startsWith('loop'))).toStartWith('loop 1 1 ');
});

test('the two heaviest presets use the ear filters, from the first sound with a place on', () => {
	const { sound, since, setPreset } = start({ preset: 'ultra' });
	sound.loop({ file: 'a.wav', positional: false });
	expect(since()).toEqual(['start', 'table 4', 'add 1 0 1 [0]']);
	sound.loop({ file: 'a.wav' });
	expect(since()).toEqual(['panning true', 'add 2 0 1 [1]']);
	sound.loop({ file: 'a.wav' });
	expect(since()).toEqual(['add 3 0 1 [2]']);
	setPreset('high');
	expect(since()).toEqual([]);
	setPreset('low');
	expect(since()).toEqual(['panning false']);

	const light = start({ preset: 'low' });
	light.setPreset('high');
	expect(light.since()).toEqual(['start', 'table 4']);
	light.setPreset('medium');
	light.sound.loop({ file: 'a.wav' });
	expect(light.since()).toEqual(['add 1 0 1 [0]']);
	light.setPreset('high');
	expect(light.since()).toEqual(['panning true']);

	const closed = start({ preset: 'ultra', opens: false });
	closed.setPreset('low');
	expect(closed.since()).toEqual(['start']);
});

test('what the host cannot do is said once', async () => {
	const { sound } = start();
	sound.loop({ file: 'missing.wav' });
	sound.loop({ file: 'missing.wav' });
	await settle();
	expect(warnings).toHaveLength(1);
	expect(warnings[0]).toContain('missing.wav did not load: the server answered 404');

	const closed = start({ opens: false });
	closed.sound.loop({ file: 'a.wav' });
	closed.sound.destroy();
	closed.sounds().loop({ file: 'a.wav' });
	await settle();
	expect(closed.since()).toEqual(['start']);
	expect(warnings).toHaveLength(2);
	expect(warnings[1]).toContain('the audio could not start: no output');
});
