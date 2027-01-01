// The water state grid, read back: the sketch makes a small grid with a steady current, gives it a
// steady push for thirty frames and then none, and reads a square of its state back through the
// engine. It also steps the add-on's own solver on this thread with the same pushes and flow, so the
// test can compare what the GPU wrote with what each GPU path should give.
import { defineSketch } from '@null3d/engine';
import { createWaterState, type WaterStateFlow } from '@null3d/water';
import {
	STATE_DAMPING,
	STATE_DT,
	STATE_FOAM_LIFE,
	STATE_SPEED,
	type StatePushStep,
	StateReference,
	type StateSettings,
} from '../../../packages/water/src/state';

/** The grid's world box and texel counts. */
const ORIGIN: [number, number] = [0, 0];
const SIZE: [number, number] = [32, 32];
const WIDTH = 32;
const HEIGHT = 32;
/** The square that the test reads, in texels. */
const FROM = 8;
const SIDE = 12;
/** The current that the flow map holds, in meters a second along x. */
const FLOW: WaterStateFlow = {
	currentAt: (_x, _z, out) => {
		out[0] = 1.5;
		out[1] = 0;
	},
};
/** The push that the sketch gives the grid each frame while it pushes. */
const PUSH = {
	x: 16.5,
	z: 16.5,
	radius: 3,
	strength: 2,
	foam: 0.6,
} as const;
/** The frames that the sketch pushes before it stops. */
const PUSH_FRAMES = 30;
/** The frames that the sketch waits after it stops before the second read. */
const WAIT_FRAMES = 30;
/** The sketch time at which the pass's program is built on every path. */
const READY = 2;

/** The settings that the reference solver shares with the grid. */
const SETTINGS: StateSettings = {
	origin: ORIGIN,
	size: SIZE,
	width: WIDTH,
	height: HEIGHT,
	dt: STATE_DT,
	speed: STATE_SPEED,
	damping: STATE_DAMPING,
	foamDecay: Math.LN2 / STATE_FOAM_LIFE,
};

/** The push as the solver takes it, with its acceleration. */
const STEP_PUSH: StatePushStep = {
	x: PUSH.x,
	z: PUSH.z,
	radius: PUSH.radius,
	accel: PUSH.strength,
	foam: PUSH.foam,
};

export default defineSketch((ctx) => {
	const { scene, geometry, materials, render, page, time } = ctx;
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({ position: [0, 0, 4], target: [0, 0, 0] });
	scene.setActiveCamera(camera);
	const state = createWaterState(ctx, {
		origin: ORIGIN,
		size: SIZE,
		width: WIDTH,
		height: HEIGHT,
		flow: FLOW,
	});
	// The grid stays empty until the test starts, so its age matches the thread's solver from step one.
	state.setSteps(0);
	// A plane that shows the state keeps the pass running. The picture does not matter here; the
	// readback carries the state.
	scene.createMesh({
		mesh: geometry.plane({ width: 2, height: 2 }),
		material: materials.unlit({ map: state.texture }),
	});
	const reference = new StateReference(SETTINGS, StateReference.flowData(ORIGIN, SIZE, FLOW));
	/** The values of the read square, four numbers a texel in rows. */
	const square = (data: Float32Array | ArrayLike<number>): number[] => {
		const values: number[] = [];
		for (let row = 0; row < SIDE; row++)
			for (let column = 0; column < SIDE; column++) {
				const at = ((FROM + row) * WIDTH + FROM + column) * 4;
				values.push(
					data[at] as number,
					data[at + 1] as number,
					data[at + 2] as number,
					data[at + 3] as number,
				);
			}
		return values;
	};
	/** The region that the read asks for. */
	const REGION = { x: FROM, y: FROM, width: SIDE, height: SIDE };
	let phase = 0;
	let frames = 0;
	let pending = 0;
	let firstGpu: number[] = [];
	let firstCpu: number[] = [];
	let posted = false;
	/** The GPU runs that carried the push and the one unpushed run before the first read. */
	let pushedRuns = 0;
	let extraRuns = 0;
	let counted = 0;
	/** The GPU run total when the unpushed wait began. */
	let waitBase = 0;
	const post = (laterGpu: number[], laterCpu: number[]): void => {
		if (posted) return;
		posted = true;
		page.post('state', {
			gpu: [firstGpu, laterGpu],
			cpu: [firstCpu, laterCpu],
			frames: [pending],
			origin: ORIGIN,
			size: SIZE,
			cell: [SIZE[0] / WIDTH, SIZE[1] / HEIGHT],
		});
	};
	const read = (): void => {
		const begin = time.now;
		void render.readPass(state.pass!, REGION).then((result) => {
			const gpu: number[] = [];
			for (let k = 0; k < result.data.length; k += 4)
				gpu.push(
					result.data[k] as number,
					result.data[k + 1] as number,
					result.data[k + 2] as number,
					result.data[k + 3] as number,
				);
			if (phase === 2) {
				// The pass ran the runs that the pushing frames owed, then one unpushed run.
				for (let step = 0; step < pushedRuns; step++) reference.step([STEP_PUSH]);
				for (let step = 0; step < extraRuns; step++) reference.step([]);
				firstGpu = gpu;
				firstCpu = square(reference.state);
				phase = 3;
				frames = 0;
				pending = result.frames;
				waitBase = state.runs;
				state.setSteps(1);
			} else {
				// The CPU steps the runs that the waiting frames actually recorded.
				for (let step = waitBase; step < state.runs; step++) reference.step([]);
				const laterCpu = square(reference.state);
				pending = result.frames;
				post(gpu, laterCpu);
			}
			void begin;
		});
	};
	return {
		onUpdate() {
			if (time.now < READY) {
				state.update();
				return;
			}
			if (phase === 0) {
				state.setSteps(1);
				phase = 1;
				frames = 0;
				counted = state.runs;
			}
			if (phase === 1) {
				if (frames < PUSH_FRAMES) {
					state.push(PUSH);
					frames++;
					state.update();
					pushedRuns += state.runs - counted;
					counted = state.runs;
				} else {
					// One unpushed run, then the first read takes the state that run wrote. No run
					// follows until that read lands, so the thread's replay keeps pace with the GPU.
					state.update();
					extraRuns = state.runs - counted;
					counted = state.runs;
					state.setSteps(0);
					phase = 2;
					read();
				}
				return;
			}
			if (phase === 2) {
				// The pass keeps the last frame's count of runs until an update gives it a new one, so the
				// paused grid still takes its update in each frame.
				state.update();
				return;
			}
			if (phase === 3) {
				frames++;
				state.update();
				if (frames >= WAIT_FRAMES) {
					phase = 4;
					state.setSteps(0);
					read();
				}
				return;
			}
			state.update();
		},
	};
});
