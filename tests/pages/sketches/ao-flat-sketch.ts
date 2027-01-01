// A wall just above a floor, seen at a low camera angle, in one color and lit by ambient light
// alone. The camera looks down about 11 degrees and turns about 17 degrees aside, as a player's
// does. The view is orthographic, so the depth copy shows the floor as a thin band close to the
// wall: a search that keeps each depth sample thin can leave sky between its samples and lighten
// the wall. The color is dark under a strong light, so almost no light bounces back. ?ao turns the
// occlusion on, and ?gap sets how far above the floor the point at the picture's center lies on
// the wall, in meters (0.03 by default).
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;

/** The camera's distance from the wall, in meters, and the view's height, in meters. */
const AWAY = 10;
const HEIGHT = 0.6;
/** The camera's turn: its look down and its turn aside from the wall's normal, in radians. */
const TILT = 0.2;
const YAW = 0.3;

export default defineSketch(({ scene, geometry, materials, post, quality }) => {
	const gap = Number(params.get('gap') ?? 0.03);
	quality.set({ governor: false, aoScale: 0.5 });
	post.set({
		ao: params.has('ao') ? { radius: 0.25 } : false,
		bloom: false,
		vignette: false,
		toneMapping: 'none',
	});
	scene.setBackground('#8090a0');
	// The camera's direction toward its target, turned about the vertical by the yaw and then
	// tilted down.
	const c = Math.cos(TILT);
	const s = Math.sin(TILT);
	const toward = [Math.sin(YAW) * c, s, Math.cos(YAW) * c] as const;
	const target = [0, gap, 0] as const;
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			height: HEIGHT,
			near: 0.1,
			far: 40,
			position: [
				target[0] + toward[0] * AWAY,
				target[1] + toward[1] * AWAY,
				target[2] + toward[2] * AWAY,
			],
			target: [target[0], target[1], target[2]],
		}),
	);
	scene.createAmbientLight({ color: '#ffffff', intensity: 30 });
	const material = materials.standard({ color: [0.02, 0.02, 0.02], roughness: 1, metalness: 0 });
	// A floor, and a wall that rises from the floor at the origin's depth.
	scene.createMesh({
		mesh: geometry.box({ width: 18, height: 1, depth: 18 }),
		material,
		position: [0, -0.5, 0],
	});
	scene.createMesh({
		mesh: geometry.box({ width: 18, height: 18, depth: 1 }),
		material,
		position: [0, 0, -0.5],
	});
});
