// A clock that a tool drives in a scene of the production build. The engine's sketch loop gives each
// frame the computer's time, so two builds of different speed never draw the same frame. The tool
// serves the build through a proxy that changes one call: the loop asks this clock for its time. The
// clock passes the computer's time on until a tool orders frames. It then runs exactly those frames,
// each with the step that the order names, and stops the loop until the next order. A stopped scene
// keeps its last frame in the canvas, so a picture shows the frame that the order ended on.
//
// The change is in what the page loads and not in the engine, so it works on a build of any commit
// whose loop holds that call.

/** The channel on which the page and the thread of the sketch talk. */
export const CHANNEL = 'null3d-step-clock';

/** The milliseconds that the clock waits before each ordered frame, in which the jobs of the frame
 * before it answer. The loop's own speed then changes nothing in the picture. */
const JOBS_MS = 25;

/** Some frames in a row, each `step` seconds long. */
export interface Run {
	frames: number;
	step: number;
}

/** What the page asks of the clock: frames to run and then stop, or no frames to follow time again. */
export interface Order {
	id: number;
	runs: readonly Run[] | null;
}

/** Where a sketch stands: its own time in seconds, and the number of its last frame. */
export interface Moment {
	now: number;
	frame: number;
	/** The place of the camera that the canvas shows, x, y and z, then its rotation's quaternion. */
	camera?: readonly number[];
}

/** The clock's answer once the frames of an order have run. */
export interface Arrival extends Moment {
	done: number;
}

/**
 * The clock of the sketch's thread, as a function that gives each frame its time in ms and waits
 * while no frame may run. It travels to the page as text, so it uses nothing from outside its body.
 */
export function stepClock(
	name: string,
	jobsMs: number,
): (moment: () => Moment) => Promise<number> | number {
	const channel = new BroadcastChannel(name);
	let order: Order | undefined;
	let run = 0;
	let frame = 0;
	let told = false;
	let time = 0;
	/** How far the computer's time stands ahead of the clock, in ms. */
	let late = 0;
	let wake: (() => void) | undefined;
	channel.onmessage = ({ data }: MessageEvent<Order | Arrival>) => {
		if (!('runs' in data)) return;
		// A clock let go runs on from where it stood, so the first frame takes no leap.
		if (order && !data.runs) late = performance.now() - time;
		order = data.runs ? data : undefined;
		run = 0;
		frame = 0;
		told = false;
		wake?.();
	};
	const live = () => {
		time = performance.now() - late;
		return time;
	};
	const ordered = async (moment: () => Moment): Promise<number> => {
		while (order?.runs) {
			const next = order.runs[run];
			if (next && frame < next.frames) {
				frame++;
				await new Promise((resolve) => setTimeout(resolve, jobsMs));
				time += next.step * 1000;
				return time;
			}
			if (next) {
				run++;
				frame = 0;
				continue;
			}
			if (!told) channel.postMessage({ done: order.id, ...moment() });
			told = true;
			await new Promise<void>((resolve) => {
				wake = resolve;
			});
		}
		return live();
	};
	return (moment) => (order ? ordered(moment) : live());
}

/** The call in which the engine's pipelined loop gives a frame the computer's time. */
const LOOP_CALL = /([\w$]+)\.step\(performance\.now\(\)\)/g;

/** The parts of a sketch's context that tell its moment. */
interface MomentContext {
	time: { now: number; frame: number };
	scene?: {
		activeCamera?: {
			getPosition(out: number[]): unknown;
			getRotation(out: number[]): unknown;
		};
	};
}

/** Where the sketch of `context` stands. It travels to the page as text, as the clock does. */
export function momentOf({ time, scene }: MomentContext): Moment {
	const camera = scene?.activeCamera;
	if (!camera) return { now: time.now, frame: time.frame };
	const [place, turn] = [
		[0, 0, 0],
		[0, 0, 0, 1],
	];
	camera.getPosition(place);
	camera.getRotation(turn);
	return { now: time.now, frame: time.frame, camera: [...place, ...turn] };
}

/** A script of the build with its frame loop on the step clock, or the same text without a loop. */
export function onStepClock(script: string): string {
	return script.replace(
		LOOP_CALL,
		(_, sketch: string) =>
			`${sketch}.step(await(globalThis.__null3dStepClock??=(${stepClock})(${JSON.stringify(CHANNEL)},${JOBS_MS}))(()=>(${momentOf})(${sketch}.context)))`,
	);
}

/** What a tool needs of a page to place the camera of its scene. */
export interface Stage {
	/** Stops the scene's clock, and answers once no frame runs. */
	freeze(): Promise<unknown>;
	/** Sends the scene a message, as the page's controls do. */
	post(name: string, value: string): Promise<unknown>;
}

/**
 * Puts the camera at `seconds` of the route, where it stays, or flies on from there. The scene's
 * clock stops first and stays stopped: a camera that takes its place while frames run flies on until
 * the message that halts it comes, which takes another time in every run.
 */
export async function placeCamera(stage: Stage, seconds: number, stays: boolean): Promise<void> {
	await stage.freeze();
	// Only an Auto camera takes a time in the route.
	await stage.post('camera', 'Auto');
	await stage.post('camera', String(seconds));
	if (stays) await stage.post('camera', 'Manual');
}

/** A server that passes a build's server on, with the build's frame loop on the step clock. */
export interface StepServer {
	url: string;
	/** The scripts so far whose frame loop changed. */
	changed: readonly string[];
	stop(): Promise<void>;
}

/** Serves the build at `upstream` with its frame loop on the step clock. */
export function serveOnStepClock(upstream: string): StepServer {
	const changed: string[] = [];
	const server = Bun.serve({
		port: 0,
		// A scene's largest files take longer than Bun's own limit of ten seconds on a busy computer.
		idleTimeout: 0,
		async fetch(request) {
			const { pathname, search } = new URL(request.url);
			const asked = new Headers(request.headers);
			asked.delete('host');
			// The page takes the whole script, never the note that its older copy still holds.
			for (const name of ['if-none-match', 'if-modified-since']) asked.delete(name);
			const answer = await fetch(upstream + pathname + search, {
				method: request.method,
				headers: asked,
			});
			const headers = new Headers(answer.headers);
			// `fetch` has unpacked the body, so the names of its packing and its length no longer hold.
			for (const name of ['content-encoding', 'content-length', 'transfer-encoding', 'connection'])
				headers.delete(name);
			const { status } = answer;
			if (!pathname.endsWith('.js')) return new Response(answer.body, { status, headers });
			const script = await answer.text();
			const text = onStepClock(script);
			if (text !== script) changed.push(pathname);
			return new Response(text, { status, headers });
		},
	});
	return {
		url: `http://localhost:${server.port}`,
		changed,
		stop: () => server.stop(true),
	};
}

/** The longest step that the engine's clock gives a frame, in seconds. */
const LONGEST_STEP = 0.25;
/** Seconds of steady steps before a picture, in which the wind, the water and the cloth settle. */
export const WARM_SECONDS = 3;
/** The frame numbers of all pictures leave no rest by this number, so each work that takes turns by
 * the frame's number stands at the same turn. */
export const FRAME_PERIOD = 256;

/**
 * The frames that bring a sketch from `at` to `clock` seconds, at a frame number that
 * `FRAME_PERIOD` divides: long steps first, then `WARM_SECONDS` of steps at `fps` frames a second.
 */
export function runsTo(at: Moment, clock: number, fps: number): Run[] {
	const warm = Math.round(WARM_SECONDS * fps);
	const left = clock - at.now - warm / fps;
	if (left < 0)
		throw new Error(
			`the scene already stands at ${at.now.toFixed(1)} s, so its pictures need a later time: give --clock ${Math.ceil(at.now + WARM_SECONDS + 30)} to both builds`,
		);
	const least = Math.max(1, Math.ceil(left / LONGEST_STEP));
	const past = (at.frame + least + warm) % FRAME_PERIOD;
	const frames = least + (past === 0 ? 0 : FRAME_PERIOD - past);
	return [
		{ frames, step: left / frames },
		{ frames: warm, step: 1 / fps },
	];
}

/** The frames of each part of a flight of `seconds` at `fps` that ends in one of `pictures`. */
export function flightRuns(seconds: number, fps: number, pictures: number): Run[] {
	const frames = Math.round(seconds * fps);
	if (pictures > frames)
		throw new Error(`a flight of ${frames} frames holds no ${pictures} pictures`);
	return Array.from({ length: pictures }, (_, k) => ({
		frames: Math.round(((k + 1) * frames) / pictures) - Math.round((k * frames) / pictures),
		step: 1 / fps,
	}));
}

/** The steps of a flight of `seconds` whose last `pictures` frames each stop for a picture. */
export function burstRuns(seconds: number, fps: number, pictures: number): Run[] {
	const frames = Math.round(seconds * fps);
	if (pictures >= frames)
		throw new Error(`a flight of ${frames} frames holds no row of ${pictures}`);
	const one = { frames: 1, step: 1 / fps };
	return [{ ...one, frames: frames - pictures }, ...Array.from({ length: pictures }, () => one)];
}

/** A frame of a flight, as a measurement of the engine lists it. */
export interface FlownFrame {
	intervalMs: number;
	/** True for the first frame of the measurement, whose interval began before it. */
	first: boolean;
}

/** The time between the frames of a flight, in ms, over one part of the route. */
export interface FlightTimes {
	frames: number;
	mean: number;
	median: number;
	/** The interval that 95 of 100 frames keep under. */
	p95: number;
	worst: number;
	/** Seconds of the part at which the longest interval began. */
	worstAt: number;
	/** The seconds of the route that the flight flew, at most those asked for. */
	flown: number;
}

/**
 * The frame times of the first `seconds` of the route that a flight flew. The route stands still for
 * what a frame takes past the engine's longest step, so the part ends by the route's clock and not
 * by the computer's: two builds then time the same part.
 */
export function flightTimes(frames: readonly FlownFrame[], seconds: number): FlightTimes {
	const taken: number[] = [];
	let [flown, worst, worstAt] = [0, 0, 0];
	for (const { intervalMs, first } of frames) {
		if (first) continue;
		// The rounding of many steps must not add a frame.
		if (flown >= seconds - 1e-6) break;
		if (intervalMs > worst) [worst, worstAt] = [intervalMs, flown];
		taken.push(intervalMs);
		flown += Math.min(intervalMs / 1000, LONGEST_STEP);
	}
	if (taken.length === 0) throw new Error('the flight showed no two frames');
	const sorted = taken.toSorted((a, b) => a - b);
	const share = (part: number) =>
		sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] as number;
	return {
		frames: taken.length,
		mean: taken.reduce((sum, ms) => sum + ms, 0) / taken.length,
		median: share(0.5),
		p95: share(0.95),
		worst,
		worstAt,
		flown: Math.min(flown, seconds),
	};
}
