// Three bright unlit panes of different colors that overlap face on over a black background, each
// nearly opaque, in the camera's weighted layer, or with `?mode=moment` in the moment layer, which
// the page's `?moments=on` switch turns on. Where all three overlap, the layer covers almost the
// whole pixel, so its blend over the black background leaves its average color as it is. The
// average of the panes' light, tone mapped once, then draws the same on the 8-bit path as on HDR
// color, while an average of colors that were each tone mapped first draws another color.
import { defineSketch } from '@null3d/engine';
import { applySketchSwitches } from '../lib/sketch-switches';

const params = new URL(import.meta.url).searchParams;
const blending = params.get('mode') === 'moment' ? 'normal' : 'weighted';

/** The panes' light, past 1 so the tone curve bends each channel, and their places in depth. */
const PANES = [
	[[3.2, 0.25, 0.15], -0.2],
	[[0.2, 2.6, 0.3], 0],
	[[0.25, 0.3, 4.5], 0.2],
] as const;

export default defineSketch(({ scene, materials, geometry, quality }) => {
	applySketchSwitches(import.meta.url, quality);
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 0, 6], target: [0, 0, 0] }),
	);
	const pane = geometry.plane({ width: 3, height: 2 });
	for (const [[r, g, b], z] of PANES)
		scene.createMesh({
			mesh: pane,
			material: materials.unlit({
				color: [r, g, b],
				opacity: 0.995,
				alphaMode: 'blend',
				blending,
				depthWrite: false,
			}),
			position: [z * 2, z, z],
		});
});
