// The foot of a white wall on open ground under an even sky, lit by a live light probe grid. The
// screen's bounce light draws beside the grid, and the two must give the light that the grid gives
// alone there, which is right to a few percent. ?alone draws the grid without the screen's
// light. ?dark lights a white panel on black ground with a sun under a sky that is almost
// dark. The front of a box that faces away from the panel takes nothing from it, so an ambient
// light must stay whole there. ?dark&off draws that box without the grid.
import { bakeProbes, defineSketch, type QueryTarget } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
/** The first coefficient of a sky whose radiance is 1 in every direction. */
const EVEN_SKY = Math.sqrt(4 * Math.PI);

type Gray = readonly [number, number, number];

export default defineSketch(
	async ({ scene, assets, materials, geometry, textures, quality, post }) => {
		const dark = params.has('dark');
		const environment = await assets.builtinEnvironment('room');
		environment.sh.fill(0);
		environment.sh.fill(EVEN_SKY * (dark ? 0.002 : 0.4), 0, 3);
		scene.setEnvironment(environment);
		scene.setBackground('#000000');
		quality.set({ contactShadowSteps: 0 });
		if (params.has('alone')) quality.set({ bounceRays: 0 });
		post.set({ toneMapping: 'none' });
		scene.setActiveCamera(
			scene.createPerspectiveCamera({ fov: 50, position: [0, 3, 6], target: [0, 1, 0] }),
		);

		const grays = new Map<QueryTarget, Gray>();
		const box = (
			gray: number,
			size: readonly [number, number, number],
			position: [number, number, number],
		) => {
			const color: Gray = [gray, gray, gray];
			const object = scene.createMesh({
				mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
				material: materials.standard({ color, roughness: 1, specularIntensity: 0 }),
				position,
				castShadows: true,
				receiveShadows: true,
			});
			grays.set(object, color);
		};
		if (dark) {
			box(0, [40, 2, 40], [0, -1, 0]);
			box(0.9, [6, 4, 0.5], [0, 2, -4]);
			box(0.8, [1.6, 1.6, 0.5], [0, 1, 0]);
			scene.createDirectionalLight({ direction: [0, -1, 0.5], intensity: 6, castShadows: true });
			scene.createAmbientLight({ intensity: 0.1 });
		} else {
			box(0.25, [80, 2, 80], [0, -1, 0]);
			box(0.8, [30, 6, 1], [0, 3, -0.5]);
		}
		if (params.has('off')) return {};
		const grid = bakeProbes(scene, {
			box: { min: [-8, 0.5, -8], max: [8, 8.5, 8] },
			samples: 256,
			distance: 100,
			liveBounce: true,
			// One bounce, so this picture holds what the page shows and not the light of later bounces.
			bounces: 1,
			albedo: (object) => (object ? grays.get(object) : undefined),
		}).finish();
		scene.setLightProbeGrid({
			texture: grid.toTexture(textures),
			origin: grid.origin,
			spacing: grid.spacing,
			counts: grid.counts,
		});
		return {};
	},
);
