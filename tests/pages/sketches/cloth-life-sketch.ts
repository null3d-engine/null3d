// The cloth of the page cloth-life.html, one part for each message of the page. `ride` moves a flag
// in every frame and reports where its solved mesh stood and where its free end was drawn, as the
// shader draws it. `steady` is the same ride with no slow frame and no busy worker on purpose, on a
// clock that moves by one even step in each frame. `churn` makes and removes more pieces than the
// material table holds, then whole cloth systems. `crowd` stands flags too far away for the solver.
import { type Cloth, createCloth } from '@null3d/cloth';
import { defineSketch, type InstanceBatch, runTask, type Task } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const SPEED = 5;
/** The frames of a ride, and the frames before it whose answer the page reads. */
const RIDE_FRAMES = Number(params.get('rideFrames') ?? 240);
const SETTLE_FRAMES = Number(params.get('settleFrames') ?? 90);
/** The frames of the crowd that draws before it reports. */
const CROWD_FRAMES = Number(params.get('crowdFrames') ?? 60);
/** The least that the hem moves when the ball pushes it, and the most it may stand from its place
 * before it, in meters, as the spec checks them. */
const PUSHED = 0.15;
const RETURNED = 0.05;
/** How long a touch stage waits past its frames for the hem, in seconds. */
const PATIENCE = 5;
/** The share of the touch's time that the page runs, or 1. */
const TOUCH_SPEED = Number(params.get('touchSpeed') ?? 1);
/** The frames of the ride that take long on purpose, and their time in ms. */
const SLOW: Record<number, number> = {
	[Math.round((RIDE_FRAMES * 150) / 240)]: 100,
	[Math.round((RIDE_FRAMES * 180) / 240)]: 500,
};
/** The frame of the ride after which other work holds the job workers, and for how many ms. */
const BUSY = { frame: Math.round((RIDE_FRAMES * 210) / 240), ms: 800 };
/**
 * How far the steady ride's clock moves in each frame, in seconds: half a step of the solver, which
 * runs 30 a second. On the page's own clock a slow frame spans several steps. The time between the
 * solved shapes then stays at an end of its range, so what hangs moves on answers alone, and a slow
 * machine draws a sound lantern as it draws a broken one.
 */
const EVEN_STEP = 1 / 60;
const BUSY_TASK: Task = { name: 'busy', script: new URL('./busy-task.ts', import.meta.url) };
/** The pieces that `churn` makes in a frame, and its frames. */
const EACH = 60;
const CHURN_FRAMES = 20;
const SYSTEMS = 20;

export interface Ride {
	/** The frames that drew the solved mesh. */
	solved: number;
	/** How far the solved mesh stood from its pole, at most. */
	apart: number;
	/** The number of a new far piece's lean, before any answer. */
	born: number;
	/** Where a lantern on a rope that moves too lies from the rope's middle, along the way. */
	lantern: number[];
	/** The time between the solved shapes in each frame, in steps, and the answers up to it. */
	alpha: number[];
	answers: number[];
	/** The free end's place from the pole in each frame, in meters along the way, and its time. */
	end: number[];
	at: number[];
}

export default defineSketch((ctx) => {
	const { scene, time, page, geometry, textures } = ctx;
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], castShadows: true });
	const camera = scene.createPerspectiveCamera({
		position: [0, 2, 8],
		target: [0, 2, 0],
		far: 400,
	});
	scene.setActiveCamera(camera);

	// What the add-on gives the engine for its solved meshes, which the ride and the touch read.
	const slots: { batch: InstanceBatch; end: number; rest: number; z: number; at: number[] }[] = [];
	let alpha = 0;
	/** How often a solved mesh took an answer of the solver. */
	let answers = 0;
	/** Picks the vertex to watch, from its place: the one with the largest number. */
	let watching: ((x: number, y: number, z: number) => number) | undefined;
	let lanterns: InstanceBatch | undefined;
	const lantern = geometry.box({ width: 0.2, height: 0.2, depth: 0.2 });
	const { fromArrays } = geometry;
	const ends = new WeakMap<object, { batch?: InstanceBatch; end: number; rest: number }>();
	geometry.fromArrays = (options) => {
		const mesh = fromArrays.call(geometry, options);
		if (!watching) return mesh;
		const p = options.positions as Float32Array;
		const place = (v: number) => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]] as [number, number, number];
		let end = 0;
		for (let v = 0; v < p.length / 3; v++)
			if (watching(...place(v)) > watching(...place(end))) end = v;
		const slot = { end, rest: p[end * 3] as number, z: 0, at: [0, 0, 0] } as (typeof slots)[number];
		const back = p[end * 3 + 2] as number;
		ends.set(mesh, slot);
		const { updateVertices } = mesh;
		mesh.updateVertices = (name, values, ...rest) => {
			if (name === 'targets') {
				answers++;
				const packed = values[end * 4 + 3] as number;
				slot.at[0] = values[end * 4] as number;
				slot.z = back + (values[end * 4 + 2] as number);
				slot.at[2] = ((Math.floor(packed / 4096) - 2048) / 2047) * 0.3;
			}
			if (name === 'tangents') slot.at[1] = (values[end * 4] as number) / 32767;
			updateVertices.call(mesh, name, values, ...rest);
		};
		slots.push(slot);
		return mesh;
	};
	const createInstances = scene.createInstances.bind(scene) as (...a: unknown[]) => InstanceBatch;
	(scene as { createInstances: unknown }).createInstances = (mesh: object, ...rest: unknown[]) => {
		const batch = createInstances(mesh, ...rest);
		const slot = ends.get(mesh);
		if (slot) slot.batch = batch;
		if (mesh === lantern) lanterns = batch;
		return batch;
	};
	const { shader } = ctx.materials;
	(ctx.materials as { shader: unknown }).shader = (options: Parameters<typeof shader>[0]) => {
		const material = shader.call(ctx.materials, options);
		const setUniform = material.setUniform as (name: string, value: number[]) => void;
		(material as { setUniform: unknown }).setUniform = (name: string, value: number[]) => {
			if (name === 'alpha') alpha = value[0] as number;
			setUniform.call(material, name, value);
		};
		return material;
	};

	let cloth: Cloth | undefined;
	let part: (() => void) | undefined;
	/**
	 * Moves a flag and a rope at an even speed. A `hard` ride runs on the page's clock and has slow
	 * frames and busy workers. The other one gives the cloth a clock of even steps.
	 */
	const ride = (name: string, hard: boolean) => {
		const even = { now: time.now, dt: EVEN_STEP, held: false };
		const clock: { readonly now: number } = hard ? time : even;
		const own: typeof ctx = hard ? ctx : Object.create(ctx, { time: { value: even } });
		slots.length = 0;
		watching = (x) => x;
		cloth = createCloth(own, { camera, air: { speed: 4, heading: Math.PI, gust: 0 } });
		const flag = cloth.flag({ at: [0, 3, 0] });
		watching = undefined;
		const rope = cloth.rope({
			from: [-2, 1.5, 0],
			to: [2, 1.5, 0],
			sag: 0.5,
			hang: { mesh: lantern, material: ctx.materials.standard({}), count: 1 },
		});
		const born = (slots[0] as (typeof slots)[number]).batch.values?.[0] as number;
		const from = clock.now;
		const rode: Ride = {
			solved: 0,
			apart: 0,
			born,
			lantern: [],
			alpha: [],
			answers: [],
			end: [],
			at: [],
		};
		const settle = SETTLE_FRAMES;
		let frame = 0;
		let x = 0;
		let now = 0;
		// The hard ride holds the job workers for several frame times, and the ride does not end
		// until they are free, so they cannot spill into the touch part.
		let previous = performance.now();
		let busyUntil = 0;
		// What the frame before drew, once its answers and its clock are in.
		const read = () => {
			const solved = slots[1] as (typeof slots)[number];
			if (Math.hypot(...solved.at) === 0) return;
			rode.solved++;
			const stands = solved.batch.positions[0] as number;
			rode.apart = Math.max(rode.apart, Math.abs(stands - x));
			const [start, moved, curve] = solved.at as [number, number, number];
			rode.end.push(stands - x + solved.rest + start + alpha * (moved + 0.5 * alpha * curve));
			rode.at.push(now);
			rode.lantern.push((lanterns?.positions[0] as number) - x);
			rode.alpha.push(alpha);
			rode.answers.push(answers);
		};
		return () => {
			const wall = performance.now();
			const gap = wall - previous;
			previous = wall;
			if (frame++ > settle) read();
			const until = wall + (hard ? (SLOW[frame] ?? 0) : 0);
			while (performance.now() < until);
			if (hard && frame === BUSY.frame) {
				// Hold the workers for several frames, so a slow machine still sees them held.
				const ms = Math.min(5000, Math.max(BUSY.ms, gap * 12));
				busyUntil = Date.now() + ms;
				for (let k = 0; k < navigator.hardwareConcurrency; k++) void runTask(BUSY_TASK, busyUntil);
			}
			if (frame > settle + RIDE_FRAMES && Date.now() > busyUntil + 50) {
				cloth?.destroy();
				cloth = undefined;
				page.post(name, rode);
				part = undefined;
				return;
			}
			if (!hard) even.now += EVEN_STEP;
			now = clock.now;
			x = SPEED * (now - from);
			flag.move({ at: [x, 3, 0] });
			rope.move({ from: [x - 2, 1.5, 0], to: [x + 2, 1.5, 0] });
			camera.setPosition(x, 2, 8);
		};
	};
	const parts: Record<string, () => () => void> = {
		ride: () => ride('ride', true),
		steady: () => ride('steady', false),
		touch() {
			slots.length = 0;
			watching = (x, y) => -y - Math.abs(x);
			camera.setPosition(0, 2, 8);
			cloth = createCloth(ctx, { camera, air: { speed: 0, gust: 0 } });
			cloth.sheet({
				corners: [
					[-0.5, 2.5, 0],
					[0.5, 2.5, 0],
					[0.5, 1.5, 0],
					[-0.5, 1.5, 0],
				],
				pins: 'topEdge',
			});
			watching = undefined;
			const ball = (z: number) => ({ sphere: { at: [0, 1.6, z] as const, radius: 0.3 } });
			const pusher = cloth.collider(ball(-2));
			const start = time.now;
			const z: number[] = [];
			let frames = 0;
			let pressed = 0;
			/** When a stage began to wait for the hem, or 0 before its gates passed. */
			let pushedWait = 0;
			let returnedWait = 0;
			let destroyedAt = 0;
			const placedAt = 1.5 * TOUCH_SPEED;
			const arrivesAt = 3.5 * TOUCH_SPEED;
			const pushedAt = 5 * TOUCH_SPEED;
			const afterDestroy = 3;
			return () => {
				const now = time.now - start;
				const hem = (slots[1] as (typeof slots)[number]).z;
				// The ball comes from behind, stands in the cloth's way, and goes. Each stage also
				// waits a few frames, so a slow frame that jumps the clock cannot skip a stage.
				if (z.length === 0 && now > placedAt) {
					z.push(hem);
					frames = 0;
				}
				if (z.length === 1) {
					frames++;
					pusher.move(ball(Math.min(0, now - arrivesAt)));
					if (now > arrivesAt) pressed++;
					if (now > pushedAt && frames >= 24 && pressed >= 24) {
						// The pushed sample waits until the hem has moved past the push threshold,
						// with a bounded wait for a solver that answers late.
						if (pushedWait === 0) pushedWait = now;
						if (hem - (z[0] as number) > PUSHED || now - pushedWait > PATIENCE) {
							z.push(hem);
							pusher.destroy();
							destroyedAt = now;
							frames = 0;
						}
					}
				}
				if (z.length === 2) {
					frames++;
					if (now > destroyedAt + afterDestroy && frames >= 24) {
						// The return sample waits until the hem is back within the return threshold,
						// with a bounded wait for a sheet that settles slowly.
						if (returnedWait === 0) returnedWait = now;
						if (Math.abs(hem - (z[0] as number)) < RETURNED || now - returnedWait > PATIENCE) {
							page.post('touch', [...z, hem]);
							cloth?.destroy();
							cloth = undefined;
							part = undefined;
						}
					}
				}
			};
		},
		churn() {
			cloth = createCloth(ctx, { camera });
			const refusals: string[] = [];
			const refused = (call: () => unknown) => {
				try {
					call();
					refusals.push('');
				} catch (e) {
					refusals.push((e as Error).message);
				}
			};
			refused(() => createCloth(ctx, { camera }));
			cloth.flag({ at: [0, 3, 0] });
			let frame = 0;
			let bytes = 0;
			return () => {
				if (frame === CHURN_FRAMES + 15) {
					page.post('churn', {
						made: EACH * CHURN_FRAMES,
						bytes: textures.memoryBytes - bytes,
						refusals,
					});
					part = undefined;
					return;
				}
				frame++;
				if (frame <= CHURN_FRAMES) {
					const pieces = Array.from({ length: EACH }, () =>
						(cloth as Cloth).flag({ at: [0, 3, 0], colors: ['#ffffff', '#204080'] }),
					);
					for (const piece of pieces) piece.destroy();
				}
				if (frame === CHURN_FRAMES) {
					bytes = textures.memoryBytes;
					// A page has one cloth system at a time.
					const old = cloth as Cloth;
					old.destroy();
					refused(() => old.flag({ at: [0, 3, 0] }));
					cloth = undefined;
					for (let k = 0; k < SYSTEMS; k++) {
						const other = createCloth(ctx, { camera });
						other.awning({ at: [0, 3, 0], width: 2, depth: 1 });
						other.destroy();
					}
				}
			};
		},
		crowd() {
			cloth = createCloth(ctx, { camera });
			camera.setPosition(0, 2, 8);
			for (let k = 0; k < 64; k++) cloth.flag({ at: [(k % 16) * 3 - 24, 2 + (k >> 4) * 2, -142] });
			let frame = 0;
			return () => {
				if (frame++ < CROWD_FRAMES) return;
				page.post('crowd');
				part = undefined;
			};
		},
	};
	page.onMessage((name) => {
		part = parts[name]?.();
	});
	return {
		onUpdate() {
			part?.();
			cloth?.update();
		},
	};
});
