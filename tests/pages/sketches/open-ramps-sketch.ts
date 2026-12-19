// Settings of 0 that could leave a shader's ramp with equal edges, where a GPU may give any value.
// `?part=fall` draws a creek with no soft shore that falls from a lip with no cloud below it.
// `sea` draws the open water with no soft shore and foam at every crest. `still`, the default, draws
// a plant with no sway distance in a wind, a screen with no boot time under a spot light with no
// soft edge, and a fog whose two distances round to one number.
import { defineSketch, type SketchContext } from '@null3d/engine';
import { createOcean, createWater, createWaterfall } from '@null3d/water';
import { createWind } from '@null3d/wind';
import { createScreen } from '../../../examples/addons/screens';
import { createSway } from '../../../examples/lib/sway';

const PART = new URL(import.meta.url).searchParams.get('part') ?? 'still';

/** The scene's light and camera. */
function stage({ scene }: SketchContext, position: [number, number, number]) {
	scene.setBackground('#9fb0c4');
	scene.createHemisphereLight({ skyColor: '#d4d3dc', groundColor: '#3a3833', intensity: 2 });
	const camera = scene.createPerspectiveCamera({ fov: 50, position, target: [0, -0.5, 0] });
	scene.setActiveCamera(camera);
	return camera;
}

/** A creek over a sloping bed, and the fall at its end. */
async function fall(ctx: SketchContext) {
	const { scene, geometry, materials } = ctx;
	stage(ctx, [9, 4, 7]);
	scene.createMesh({
		mesh: geometry.box({ width: 20, height: 8, depth: 12 }),
		material: materials.standard({ color: '#2b2a27' }),
		position: [-10.1, -4.2, 0],
	});
	const water = createWater(ctx, {
		shapes: {
			kind: 'river',
			middle: [
				[-20, 0],
				[0, 0],
			],
			halfWidth: 2,
			depth: 0.7,
			speed: 1.2,
		},
		softness: 0,
	});
	const sheet = await createWaterfall(ctx, {
		lip: [0, 0],
		direction: [1, 0],
		halfWidth: 1.8,
		speed: 1.2,
		drop: 6,
		spray: 0,
	});
	return {
		onUpdate: () => water.update(),
		onLateUpdate: () => sheet.update(),
	};
}

/** The sea round a rock that stands out of it. */
function sea(ctx: SketchContext): undefined {
	const { scene, geometry, materials } = ctx;
	const camera = stage(ctx, [0, 4, 12]);
	scene.createMesh({
		mesh: geometry.sphere({ radius: 3 }),
		material: materials.standard({ color: '#6b5a48' }),
		position: [0, -1, 0],
	});
	createOcean(ctx, { camera, reach: 60, segments: 48, foam: 0, softness: 0 });
}

/** The plant, the screen, the lamp and the fog. */
function still(ctx: SketchContext) {
	const { scene, geometry, materials } = ctx;
	const camera = stage(ctx, [0, 1, 6]);
	// The wall stands past both of the fog's distances, which differ only in 64-bit numbers.
	scene.setFog({ curve: 'linear', color: '#d08030', near: 9, far: 9 + 1e-9 });
	scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 12 }),
		material: materials.standard({ color: '#808080' }),
		position: [0, 0, -5],
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 4, height: 4 }),
		material: materials.standard({ color: '#a0a0a0' }),
		position: [2.2, -0.5, -1],
	});
	scene.createSpotLight({
		position: [2.2, -0.5, 3],
		target: [2.2, -0.5, -1],
		angle: 0.25,
		penumbra: 0,
		range: 10,
		intensity: 200,
	});
	const screen = createScreen(ctx, {
		width: 64,
		height: 32,
		size: [1.8, 1],
		lcd: { bootSeconds: 0 },
		draw(context) {
			context.fillStyle = '#40c8ff';
			context.fillRect(0, 0, 64, 32);
		},
	});
	screen.mesh.setPosition(0, 1, 0);
	const wind = createWind(ctx, { camera, box: 64, grid: 0 });
	const sway = createSway(ctx, { wind, swayDistance: 0 });
	scene.createMesh({
		mesh: geometry.box({ width: 0.4, height: 2.4, depth: 0.4, heightSegments: 8 }),
		material: sway.material({ sway: 0.2, height: 1.2, vertexColors: false }),
		position: [-2.2, -0.4, 0],
	});
	return {
		onUpdate() {
			wind.update();
			sway.update();
		},
	};
}

export default defineSketch(async (ctx) => {
	if (PART === 'fall') return fall(ctx);
	if (PART === 'sea') return sea(ctx);
	return still(ctx);
});
