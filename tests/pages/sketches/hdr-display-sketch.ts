// Panels of unlit light in two rows, white above and orange below, from a quarter of white to 64
// times white. tests/image/hdr-display.spec.ts draws them with and without an HDR screen and
// compares each panel. `steps=on` adds sharpening, grading and bloom, so the frame draws in two
// steps and every later step of the picture meets light brighter than white. `preset=low` changes
// the preset after the start.
import { defineSketch } from '@null3d/engine';
import { LIGHTS, PANELS } from '../lib/hdr-display';

const params = new URL(import.meta.url).searchParams;
const STEPS = params.get('steps') === 'on';
const LOW = params.get('preset') === 'low';

export default defineSketch(({ scene, materials, geometry, post, quality }) => {
	// Low smooths edges another way, so the engine sets up its output again.
	if (LOW) quality.setPreset('low');
	post.set({
		toneMapping: 'aces',
		...(STEPS && {
			sharpen: 0.6,
			grading: { saturation: 1.1, gain: [1.05, 1.02, 0.98] },
			bloom: { intensity: 0.02, threshold: 1 },
		}),
	});
	scene.setBackground('#0c1016');
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			left: 0,
			right: LIGHTS.length,
			bottom: 0,
			top: 2,
			position: [0, 0, 5],
			target: [0, 0, 0],
		}),
	);
	const panel = geometry.plane({ width: PANELS.side, height: PANELS.side });
	for (const [row, hue] of PANELS.hues.entries())
		for (const [column, light] of LIGHTS.entries())
			scene.createMesh({
				mesh: panel,
				material: materials.unlit({
					color: [hue[0] * light, hue[1] * light, hue[2] * light],
				}),
				position: [column + 0.5, 1.5 - row, 0],
			});
	return {};
});
