// Two soft lamp receivers that must stay lit:
// - `case=wall`: a vertical two-sided wall that is the shadow map's only caster, under a spot or
//   point lamp above its side. Its own face must not shadow it.
// - `case=post`: a thin post, about four texels across in the lamp's tile, over a ground sheet. Its
//   soft shadow must appear, although a wide blocker search's inner ring misses it.
// The page sends `cast` on the sketch to turn the caster's shadows off and on.
import { defineSketch } from '@null3d/engine';

export default defineSketch(async ({ scene, materials, geometry, quality, page }) => {
	const url = new URL(import.meta.url);
	const kind = url.searchParams.get('case') === 'post' ? 'post' : 'wall';
	const lamp = url.searchParams.get('lamp') === 'point' ? 'point' : 'spot';
	quality.set({
		governor: false,
		shadowFilter: 5,
		softShadowSamples: 24,
		bounceRays: 0,
	});
	scene.setBackground('#000000');
	const angle = url.searchParams.get('angle');
	const shadow = { angularSize: angle === null ? 0.08 : Number(angle) };
	if (kind === 'wall') {
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				fov: 45,
				near: 0.1,
				far: 40,
				position: [-3.5, 2.4, 0],
				target: [1.5, 1.4, 0],
			}),
		);
		const shared = {
			color: '#ffffff',
			intensity: 6,
			decay: 0,
			range: 16,
			castShadows: true,
			shadow,
		};
		const light =
			lamp === 'point'
				? scene.createPointLight({ ...shared, position: [0, 6, 0] })
				: scene.createSpotLight({
						...shared,
						position: [0, 6, 0],
						direction: [0, -1, 0],
						angle: 1.3,
						penumbra: 0,
					});
		void light;
		const wall = scene.createMesh({
			mesh: geometry.box({ width: 0.06, height: 3.2, depth: 4 }),
			material: materials.standard({
				color: '#d0d0d0',
				roughness: 1,
				specularIntensity: 0.1,
				shadowSide: 'both',
			}),
			position: [1.53, 1.6, 0],
			receiveShadows: true,
			castShadows: true,
		});
		page.onMessage((name, data) => {
			if (name === 'cast') wall.setCastShadows(Boolean(data));
		});
	} else {
		scene.setActiveCamera(
			scene.createOrthographicCamera({
				height: 1.2,
				near: 0.1,
				far: 30,
				position: [0, 8, 0],
				rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
			}),
		);
		const shared = {
			color: '#ffffff',
			intensity: 3,
			decay: 0,
			range: 16,
			castShadows: true,
			shadow,
		};
		const light =
			lamp === 'point'
				? scene.createPointLight({ ...shared, position: [0, 4, 0] })
				: scene.createSpotLight({
						...shared,
						position: [0, 4, 0],
						direction: [0, -1, 0],
						angle: 1.0,
						penumbra: 0,
					});
		void light;
		scene.createMesh({
			mesh: geometry.plane({ width: 12, height: 12 }),
			material: materials.standard({ color: '#d0d0d0', roughness: 1, specularIntensity: 0.1 }),
			// A quarter turn about x lays the sheet flat with its normal toward the lamp.
			rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
			receiveShadows: true,
		});
		const unseen = materials.standard({
			color: '#000000',
			colorWrite: false,
			depthWrite: false,
			shadowSide: 'both',
		});
		// A post whose top face is about four texels across in the lamp's 1,024-texel tile.
		const post = scene.createMesh({
			mesh: geometry.box({ width: 0.042, height: 0.4, depth: 0.042 }),
			material: unseen,
			position: [0, 0.4, 0],
			castShadows: true,
		});
		page.onMessage((name, data) => {
			if (name === 'cast') post.setCastShadows(Boolean(data));
		});
	}
});
