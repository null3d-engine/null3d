// A game's menu that the engine draws over the finished picture. A car turns on a stand in a paint
// shop (shop.ts), and an overlay shows a list of paints, the price and a control of the render scale
// (menu.ts). The scene gets softer at a lower scale, and the menu stays sharp, because an overlay
// draws at the canvas's own pixels after the upscale. The font is a file that the sketch loads. The
// sketch paints the words into an atlas (atlas.ts), and each word and panel is a row of an instance
// batch (sheet.ts). The list scrolls inside a window that the shader cuts. It walks down the paints
// by itself until a click, a tap or an arrow key picks one.
import { defineSketch, math } from '@null3d/engine';
import { interact } from '../lib/interact';
import { loadFont } from './atlas';
import { createMenu, LAST, PAINTS, SCALES } from './menu';
import { createShop } from './shop';

/** The layer of the menu, which the overlay draws and the camera leaves out. */
const MENU = 1 << 8;
/** The seconds that the list rests on each paint, and the share of them in which it moves on. */
const [REST, MOVE] = [2.6, 0.3];

/** The place of the list's mark at a time, in rows: down the paints and up again, with rests. */
function walk(t: number): number {
	const step = Math.floor(t / REST);
	const at = (k: number) => LAST - Math.abs(LAST - (k % (2 * LAST)));
	return math.lerp(at(step), at(step + 1), math.smoothstep((t / REST) % 1, 1 - MOVE, 1));
}

export default defineSketch(async (ctx) => {
	const { scene, assets, post, quality, time, input, engine } = ctx;
	scene.setBackground('#090b10');
	scene.setEnvironment(await assets.builtinEnvironment('room'), { intensity: 0.6 });
	post.set({ bloom: { intensity: 0.2, threshold: 1.1 }, ao: { radius: 0.4 }, vignette: {} });
	const camera = scene.createPerspectiveCamera({
		fov: 38,
		position: [4.2, 1.9, 5.6],
		target: [0, 0.6, 0],
	});
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, { target: [0, 0.6, 0] });
	scene.createDirectionalLight({
		direction: [0.5, -0.9, -0.35],
		color: '#ffe2bf',
		intensity: 2.4,
		castShadows: true,
		shadow: { distance: 16 },
	});
	const { stand, paint } = createShop(ctx, PAINTS[0][2]);

	// The menu. With no camera of its own, an overlay counts in CSS pixels.
	scene.createOverlay({ layers: MENU });
	const family = 'Menu font';
	await loadFont(family, new URL('./barlow-condensed.woff2', import.meta.url));
	const menu = createMenu(ctx, MENU, family);

	// The preset's own range, which Auto gives back.
	const { minRenderScale, maxRenderScale } = quality.settings;
	let scale = 0;
	const pickScale = (next: number) => {
		scale = next;
		const [, low, high] = SCALES[next] as (typeof SCALES)[number];
		quality.set({
			minRenderScale: low || minRenderScale,
			maxRenderScale: high || maxRenderScale,
		});
	};
	input.actions.define({ up: ['ArrowUp'], down: ['ArrowDown'], scale: ['KeyR'] });

	/** The paint that the user picked, or -1 while the list walks by itself. */
	let picked = -1;
	let row = 0;
	let painted = -1;
	let moved = 0;

	return {
		onUpdate(dt) {
			view.update(dt);
			stand.setRotationEuler(0, 0.6 + time.now * 0.2, 0);

			// A press that does not move is a click. A drag turns the camera.
			if (input.wasPressed('Mouse0')) moved = 0;
			moved += Math.abs(input.pointer.dragDx) + Math.abs(input.pointer.dragDy);
			if (input.wasReleased('Mouse0') && moved < 10) {
				const hit = menu.hit(input.pointer.x, input.pointer.y);
				if (hit.scale !== undefined) pickScale(hit.scale);
				picked = hit.paint ?? picked;
			}
			const step = Number(input.wasPressed('down')) - Number(input.wasPressed('up'));
			if (step !== 0) picked = math.clamp(Math.round(row) + step, 0, LAST);
			if (input.wasPressed('scale')) pickScale((scale + 1) % SCALES.length);

			row = picked < 0 ? walk(time.now) : math.damp(row, picked, 10, dt);
			if (picked >= 0 && Math.abs(row - picked) < 0.002) row = picked;
			const nearest = Math.round(row);
			if (nearest !== painted) {
				painted = nearest;
				paint.set({ color: (PAINTS[nearest] as (typeof PAINTS)[number])[2] });
			}

			const wide = menu.show(row, scale);
			if (wide === 0) return;
			// The car stands beside the panel, or over it on an upright screen, which is narrow.
			const { width, height } = engine.viewport;
			const upright = height > width;
			camera.setLensShift(upright ? 0 : wide / width / 2, upright ? -0.2 : 0);
			camera.setFov(upright ? 66 : 38);
		},
	};
});
