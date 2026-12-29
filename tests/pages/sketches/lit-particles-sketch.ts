// Particles that take the scene's light, in hold mode. Six still puffs stand in a row over a floor. A
// low sun from the left lights the first three, and the shadow of a tall wall covers the last three. A
// blue lamp beside the last puff lights its right side. Two puffs of a smoke flipbook stand behind
// the row, one in the sun and one across the edge of the shadow, and a thin haze hangs over it.
//
// The switches: `lit=off` draws the particles in their plain colors, `lamp=off` puts the lamp out,
// `shadow=off` takes the sun's shadow away, and `lamps=many` puts 12 weak lamps round the row, more
// than a system takes. `sun=behind` sets the sun behind the row, where the haze, which scatters
// forward, glows. `fog=on` fills the scene with thick fog under a dark exposure, where the puffs must
// take the color that the floor takes.
import { defineSketch } from '@null3d/engine';
import { createParticles, type ParticleSystemOptions, particleTextures } from '@null3d/particles';
import { applySketchSwitches } from '../lib/sketch-switches';

const params = new URL(import.meta.url).searchParams;
const LIT = params.get('lit') !== 'off';
const LAMP = params.get('lamp') !== 'off';
const SHADOW = params.get('shadow') !== 'off';
const BEHIND = params.get('sun') === 'behind';
const FOG = params.get('fog') === 'on';
const MANY = params.get('lamps') === 'many';

export default defineSketch(async (ctx) => {
	const { scene, materials, geometry, textures, post, quality } = ctx;
	applySketchSwitches(import.meta.url, quality);
	scene.setBackground('#10141c');
	if (FOG) {
		scene.setFog({ color: '#9fb4cc', density: 0.09 });
		post.set({ exposure: 0.4 });
	}
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 2.2, 11], target: [0, 1.4, 0] }),
	);
	const sun = scene.createDirectionalLight({
		direction: BEHIND ? [0.1, -0.15, 1] : [0.8, -0.45, -0.1],
		color: '#ffd9a8',
		intensity: 6,
		shadow: { distance: 30 },
	});
	sun.setCastShadows(SHADOW);
	scene.createHemisphereLight({ skyColor: '#6f8fc0', groundColor: '#2a2420', intensity: 0.8 });
	const gray = materials.standard({ color: '#59616e', roughness: 0.9 });
	scene
		.createMesh({
			mesh: geometry.box({ width: 16, height: 0.2, depth: 10 }),
			material: gray,
			position: [0, -0.1, 0],
		})
		.setReceiveShadows(true);
	// The wall stands on the left of the last three puffs, across the sun's way to them.
	const wall = scene.createMesh({
		mesh: geometry.box({ width: 0.2, height: 4.4, depth: 6 }),
		material: gray,
		position: [0.35, 2.2, -1],
	});
	wall.setCastShadows(true);
	if (LAMP)
		scene.createPointLight({
			color: '#4a8cff',
			intensity: 14,
			range: 4,
			position: [6.1, 1.4, 0.4],
		});
	if (MANY)
		for (let k = 0; k < 12; k++)
			scene.createPointLight({
				color: k % 2 ? '#ff5040' : '#40ff70',
				intensity: 3,
				range: 3,
				position: [-5 + k * 0.9, 3, 1.2],
			});

	const still: ParticleSystemOptions = {
		capacity: 16,
		speed: 0,
		lifetime: 60,
		blending: 'normal',
		lit: LIT,
		seed: 3,
	};
	const row = await createParticles(ctx, {
		...still,
		size: [1.5, 1.5],
		colors: '#e8e8e8',
	});
	for (const x of [-5, -3.2, -1.4, 1.4, 3.2, 5]) row.burst(1, [x, 1.4, 0.4]);
	const smoke = await createParticles(ctx, {
		...still,
		...particleTextures.smoke(textures),
		size: [2.4, 2.4],
		colors: '#b8b4ae',
		roundness: 1,
		position: [0, 2.6, -2.4],
	});
	for (const x of [-3.4, 3.4]) smoke.burst(1, [x, 0, 0]);
	// Thin haze that scatters evenly to every side but forward, where it sends most of the light.
	const haze = await createParticles(ctx, {
		...still,
		blending: 'additive',
		size: [1.6, 1.6],
		opacity: 0.35,
		roundness: 0,
		scattering: 0.8,
		position: [-1.4, 3.6, 1],
	});
	haze.burst(1, [0, 0, 0]);
	const systems = [row, smoke, haze];
	return {
		onLateUpdate() {
			for (const system of systems) system.update();
		},
	};
});
