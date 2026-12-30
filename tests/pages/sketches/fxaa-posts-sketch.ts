// Colored posts in front of slanted strips of two grays, for tests/image/fxaa-posts.spec.ts. Every
// edge between two strips ends at a post on both sides, and each post is about as bright as the
// grays, so only its hue shows that a blend along the edge took it in. The materials take no light.
import { defineSketch } from '@null3d/engine';
import { POST_STEP, POST_WIDTH, POSTS_VIEW, STRIP_HEIGHT, STRIP_SLOPE } from '../lib/fxaa-posts';

const [WIDTH, HEIGHT] = POSTS_VIEW;

export default defineSketch(({ scene, materials, geometry }) => {
	// One world unit is one pixel, so the posts' sides lie on the borders between pixels.
	const camera = scene.createOrthographicCamera({ height: HEIGHT, near: 0.1, far: 100 });
	camera.setPosition(0, 0, 10);
	scene.setActiveCamera(camera);
	scene.setBackground('#5f5f5f');
	const mesh = geometry.plane({ width: 1, height: 1 });
	const gray = materials.unlit({ color: '#dedede' });
	const angle = Math.atan(STRIP_SLOPE);
	// The strips climb past the picture's top and bottom, and the background shows between them.
	const reach = Math.ceil((HEIGHT + WIDTH * STRIP_SLOPE) / 2 / (2 * STRIP_HEIGHT)) + 1;
	for (let k = -reach; k <= reach; k++)
		scene.createMesh({
			mesh,
			material: gray,
			position: [0, k * 2 * STRIP_HEIGHT, 0],
			rotation: [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)],
			scale: [2 * WIDTH, STRIP_HEIGHT * Math.cos(angle), 1],
		});
	const colors = ['#e23e20', '#145ae6', '#1ea03c'];
	for (const [k, color] of colors.entries()) {
		const material = materials.unlit({ color });
		for (let left = k * POST_STEP; left < WIDTH; left += colors.length * POST_STEP)
			scene.createMesh({
				mesh,
				material,
				position: [left + POST_WIDTH / 2 - WIDTH / 2, 0, 1],
				scale: [POST_WIDTH, HEIGHT, 1],
			});
	}
	return {};
});
