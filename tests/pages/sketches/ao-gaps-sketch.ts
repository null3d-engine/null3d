// Tiles on a wall with narrow gaps between them, in one color, lit by ambient light alone. The
// gaps are a few pixels wide and as deep as a tile is thick, so ambient occlusion's steps, which run
// at half the render size, see the floor of each as a texel or two that no texel beside it
// continues. The floor lies behind the tiles, and the occlusion must darken it. The color is
// dark under a strong light, so almost no light bounces back into a gap. ?ao turns the occlusion on.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;

/** The camera's distance from the tiles' faces, in meters, and its field of view, in degrees. */
const AWAY = 5;
const FOV = 60;
/** The height of the picture that the gaps' widths count in, in pixels. */
const ROWS = 900;
const PIXEL = (2 * AWAY * Math.tan((FOV * Math.PI) / 360)) / ROWS;
/** The gaps' widths in pixels, from the left, the tiles' width and their thickness, in meters. */
const GAPS = [3, 4, 5, 6];
const TILE = 0.8;
const THICK = 0.04;

export default defineSketch(({ scene, geometry, materials, post, quality }) => {
	quality.set({ governor: false, aoScale: 0.5 });
	post.set({
		ao: params.has('ao') ? { radius: 0.25 } : false,
		bloom: false,
		vignette: false,
		toneMapping: 'none',
	});
	scene.setBackground('#8090a0');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: FOV,
			near: 0.1,
			far: 100,
			position: [0, 0, AWAY],
			target: [0, 0, 0],
		}),
	);
	scene.createAmbientLight({ color: '#ffffff', intensity: 30 });
	const material = materials.standard({ color: [0.02, 0.02, 0.02], roughness: 1, metalness: 0 });
	const box = (width: number, height: number, x: number, z: number) =>
		scene.createMesh({
			mesh: geometry.box({ width, height, depth: THICK }),
			material,
			position: [x, 0, z],
		});
	// The wall behind the tiles, which shows as the floor of each gap.
	box(14, 8, 0, -1.5 * THICK);
	// The first gap starts one tile and a half left of the middle, and a tile follows each gap.
	let x = -1.5 * TILE;
	box(4, 3, x - 2, -0.5 * THICK);
	for (const wide of GAPS) {
		x += wide * PIXEL;
		box(TILE, 3, x + TILE / 2, -0.5 * THICK);
		x += TILE;
	}
});
