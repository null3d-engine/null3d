// A wind and a particle system that it carries, for the test that checks their frame paths allocate
// nothing. The system follows the camera. The engine runs this sketch on the page's own thread, so
// each loop is a function on the page's global object that the test calls. Each iteration moves the
// time on by one frame. The sketch waits for the add-ons' WebAssembly modules, and the page can ask
// which of their functions one iteration of a loop calls.
import { defineSketch } from '@null3d/engine';
import { createParticles } from '@null3d/particles';
import { createWind } from '@null3d/wind';
import {
	particleMath,
	particleMathReady,
	useParticleMath,
} from '../../../packages/particles/src/math-wasm';
import { useWindMath, windMath, windMathReady } from '../../../packages/wind/src/math-wasm';
import { moduleCalls } from '../lib/module-calls';

/** The page's global object, which holds the loops that the test runs. */
const scope = globalThis as {
	__null3dWindFrameLoop?: (iterations: number) => void;
	__null3dWindSampleFrameLoop?: (iterations: number) => void;
	__null3dParticlesFrameLoop?: (iterations: number) => void;
	__null3dWindModuleCalls?: (frame: () => void) => Record<string, number>;
	__null3dParticlesModuleCalls?: (frame: () => void) => Record<string, number>;
};

export default defineSketch(async (ctx) => {
	const { scene } = ctx;
	await windMathReady();
	await particleMathReady();
	const camera = scene.createPerspectiveCamera({ position: [0.37, 3.1, 8.3], target: [0, 1, 0] });
	scene.setActiveCamera(camera);
	const wind = createWind(ctx, {
		camera,
		grid: 64,
		air: { speed: 4.3, heading: 0.7, surgeStrength: 3.5, surgeEvery: 7, surgeHold: 4.5 },
	});
	const smoke = await createParticles(ctx, {
		position: [0, 0.1, 0],
		rate: 43.7,
		lifetime: [1.4, 2.3],
		shape: { type: 'point' },
		speed: [0.5, 0.9],
		size: [0.3, 0.3],
		windField: wind.field,
		follow: camera,
	});
	const time = ctx.time as { now: number; dt: number };
	// A list holds the time, because a number that a closure keeps takes memory at each change.
	const now = Float64Array.of(1);
	const air: [number, number, number] = [0, 0, 0];
	const step = () => {
		now[0] = (now[0] as number) + 1 / 60;
		time.now = now[0];
		time.dt = 1 / 60;
	};
	scope.__null3dWindFrameLoop = (iterations) => {
		for (let i = 0; i < iterations; i++) {
			step();
			wind.update();
		}
	};
	scope.__null3dWindSampleFrameLoop = (iterations) => {
		for (let i = 0; i < iterations; i++) {
			step();
			// A place that stays, because a page that works out a fraction for a call makes its object.
			wind.sample(0.31, 1.13, -0.57, air);
		}
	};
	scope.__null3dParticlesFrameLoop = (iterations) => {
		for (let i = 0; i < iterations; i++) {
			step();
			smoke.update();
		}
	};
	scope.__null3dWindModuleCalls = (frame) => moduleCalls(windMath(), useWindMath, frame);
	scope.__null3dParticlesModuleCalls = (frame) =>
		moduleCalls(particleMath(), useParticleMath, frame);
	return {
		onUpdate: () => wind.update(),
		onLateUpdate: () => smoke.update(),
	};
});
