// A floor under a grid of panes that cast sun shadows, for the page that measures what tinted
// shadows cost (tests/pages/colored-shadow-cost.ts): the page switches every pane's material
// between no tint and red in turns. The panes only cast, so the floor's pixels and the sun's
// cascade draws are the same on both sides, and the difference is the tint pass and tint samples.
import { defineSketch } from '@null3d/engine';
import {
	AMBIENT,
	CAMERA,
	FLOOR_COLOR,
	SUN_DIRECTION,
	SUN_INTENSITY,
	TINTS,
} from '../lib/colored-shadow-scene.ts';

const COLS = 8;
const ROWS = 5;
const PANE_SIZE = [1.6, 1.6, 0.08] as const;
const SPACING = 2.2;

export default defineSketch(({ scene, geometry, materials, quality, post, page }) => {
	quality.set({ governor: false, shadowFilter: 3, farCascadeInterval: 1 });
	post.set({ toneMapping: 'none', ao: false, ssr: false });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: CAMERA.fov,
			position: [...CAMERA.position],
			target: [...CAMERA.target],
			near: 0.5,
			far: 60,
		}),
	);
	scene.createAmbientLight({ color: '#ffffff', intensity: AMBIENT });
	scene.createDirectionalLight({
		direction: [...SUN_DIRECTION],
		color: '#ffffff',
		intensity: SUN_INTENSITY,
		castShadows: true,
		shadow: { distance: 40 },
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 40, height: 40 }),
		material: materials.standard({
			color: [...FLOOR_COLOR],
			roughness: 1,
			metalness: 0,
			specularIntensity: 0,
		}),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	const material = materials.standard({
		color: [0.4, 0.4, 0.4],
		roughness: 1,
		metalness: 0,
		specularIntensity: 0,
		colorWrite: false,
		depthWrite: false,
		shadowSide: 'both',
	});
	const pane = geometry.box({
		width: PANE_SIZE[0],
		height: PANE_SIZE[1],
		depth: PANE_SIZE[2],
	});
	for (let row = 0; row < ROWS; row++)
		for (let col = 0; col < COLS; col++)
			scene.createMesh({
				mesh: pane,
				material,
				position: [
					(col - (COLS - 1) / 2) * SPACING,
					2 + (row % 2) * 0.6,
					(row - (ROWS - 1) / 2) * SPACING - 0.4,
				],
				castShadows: true,
			});
	page.onMessage((message) => {
		if (message !== 'tint' && message !== 'tint-off') return;
		material.setUniform(
			'shadowTransmission',
			message === 'tint' ? TINTS.red : ([0, 0, 0] as const),
		);
		void scene.warmUp().then(() => page.post('settled', { tinted: message === 'tint' }));
	});
});
