// A river that runs into a lake, drawn by @null3d/water, for the test that checks the add-on's frame
// path allocates nothing. The engine runs this sketch on the page's own thread, so the loop is a
// function on the page's global object that the test calls. The camera sits low over the river's
// mouth, where the junction mixes the two bodies' waves and the view from under the water adds its
// effect. A wind with a long gust and a sent one lifts the surface, so the loop reaches the whole
// per-frame path. A second river, which runs at one speed, lies apart, and the test can move the
// camera to it. Each iteration sets the wind, as a page with a changing wind does, and calls the two
// updates that a frame calls, as the add-on's own page does. The sketch waits for the add-on's
// WebAssembly module, and the page can ask which of the module's functions one iteration calls.
import { defineSketch } from '@null3d/engine';
import { createUnderwater, createWater } from '@null3d/water';
import { createWind } from '@null3d/wind';
import { useWaterMath, waterMath, waterMathReady } from '../../../packages/water/src/math-wasm';
import { moduleCalls } from '../lib/module-calls';

/** The page's global object, which holds the loop, and the time and the camera's place to set. */
const scope = globalThis as {
	__null3dWaterFrameLoop?: (iterations: number) => void;
	__null3dWaterModuleCalls?: () => Record<string, number>;
	__null3dWaterSetTime?: (now: number) => void;
	__null3dWaterSetCamera?: (x: number, y: number, z: number) => void;
};

/** The lake's middle and its two radii, in meters. */
const LAKE = { x: 18, z: 0, rx: 16, rz: 12 } as const;

/** The z of the river's middle at x, and the half width of its water there. */
const middleZ = (x: number) => 1.4 * Math.sin(x * 0.12 + 0.3);
const halfWidth = (x: number) => 2.6 + 0.4 * Math.sin(x * 0.2);

/** The shapes of the river, the lake and the river apart, from their descriptions. */
function shapes() {
	const middle: [number, number][] = [];
	for (let x = -60; x <= 6; x += 2) middle.push([x, middleZ(x)]);
	const shore = Array.from({ length: 48 }, (_, i) => {
		const angle = (i / 48) * Math.PI * 2;
		return [LAKE.x + Math.cos(angle) * LAKE.rx, Math.sin(angle) * LAKE.rz] as [number, number];
	});
	return [
		{
			kind: 'river' as const,
			middle,
			halfWidth: middle.map(([x]) => halfWidth(x)),
			depth: 1.3,
			speed: 0.5,
			// A shape's own current in its list form, as the Creek gives one: the frame path reads it
			// without passing a fraction.
			currentInto(place: ArrayLike<number>, out: [number, number]) {
				out[0] = (place[0] as number) * 0.05;
				out[1] = (place[1] as number) * 0.03;
			},
		},
		{ kind: 'lake' as const, shore, depth: 1.3, shoreWidth: 3 },
		{
			kind: 'river' as const,
			middle: [
				[-40, 30],
				[-20, 31.5],
			] as [number, number][],
			halfWidth: 3,
			depth: 1.3,
			speed: 0.7,
		},
	];
}

export default defineSketch(async (ctx) => {
	await waterMathReady();
	const { scene, geometry, materials, time } = ctx;
	scene.setBackground('#0b0e14');
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3] });
	// A bed below the surface, which the water's shore fades against and the reflection mirrors.
	scene.createMesh({
		mesh: geometry.box({ width: 90, height: 0.2, depth: 90 }),
		material: materials.standard({ color: '#556b3f', roughness: 1 }),
		position: [0, -1.3, 0],
	});
	// Low over the river's mouth, inside the lake, where the junction mixes the two bodies' waves.
	// The place is fractional, as an orbiting camera's is, so a call that boxes its fractions shows.
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.05,
		far: 300,
		position: [4.37, 0.31, 2.61],
		target: [4, 0, 0],
	});
	scene.setActiveCamera(camera);
	const wind = createWind(ctx, {
		camera,
		grid: 64,
		air: { speed: 4.3, heading: 0.7, surgeStrength: 3.5, surgeEvery: 7, surgeHold: 4.5 },
	});
	wind.gust([3.2, 1.7], 2.5);
	const water = createWater(ctx, { shapes: shapes(), wind: wind.field });
	const caustics: [number, number, number] = [0.6, 0.55, 0.4];
	water.setCaustics(caustics);
	const underwater = createUnderwater(ctx, camera, water);
	const air: [number, number, number] = [0.7, 0.85, 1];
	// The engine's first frame sets the sketch time to 0, so the test gives a fractional time that
	// the paused engine keeps. A time kept as a fraction is what an orbiting view passes each frame.
	scope.__null3dWaterSetTime = (now) => {
		(time as { now: number }).now = now;
	};
	scope.__null3dWaterSetCamera = (x, y, z) => camera.setPosition(x, y, z);
	// The list keeps its winds as objects, because of its text, so that the loop itself makes none.
	const winds: unknown[] = ['', 4.31, 5.77, 2.93, 6.17];
	scope.__null3dWaterFrameLoop = (iterations) => {
		for (let i = 0; i < iterations; i++) {
			wind.setBase(winds[1 + (i & 3)] as number, winds[1 + ((i >> 2) & 3)] as number);
			water.update();
			underwater.update(air, caustics);
		}
	};
	scope.__null3dWaterModuleCalls = () =>
		moduleCalls(waterMath(), useWaterMath, () => scope.__null3dWaterFrameLoop?.(1));
	return {
		onUpdate() {
			wind.update();
			water.update();
			underwater.update(air, caustics);
		},
	};
});
