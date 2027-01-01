// Two unseen plates hang over a floor under one spot or point lamp. The low plate casts a sharp
// shadow and the high plate a wide soft one when the lamp has an angular size. ?lamp=spot or point
// picks the light, and ?angle= its angular size, 0.2 without one. The page changes the size later
// with the message `angle`.
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, materials, geometry, quality, page }) => {
	const { searchParams } = new URL(import.meta.url);
	const lamp = searchParams.get('lamp') === 'point' ? 'point' : 'spot';
	const angularSize = Number(searchParams.get('angle') ?? 0.2);
	quality.set({
		governor: false,
		shadowFilter: 5,
		softShadowSamples: 24,
		bounceRays: 0,
	});
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			height: 7,
			near: 0.1,
			far: 30,
			position: [0, 8, 0],
			rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		}),
	);
	const shadow = { angularSize };
	const shared = { color: '#ffffff', intensity: 3, decay: 0, range: 16, castShadows: true, shadow };
	const light =
		lamp === 'spot'
			? scene.createSpotLight({
					...shared,
					position: [0, 6, 0],
					direction: [0, -1, 0],
					angle: 1.3,
					penumbra: 0,
				})
			: scene.createPointLight({ ...shared, position: [0, 6, 0] });
	const ground = materials.standard({ color: '#d0d0d0', roughness: 1, specularIntensity: 0.1 });
	const unseen = materials.standard({
		color: '#000000',
		colorWrite: false,
		depthWrite: false,
		shadowSide: 'both',
	});
	scene.createMesh({
		mesh: geometry.box({ width: 30, height: 0.2, depth: 30 }),
		material: ground,
		position: [0, -0.1, 0],
		receiveShadows: true,
	});
	const plate = geometry.box({ width: 1.4, height: 0.2, depth: 2 });
	scene.createMesh({ mesh: plate, material: unseen, position: [-2, 0.4, 0], castShadows: true });
	scene.createMesh({ mesh: plate, material: unseen, position: [2, 3.5, 0], castShadows: true });
	page.onMessage((name, data) => {
		if (name === 'angle') light.setShadow({ angularSize: data as number });
	});
});
