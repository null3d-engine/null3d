// Particles that join into strips, in hold mode. A light trail runs along a double curve, narrows
// and fades toward its old end, and has one gap where its emitter paused. Its ring of records has
// wrapped around, so the strip crosses the ring's seam. Below it, a vapor trail takes the scene's
// light: the sun lights its left part, and the shadow of a wall covers its right part. A flat trail
// lies on the floor in front.
//
// The switch `joined=off` draws the same particles one by one.
import { defineSketch } from '@null3d/engine';
import { createParticles, type ParticleSystem } from '@null3d/particles';
import { applySketchSwitches } from '../lib/sketch-switches';

const JOINED = new URL(import.meta.url).searchParams.get('joined') !== 'off';
/** The births of each trail, and the seconds between two of them. */
const BIRTHS = 90;
const STEP = 1 / 30;

export default defineSketch(async (ctx) => {
	const { scene, materials, geometry, quality } = ctx;
	applySketchSwitches(import.meta.url, quality);
	scene.setBackground('#10141c');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 2.6, 11], target: [0, 1.7, 0] }),
	);
	const sun = scene.createDirectionalLight({
		direction: [0.8, -0.45, -0.1],
		color: '#ffd9a8',
		intensity: 6,
		shadow: { distance: 30 },
	});
	sun.setCastShadows(true);
	scene.createHemisphereLight({ skyColor: '#6f8fc0', groundColor: '#2a2420', intensity: 0.8 });
	const gray = materials.standard({ color: '#59616e', roughness: 0.9 });
	scene.createMesh({
		mesh: geometry.box({ width: 16, height: 0.2, depth: 10 }),
		material: gray,
		position: [0, -0.1, 0],
	});
	scene
		.createMesh({
			mesh: geometry.box({ width: 0.2, height: 2.6, depth: 5 }),
			material: gray,
			position: [0.35, 1.3, -1],
		})
		.setCastShadows(true);

	/** Moves an emitter along `path` and gives birth to one particle at each step but the paused ones. */
	const run = (
		system: ParticleSystem,
		path: (share: number) => [number, number, number],
		paused: (birth: number) => boolean = () => false,
	): void => {
		for (let k = 0; k < BIRTHS; k++) {
			system.update(STEP);
			if (!paused(k)) system.burst(1, path(k / (BIRTHS - 1)));
		}
	};
	const still = { speed: 0, joined: JOINED, joinGap: 0.1, seed: 3 };
	const light = await createParticles(ctx, {
		...still,
		capacity: 64,
		lifetime: 2.6,
		size: [0.16, 0.16],
		sizeOverLife: [1, 0.4],
		colors: '#ff4a26',
		intensity: 3,
		alphaOverLife: [1, 0.7, 0],
	});
	run(
		light,
		(s) => [-5 + 10 * s, 3.2 + 0.7 * Math.sin(s * 11), 0.5],
		(k) => k > 56 && k < 63,
	);
	const vapor = await createParticles(ctx, {
		...still,
		capacity: 128,
		lifetime: 8,
		lit: true,
		blending: 'normal',
		size: [0.5, 0.5],
		colors: '#e8e8e8',
		opacity: 0.8,
		turbulence: 0.12,
		turbulenceScale: 1.5,
	});
	run(vapor, (s) => [-5 + 10 * s, 1.3 + 0.2 * Math.sin(s * 5), 0.5]);
	const mark = await createParticles(ctx, {
		...still,
		capacity: 128,
		lifetime: 8,
		facing: 'ground',
		blending: 'normal',
		size: [0.35, 0.35],
		colors: '#0a0b0e',
	});
	run(mark, (s) => [-4 + 8 * s, 0.02, 2.4 + 0.8 * Math.sin(s * 6)]);
	const systems = [light, vapor, mark];
	return {
		onLateUpdate() {
			for (const system of systems) system.update(0);
		},
	};
});
