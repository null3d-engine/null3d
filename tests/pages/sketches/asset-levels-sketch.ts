// The asset tool's two level scenes, which the picture tests draw: `?scene=tree` loads a tree whose
// crown is a list of separate leaf cards, and `?scene=grid` loads a flat grid whose texture repeats
// across it. The tool builds both into levels. The tree's crown thins its cards: a low threshold
// thins it near the camera, where the crown is big enough to judge, to about two fifths of its
// cards, which the first lower level draws, grown to keep the crown's cover. The grid's coarsest
// level reports the slide of its texture coordinates: with the weight, that error keeps the level
// out at a distance, and a finer one draws here, so the checker stays square. The level files come
// from `tests/lib/asset-levels-scenes.ts`.
import { defineSketch } from '@null3d/engine';
import { AMBIENT, SUN } from '../../../bench/scenes/spec';

const params = new URL(import.meta.url).searchParams;

/** The level file of each scene, from the test page's folder. */
const FILES = {
	tree: 'assets/models/optimized/levels/asset-card-tree.glb',
	grid: 'assets/models/optimized/levels/asset-bent-grid.glb',
} as const;

/**
 * The threshold in pixels of each scene. The tree's crown starts to thin where its median card
 * spans the card-thinning setting's pixels times the threshold. Here a median card spans about 18
 * pixels, so the tree's threshold keeps about two fifths of the cards: past the share where the
 * level of seven tenths switches in, and short of the next level's. The grid takes 12: its
 * coarsest level's error of about 5.5 cm then switches in 1.42 m out, past the camera's level
 * distance of 1.23 m, to the grid's center less half its radius, so a finer level draws. Without
 * the texture coordinates in the error, that level reports under a millimeter and switches in a
 * few millimeters out, and the checker slides.
 */
const THRESHOLD = { tree: 2.4, grid: 12 } as const;

export default defineSketch(async ({ scene, assets, post, quality }) => {
	const name = (params.get('scene') ?? 'tree') as keyof typeof FILES;
	const file = FILES[name];
	if (!file) throw new Error(`no level scene is named ${name}`);
	quality.set({ lodThreshold: THRESHOLD[name] });
	post.set({ toneMapping: 'none' });
	scene.setBackground('#60666e');
	scene.createDirectionalLight(SUN);
	scene.createAmbientLight(AMBIENT);
	scene.instantiate(await assets.loadGltf(file));
	if (name === 'tree') {
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				fov: 40,
				near: 0.1,
				far: 40,
				position: [0, 1.1, 4.9],
				target: [0, 0.8, 0],
			}),
		);
		return {};
	}
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 60,
			near: 0.05,
			far: 20,
			position: [0.45, 1.45, 0.45],
			target: [0, 0, 0],
		}),
	);
	return {};
});
