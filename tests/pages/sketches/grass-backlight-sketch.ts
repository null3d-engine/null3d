// Light through the grass blades, which the manifest's grass-backlight tests draw.
//
// One low sun lights a small mown field, with no ambient light and no tone curve, against black
// ground and a black sky. ?side=behind puts the sun behind the grass, and ?side=front puts it
// behind the camera. ?wall adds a wall between the sun and the field, whose shadow shades the right
// half. ?view=tuft draws one tuft close up, for the glow at its roots and its tips.
import { defineSketch } from '@null3d/engine';
import { createGrass } from '@null3d/grass';

/** The blades' color, which the glow keeps. Saturated, so a stray tint shows. */
const COLOR = '#2aa0d8';
/** One tuft of a lawn, at the middle of the field. */
const TUFT = { x: 0, z: 0, size: 0.01 } as const;
/** The field's square: 5 meters on each side, from z = -2 to z = 3. */
const FIELD = { x: 0, z: 0.5, size: 5 } as const;

const params = new URL(import.meta.url).searchParams;
const FRONT = params.get('side') === 'front';
const CLOSE = params.get('view') === 'tuft';
const WALL = params.has('wall');

export default defineSketch(async (ctx) => {
	const { scene, post } = ctx;
	post.set({ toneMapping: 'none' });
	scene.setBackground('#000000');
	scene.createDirectionalLight({
		// The light travels down at about 17 degrees, from behind the grass or from behind the camera.
		direction: [0, -0.3, FRONT ? -1 : 1],
		intensity: 2,
		castShadows: !CLOSE,
		shadow: { cascades: 1, mapSize: 2048, distance: 30 },
	});
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.02,
		far: 50,
		position: CLOSE ? [0, 0.55, 0.85] : [0, 0.65, 3.8],
		target: CLOSE ? [0, 0.14, 0] : [0, 0.3, 0.2],
	});
	scene.setActiveCamera(camera);
	if (!CLOSE) {
		scene.createMesh({
			mesh: ctx.geometry.plane({ width: 20, height: 20 }),
			material: ctx.materials.unlit({ color: '#000000' }),
			rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		});
	}
	if (WALL) {
		scene.createMesh({
			mesh: ctx.geometry.box({ width: 8, height: 3, depth: 0.2 }),
			material: ctx.materials.standard({ color: '#000000', roughness: 1, specularIntensity: 0 }),
			position: [4, 1.5, -2.6],
			castShadows: true,
		});
	}
	await createGrass(ctx, {
		height: () => 0,
		area: CLOSE ? TUFT : FIELD,
		count: CLOSE ? 1 : 1800,
		seed: 5,
		// A mown lawn, whose glow keeps the color that it is given. The color is saturated, so that a
		// stray tint shows.
		clump: 0,
		color: COLOR,
		blades: CLOSE ? 13 : 11,
		segments: 3,
		camera,
	});
});
