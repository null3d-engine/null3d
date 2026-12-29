// Light through the grass blades, which the manifest's grass-backlight test draws.
//
// A low sun behind the grass lights a small mown field, with no ambient light and no tone curve,
// against black ground and a black sky. A wall between the sun and the field shades its right half.
import { defineSketch } from '@null3d/engine';
import { createGrass } from '@null3d/grass';

export default defineSketch(async (ctx) => {
	const { scene, post, materials, geometry } = ctx;
	post.set({ toneMapping: 'none' });
	scene.setBackground('#000000');
	scene.createDirectionalLight({
		// The light travels down at about 17 degrees, toward the camera.
		direction: [0, -0.3, 1],
		intensity: 2,
		castShadows: true,
		shadow: { cascades: 1, mapSize: 2048, distance: 30 },
	});
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.02,
		far: 50,
		position: [0, 0.65, 3.8],
		target: [0, 0.3, 0.2],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.plane({ width: 20, height: 20 }),
		material: materials.unlit({ color: '#000000' }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
	});
	scene.createMesh({
		mesh: geometry.box({ width: 8, height: 3, depth: 0.2 }),
		material: materials.standard({ color: '#000000', roughness: 1, specularIntensity: 0 }),
		position: [4, 1.5, -2.6],
		castShadows: true,
	});
	await createGrass(ctx, {
		height: () => 0,
		area: { x: 0, z: 0.5, size: 5 },
		count: 1800,
		seed: 5,
		// A mown lawn, whose glow keeps the color that it is given. The color is saturated, so that a
		// stray tint shows.
		clump: 0,
		color: '#2aa0d8',
		blades: 11,
		camera,
	});
});
