// A physical sky over a horizontal view from a camera above the ground, with the fog either off or
// taking the whole background, to measure whether the fog's color in each direction is the sky's.
// The fog has no color of its own, so it takes the sky's.
// ?sun= sets the sun's azimuth in degrees from +X toward +Z, ?elev= its height in degrees,
// ?fog=on puts the fog behind the sky, and ?wall=1 puts a far unlit wall in the view, which takes
// the fog of a surface in the same direction. The sun's disc stays out, so the sky has no very
// bright pixel. ?steps=1 puts four dark unlit walls in the view, each farther than the last, from a
// thin fog to a thick one, so the haze over near things shows beside the haze at the sky. ?moon=1 puts the sun under the horizon and the moon at the sun's place, so the sky
// is lit by the moon alone.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const SUN = Number(params.get('sun') ?? 270);
const ELEV = Number(params.get('elev') ?? 8);
const FOG = params.get('fog') === 'on';
const WALL = params.get('wall') === '1';
const STEPS = params.get('steps') === '1';
const MOON = params.get('moon') === '1';
const radians = (degrees: number) => (degrees * Math.PI) / 180;

export default defineSketch(({ scene, geometry, materials, post }) => {
	post.set({ toneMapping: 'none', exposure: 1 });
	const sunY = Math.sin(radians(ELEV));
	const sunXZ = Math.cos(radians(ELEV));
	const sun = [sunXZ * Math.cos(radians(SUN)), sunY, sunXZ * Math.sin(radians(SUN))] as [
		number,
		number,
		number,
	];
	const under = [-0.25, -Math.cos(radians(40)), 0.35] as [number, number, number];
	scene.setBackground({
		atmosphere: {
			sunPosition: MOON ? under : sun,
			sunIntensity: 3.6,
			moonPosition: MOON ? sun : [0, 1, 0],
			moonIntensity: MOON ? 3.6 : 0,
			showSunDisc: false,
			cloudCoverage: 0,
		},
	});
	if (FOG) scene.setFog({ density: 0.02, background: 1 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			near: 1,
			far: 42000,
			position: [0, 2, 0],
			target: [0, 2, -1],
		}),
	);
	if (WALL)
		scene.createMesh({
			mesh: geometry.box({ width: 3000, height: 1200, depth: 10 }),
			material: materials.unlit({ color: '#202020' }),
			position: [0, 32, -9000],
		});
	// Each wall takes the same part of the view, a fifth of its width, at its own distance.
	if (STEPS)
		[12, 35, 80, 300].forEach((away, k) => {
			scene.createMesh({
				mesh: geometry.box({ width: away * 0.26, height: away * 0.4, depth: away * 0.02 }),
				material: materials.unlit({ color: '#202020' }),
				position: [away * (k - 1.5) * 0.31, 2, -away],
			});
		});
});
