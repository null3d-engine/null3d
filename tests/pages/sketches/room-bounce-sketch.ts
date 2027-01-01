// The two rooms of the light reference under an even white sky, seen from above. ?room=white is a
// white open-top room with all albedos 0.7; ?room=colour has a red left wall and a green right
// wall, with a white floor and other walls. The sketch bakes a live probe grid over the room and
// takes its bounce, with the light of every bounce, or of one with ?bounces=1. ?bounce=0 turns the screen-space bounce light off, and ?grid=0 draws no grid
// and leaves the plain environment light.
import { bakeProbes, defineSketch, type QueryTarget } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const coloured = params.get('room') === 'colour';
const EVEN_SKY = Math.sqrt(4 * Math.PI);
type Grey = readonly [number, number, number];

export default defineSketch(
	async ({ scene, assets, materials, geometry, textures, quality, post }) => {
		post.set({ toneMapping: 'none', exposure: 1 });
		quality.set({ minRenderScale: 1, maxRenderScale: 1, contactShadowSteps: 0 });
		const bounce = params.get('bounce') !== '0';
		quality.set({ bounceRays: bounce ? 4 : 0 });
		const environment = await assets.builtinEnvironment('room');
		environment.sh.fill(0);
		environment.sh.fill(EVEN_SKY, 0, 3);
		scene.setEnvironment(environment);
		scene.setBackground('#000000');
		scene.setActiveCamera(
			scene.createPerspectiveCamera({ fov: 55, position: [0, 6, 2.5], target: [0, 0, 0] }),
		);
		const white: Grey = [0.7, 0.7, 0.7];
		const colours = new Map<QueryTarget, Grey>();
		const surface = (
			colour: Grey,
			size: [number, number, number],
			position: [number, number, number],
		) => {
			const object = scene.createMesh({
				mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
				material: materials.standard({ color: colour, roughness: 1, specularIntensity: 0 }),
				position,
			});
			colours.set(object, colour);
		};
		// The room's inner faces are at y = 0, x = +-3 and z = +-3, with the top open at y = 3.
		surface(white, [6, 0.2, 6], [0, -0.1, 0]);
		surface(coloured ? [0.8, 0.1, 0.1] : white, [0.2, 3, 6], [-3.1, 1.5, 0]);
		surface(coloured ? [0.1, 0.8, 0.15] : white, [0.2, 3, 6], [3.1, 1.5, 0]);
		surface(white, [6, 3, 0.2], [0, 1.5, -3.1]);
		surface(white, [6, 3, 0.2], [0, 1.5, 3.1]);
		if (params.get('grid') === '0') return {};
		const grid = bakeProbes(scene, {
			box: { min: [-2.99, 0.01, -2.99], max: [2.99, 2.99, 2.99] },
			spacing: 0.5,
			samples: 128,
			distance: 100,
			liveBounce: true,
			bounces: params.get('bounces') === '1' ? 1 : undefined,
			albedo: (object) => (object ? colours.get(object) : undefined),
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
