// Light shafts: a path through a pine wood at golden hour. The fog is volumetric, so the low sun's
// light falls through the gaps between the trunks in rays, and the trunks' shadows cut dark lanes
// through the haze. The sun stands still, so the rays keep their places while the camera moves. The
// fog's density and height falloff say where the air holds haze; its volumetric option lights it.
// The wood itself, its floor, pines and rocks, is in wood.ts.
import { defineSketch, type Material, timeOfDay, type Vec3, vec3 } from '@null3d/engine';
import { type CameraBounds, keepInside } from '../lib/cinematic';
import { interact } from '../lib/interact';
import { createWood, height } from './wood';

/** The hour that the sun stands at, low enough to shine between the trunks. */
const GOLDEN = 17.1;
/** The share of the sky's color that the haze keeps in shade, so the sunlit air stands out. */
const SHADE = 0.3;
// The wood stands in the sky's light, so its floor never falls to black. The sun's own light in the
// haze sits above the sky's, so the shafts stand out, and the sky itself stays below white. The haze
// is thin enough that the ranks of trunks keep their depth, and that light carries the brightness
// that the thinner air gives up.
const FILL = 1.8;
const SKY = 0.5;
const SHAFT = 3;
const EXPOSURE = 0.9;
/** The lanterns along the path: x and z, each on a post that leans over the path. */
const LANTERNS = [1.6, 8, -1.6, 1, 1.6, -6, -1.6, -13];
/** What the camera looks at down the path. */
const TARGET = [0, 3, -20] as const;
/** Where the user's camera may go: above the rolling floor, and short of the floor's edges. */
const BOUNDS: CameraBounds = {
	center: [TARGET[0], TARGET[2]],
	focus: 10,
	focusHeight: [1, 6],
	distance: 45,
	ground: height,
	clearance: 0.5,
};

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials, post, time } = ctx;
	// The sun's path turned about +Y so that it sets ahead of the camera, a little to the left.
	const ahead = timeOfDay(GOLDEN, { heading: -Math.PI / 2 }).light.direction[2] > 0;
	const path = { heading: (ahead ? -Math.PI / 2 : Math.PI / 2) + 0.3 };
	const day = timeOfDay(GOLDEN, path);
	const sky = { ...day.sky, cloudCoverage: 0.15 };
	post.set({
		exposure: day.exposure * EXPOSURE,
		bloom: { intensity: 0.2, threshold: 1 },
		ao: { radius: 0.6 },
		vignette: {},
	});
	// The sun's light through the crowns falls on the floor as bands. A coarse map blurs each edge
	// over the penumbra that the low sun gives it, where a fine map draws the band as a hard cut that
	// reads as the map's cells.
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 70, mapSize: 1024 },
	});
	// The sky lights the wood too, through an environment map made from it.
	scene.setBackground({ sky }, { intensity: day.skyIntensity * SKY });
	scene.setEnvironment(await assets.skyEnvironment(), { intensity: day.skyIntensity * FILL });
	const [r, g, b] = day.fog.color;
	scene.setFog({
		color: [r * SHADE, g * SHADE, b * SHADE],
		sunGlow: day.fog.sunGlow,
		density: 0.02,
		height: 0,
		heightFalloff: 0.12,
		volumetric: { intensity: SHAFT, anisotropy: 0.7, distance: 60 },
	});
	const camera = scene.createPerspectiveCamera({ fov: 55, far: 3000, position: [0, 1.7, 16] });
	camera.lookAt(...TARGET);
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, {
		target: TARGET,
		maxDistance: BOUNDS.distance,
		// Low enough to look up into the crowns, and never at the bare sky.
		maxPolarAngle: 1.95,
	});
	const position = vec3.create();
	const trees = await createWood(ctx, camera);

	// Lanterns on iron posts, unlit by day, each with a bench below it.
	const box = geometry.box();
	const iron = materials.standard({ color: '#24221f', roughness: 0.45, metalness: 0.7 });
	const wood = materials.standard({ color: '#7a6250', roughness: 0.9, ...trees.bark });
	const glow = materials.standard({
		color: '#1a1410',
		emissive: '#ffc070',
		emissiveIntensity: 0.2,
	});
	const bulb = geometry.sphere({ radius: 0.12 });
	const part = (material: Material, position: Vec3, scale: Vec3) =>
		scene.createMesh({
			mesh: box,
			material,
			position,
			scale,
			castShadows: true,
			receiveShadows: true,
		});
	for (let l = 0; l < LANTERNS.length; l += 2) {
		const [x, z] = [LANTERNS[l] as number, LANTERNS[l + 1] as number];
		const side = Math.sign(x);
		part(iron, [x, 1.6, z], [0.08, 3.2, 0.08]);
		part(iron, [x - side * 0.3, 3.15, z], [0.65, 0.06, 0.06]);
		part(wood, [x + side * 0.1, 0.45, z - 1.1], [0.45, 0.08, 1.6]);
		for (const dz of [-0.6, 0.6])
			part(iron, [x + side * 0.1, 0.22, z - 1.1 + dz], [0.4, 0.44, 0.05]);
		scene.createMesh({ mesh: bulb, material: glow, position: [x - side * 0.55, 3.0, z] });
	}

	return {
		onUpdate(dt) {
			trees.update();
			if (!view.userCamera) {
				// The camera walks slowly down the path and back.
				const walk = 16 - 9 * (0.5 - 0.5 * Math.cos(time.now * 0.08));
				camera.setPosition(Math.sin(walk * 0.15) * 0.6, 1.7, walk);
				camera.lookAt(...TARGET);
			}
			view.update(dt);
			if (!view.userCamera) return;
			// A camera that the user takes under the floor rises back over it along its orbit.
			const { target } = view.controls;
			camera.getPosition(position);
			if (!keepInside(BOUNDS, target, position)) return;
			camera.setPosition(position[0], position[1], position[2]);
			camera.lookAt(target[0], target[1], target[2]);
		},
	};
});
