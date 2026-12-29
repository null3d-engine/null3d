// Screen-space bounce light: a plastered room open at the front and the top, with a red wall at the
// left, a green wall at the right, a pale back wall and a stone floor, lit by the built-in room
// environment. White spheres on plinths, a table, chairs and potted plants stand in it and take the
// walls' colors too. Each wall's light lands on the floor and the back wall beside it: red at the
// left, green at the right, which the environment's uniform light cannot show. The walls take the environment's light
// strongly and the pale surfaces take it dimly, so the color that the walls throw reads at a
// glance. Every 4 seconds the bounce light turns off and on again. Press B to take it over and
// switch it yourself; the cycle does not run it again. The pointer turns the camera around the room.
import { defineSketch } from '@null3d/engine';
import { type BounceState, showBounce, toggledBounce } from '../lib/bounce';
import { grounded, interact } from '../lib/interact';
import { flowerPot, loadObjects, type ObjectPlaces, potGroup, standObjects } from '../lib/objects';
import { reportLoading } from '../lib/progress';
import { loadTownScans, type ScanName, scanSurface } from '../lib/scans';

/** The point that the controls orbit, and that the camera looks at first. */
const TARGET = [0, 0.8, -1.4] as const;

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials, time, input, page, post } = ctx;
	reportLoading(ctx);
	const [environment, scans, objects] = await Promise.all([
		assets.builtinEnvironment('room'),
		loadTownScans(ctx),
		loadObjects(ctx),
	]);
	scene.setEnvironment(environment);
	scene.setBackground('#1a1d24');
	post.set({ ao: { radius: 0.4 }, vignette: { intensity: 0.3 }, sharpen: 0.25 });
	const camera = scene.createPerspectiveCamera({
		fov: 58,
		position: [0, 1.4, 3.6],
		target: TARGET,
	});
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, { target: TARGET, ...grounded(9) });

	// Each surface's share of the environment's light, through its material's `envIntensity`. The
	// scans give it relief, and its color stays even, so the bounced color reads on it.
	const surface = (
		scan: ScanName,
		color: readonly [number, number, number],
		size: [number, number, number],
		position: [number, number, number],
		envIntensity: number,
	) =>
		scene.createMesh({
			mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
			material: scanSurface(ctx, scans, scan, {
				color,
				drift: 0.12,
				hue: 0,
				envIntensity,
				vertexColors: false,
			}),
			position,
		});
	// The pale surfaces take little of the environment's light, so the color that the walls throw
	// shows against a dim floor and back wall.
	surface('flags', [0.6, 0.6, 0.6], [6, 0.2, 6], [0, -0.1, 0], 0.3);
	surface('plaster', [0.6, 0.6, 0.6], [6, 3, 0.2], [0, 1.5, -3.1], 0.3);
	// The walls take four times as much of it and more, so each throws a strong color into the room.
	surface('plaster', [0.89, 0.016, 0.007], [0.2, 3, 6], [-3.1, 1.5, 0], 4);
	surface('plaster', [0.01, 0.67, 0.012], [0.2, 3, 6], [3.1, 1.5, 0], 4);
	// White spheres on plinths show the color that reaches each of their sides.
	const white = materials.standard({ color: '#e8e6e2', roughness: 0.6, envIntensity: 0.3 });
	const ball = geometry.sphere({ radius: 0.42, widthSegments: 48, heightSegments: 24 });
	for (const x of [-2.1, 2.1]) {
		surface('plaster', [0.6, 0.6, 0.6], [0.62, 0.7, 0.62], [x, 0.35, -1.9], 0.3);
		scene.createMesh({ mesh: ball, material: white, position: [x, 1.12, -1.9] });
	}
	const places: ObjectPlaces = {
		'cafe-table': [{ x: 0, y: 0, z: -1.6, yaw: 0.4, size: 1 }],
		'cafe-chair': [
			{ x: -0.72, y: 0, z: -1.35, yaw: 1.5, size: 1 },
			{ x: 0.7, y: 0, z: -1.95, yaw: -1.3, size: 1 },
		],
	};
	potGroup(places, { x: -1.15, y: 0, z: -2.5 });
	flowerPot(places, { x: 1.15, y: 0, z: -2.55 }, 1.8);
	standObjects(ctx, objects, places);

	let manual: BounceState | null = null;
	return {
		onUpdate(dt: number) {
			view.update(dt);
			if (!time.held && input.wasPressed('KeyB')) {
				manual = toggledBounce(time.now, manual);
				page.post('toast', `Bounce light: ${manual === 'on' ? 'on' : 'off'}`);
			}
			// A held frame shows the light from the cycle's first half, and no input reaches it.
			showBounce(ctx, time.held ? 0 : time.now, manual);
		},
	};
});
