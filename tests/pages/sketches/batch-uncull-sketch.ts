// One batch whose rows sit behind the camera, and a vertex offset that draws them in front of it.
// The page turns the batch's culling off and on in turn, in every frame of play, and gives the
// frame a background color of its own: green while culling is off, blue while it is on. The color
// and the culling travel in the same frame's list, so a capture names the frame's culling by its
// own picture, whatever frame it replays.
import { defineSketch } from '@null3d/engine';

/** How far behind the camera the rows are placed, in meters. */
const BEHIND = 20;
/** How far the vertex offset moves every vertex, in the mesh's own space. */
const OFFSET = -40;
/** The background of a frame that turns culling off, and of one that turns it on. */
const UNCULLED_BACKGROUND = '#00ff00';
const CULLED_BACKGROUND = '#0000ff';

// The Vite plugin compiles tagged WGSL at build time, so the shaders hold these as literals.
if (BEHIND !== 20 || OFFSET !== -40)
	throw new Error('the shaders hold these as literals: update them');

const MOVED = /* wgsl */ `
fn vertexOffset(input: VertexInput) -> vec3f {
    // The offset moves the vertices out of the sphere that culling tests, which stays around the
    // row's authored place behind the camera.
    return vec3f(0.0, 0.0, -40.0);
}

fn unlit(input: SurfaceInput) -> vec4f {
    return vec4f(1.0, 0.0, 0.0, 1.0);
}
`;

export default defineSketch(({ scene, geometry, materials, time, page }) => {
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		position: [0, 0, 0],
		target: [0, 0, -1],
	});
	scene.setActiveCamera(camera);
	const material = materials.shader({ wgsl: MOVED, color: '#ff0000' });
	const batch = scene.createInstances(geometry.box({ width: 6, height: 6, depth: 6 }), 1, {
		material,
	});
	batch.positions.set([0, 0, BEHIND], 0);
	batch.markDirty();
	// The frame whose update first turns culling off or on, or -1 until the page asks.
	let start = -1;
	const off = page.onMessage((name) => {
		if (name !== 'start' || start !== -1) return;
		start = time.frame + 1;
		page.post('started');
	});
	return {
		onUpdate() {
			if (start === -1 || time.frame < start) return;
			// The engine applies this frame's settings and queued calls before it draws the frame,
			// so the frame's own background and culling agree: a green frame draws every row, and a
			// blue one leaves them out.
			const unculled = time.frame % 2 === 0;
			scene.setBackground(unculled ? UNCULLED_BACKGROUND : CULLED_BACKGROUND);
			batch.setFrustumCulled(!unculled);
		},
		onDestroy() {
			off();
		},
	};
});
