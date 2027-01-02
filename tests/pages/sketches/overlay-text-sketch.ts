// A panel of white text, drawn in the scene or on an overlay, at the same pixels of the canvas.
// `where` is `scene` for an opaque plane of the scene, `blend` for a see-through one and `overlay`
// for one on an overlay. `both` draws the scene's see-through panel, and the overlay's under it.
// `scale` fixes the render scale, and `bloom` turns bloom on.
import { defineSketch, type Vec3 } from '@null3d/engine';
import { GROUND, PANEL, paintText } from '../lib/overlay-text';

const MENU = 1 << 8;

export default defineSketch(({ scene, geometry, materials, textures, engine, quality, post }) => {
	const params = new URL(import.meta.url).searchParams;
	const where = params.get('where') ?? 'overlay';
	const scale = Number(params.get('scale') ?? 1);
	quality.set({ minRenderScale: scale, maxRenderScale: scale });
	if (params.has('bloom')) post.set({ bloom: { intensity: 0.2 } });
	scene.setBackground(GROUND);

	// One unit of the scene is one CSS pixel too, from the canvas's top left corner.
	const { width, height, pixelRatio } = engine.viewport;
	const edges = { left: 0, right: width, top: 0, bottom: -height };
	scene.setActiveCamera(
		scene.createOrthographicCamera({ ...edges, near: 0.1, far: 20, position: [0, 0, 10] }),
	);

	const quad = geometry.plane({ width: PANEL.width, height: PANEL.height });
	const draw = (kind: string, down = 0) => {
		const canvas = new OffscreenCanvas(PANEL.width * pixelRatio, PANEL.height * pixelRatio);
		const opaque = kind === 'scene';
		const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
		paintText(context, pixelRatio, opaque ? GROUND : undefined);
		const position: Vec3 = [
			PANEL.left + PANEL.width / 2,
			-(PANEL.top + down + PANEL.height / 2),
			0,
		];
		const layers = kind === 'overlay' ? MENU : 1;
		const toneMapped = false;
		// The ground takes no tone curve, unlike the scene's background.
		if (!opaque) {
			const ground = materials.unlit({ color: GROUND, toneMapped });
			scene.createMesh({ mesh: quad, material: ground, position, layers });
		}
		const map = textures.fromCanvas(canvas, { mipmaps: false });
		const text = scene.createMesh({
			mesh: quad,
			material: materials.unlit({
				color: '#ffffff',
				map,
				toneMapped,
				...(!opaque && { alphaMode: 'blend' as const }),
			}),
			position: [position[0], position[1], 0.1],
			layers,
		});
		text.setRenderOrder(1);
	};
	if (where !== 'scene' && where !== 'blend') scene.createOverlay({ layers: MENU });
	if (where === 'both') {
		draw('blend');
		draw('overlay', PANEL.height + PANEL.top);
	} else draw(where);
	return {};
});
