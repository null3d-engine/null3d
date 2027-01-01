// A small lake with and without the water state grid, for a held picture. `state=off` makes the
// water with no grid, `state=grid` makes a grid that no push feeds, and `state=push` gives the grid
// the light steady push of a stone or a moored boat at the middle. The off and grid pictures match,
// and the push picture differs where the state grid tilts the surface and lays foam.
import { defineSketch } from '@null3d/engine';
import { createOcean, createWater } from '@null3d/water';

const switches = new URL(import.meta.url).searchParams;
const mode = switches.get('state') ?? 'off';
const oceanMode = switches.get('ocean') === '1';
const SIDES = 64;
const LAKE = 24;
/** A small steady push at the middle, much like the breaking stones and moored boats of the showcases. */
const RIPPLE = { x: 0, z: 0, radius: 4, strength: 0.3, foam: 0.8 } as const;

const shore: [number, number][] = Array.from({ length: SIDES }, (_, k) => {
	const angle = (k / SIDES) * Math.PI * 2;
	return [Math.cos(angle) * LAKE, Math.sin(angle) * LAKE];
});

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground({ sky: { sunPosition: [-0.3, 0.35, -0.9], cloudCoverage: 0 } });
	scene.createDirectionalLight({ direction: [0.3, -0.5, 0.8], intensity: 3 });
	scene.createAmbientLight({ intensity: 0.8 });
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.05,
		far: 200,
		position: [0, 7, 18],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.box({ width: 80, height: 0.2, depth: 80 }),
		material: materials.standard({ color: '#33402a', roughness: 1 }),
		position: [0, -2, 0],
	});
	if (oceanMode) {
		const ocean = createOcean(ctx, {
			camera,
			bands: [
				{ tile: 80, height: 0.4, wind: 8, direction: 0.6, seed: 1 },
				{ tile: 24, height: 0.15, wind: 5, direction: 0.8, seed: 2 },
			],
			...(mode !== 'off' && {
				state: {
					origin: [-16, -16],
					size: [32, 32],
					width: 128,
					height: 128,
					steps: 8,
				},
			}),
		});
		return {
			onUpdate() {
				if (mode === 'push') ocean.state?.push(RIPPLE);
				ocean.update();
			},
		};
	}
	const water = createWater(ctx, {
		shapes: { kind: 'lake', shore, depth: 5, shoreWidth: 4 },
		waveAmplitude: 0.2,
		ripple: 0.5,
		...(mode !== 'off' && {
			state: {
				origin: [-16, -16],
				size: [32, 32],
				width: 128,
				height: 128,
				steps: 8,
			},
		}),
	});
	water.setCaustics([0.4, 0.36, 0.28]);
	return {
		onUpdate() {
			if (mode === 'push') water.state?.push(RIPPLE);
			water.update();
		},
	};
});
