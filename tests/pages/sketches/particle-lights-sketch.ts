// Sparks that carry point lights, in hold mode. Two bursts hang in the dark before a wall and over a
// floor: a young one on the left, and an old one on the right whose sparks have reddened and faded.
// Each system has four lights, which take the places and the colors of four of its sparks, so the
// wall beside the old burst is darker and redder. Nothing else lights the scene but a faint sky.
//
// The switch `lights=off` leaves the lights out, so the sparks glow and the wall stays dark.
import { defineSketch } from '@null3d/engine';
import { createParticles } from '@null3d/particles';
import { applySketchSwitches } from '../lib/sketch-switches';

const LIGHTS = new URL(import.meta.url).searchParams.get('lights') !== 'off';

export default defineSketch(async (ctx) => {
	const { scene, materials, geometry, quality } = ctx;
	applySketchSwitches(import.meta.url, quality);
	scene.setBackground('#05070a');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 1.8, 8], target: [0, 1.2, 0] }),
	);
	scene.createAmbientLight({ color: '#8090b0', intensity: 0.05 });
	const stone = materials.standard({ color: '#8a8782', roughness: 0.85 });
	scene.createMesh({
		mesh: geometry.box({ width: 12, height: 0.2, depth: 6 }),
		material: stone,
		position: [0, -0.1, 0],
	});
	scene.createMesh({
		mesh: geometry.box({ width: 12, height: 5, depth: 0.2 }),
		material: stone,
		position: [0, 2.5, -1.4],
	});
	const systems = await Promise.all(
		[-2, 2].map((x, k) =>
			createParticles(ctx, {
				capacity: 32,
				position: [x, 1.2, -0.6],
				shape: { type: 'sphere', radius: 0.1 },
				speed: [0.8, 1.6],
				lifetime: 2,
				gravity: [0, -1, 0],
				facing: 'velocity',
				stretch: 0.06,
				size: [0.05, 0.05],
				colors: '#ffb060',
				intensity: 4,
				colorOverLife: ['#ffffff', '#ff5a20'],
				alphaOverLife: [1, 0],
				seed: 5 + k,
				...(LIGHTS && { lights: { count: 4, intensity: 1.6, range: 3 } }),
			}),
		),
	);
	const [young, old] = systems;
	const ages: readonly number[] = [0.35, 1.2];
	for (const system of [young, old]) {
		system?.update(0);
		system?.burst(32);
	}
	return {
		onLateUpdate() {
			// The held frame updates once, so each burst takes its whole age in one step.
			for (const [k, system] of systems.entries())
				system.update(Math.max(0, (ages[k] as number) - system.time));
		},
	};
});
