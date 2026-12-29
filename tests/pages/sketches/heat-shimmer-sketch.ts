// Hot air over far paving, for the tests of @null3d/particles' heat shimmer. A road of light and dark
// squares runs from the camera to a wall of squares. A box of hot air lies over the far half of the
// road, well behind a row of posts near the camera. A mirror lies on the road before the hot air and
// shows the wall behind it.
// `?view=down` looks steeply down on two more boxes of hot air from a camera that a turned parent
// carries, with a shifted lens. `?heat=` gives the strength, and without it the sketch makes no shimmer. `?taa=on` turns temporal
// anti-aliasing on. The sketch puts the switches of anti-aliasing and time in the page's own address.
import { defineSketch } from '@null3d/engine';
import { createHeatShimmer } from '@null3d/particles';

const squares = /* wgsl */ `
struct Uniforms { cells: vec2f }

fn unlit(input: SurfaceInput) -> vec4f {
    let cell = floor(input.uv * material.cells);
    let odd = fract((cell.x + cell.y) * 0.5) * 2.0;
    return vec4f(vec3f(0.12 + 0.6 * odd), 1.0);
}
`;

const mirrorWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn unlit(input: SurfaceInput) -> vec4f {
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    return vec4f(textureSampleLevel(mirror, mirrorSampler, reflection_uv(clip, vec2f(0.0)), 0.0).rgb, 1.0);
}
`;

export default defineSketch(async (ctx) => {
	const { scene, geometry, materials, post, render, textures } = ctx;
	const params = new URL(import.meta.url).searchParams;
	scene.setBackground('#7090c0');
	post.set({ toneMapping: 'none', taa: params.get('taa') === 'on' });
	const down = params.get('view') === 'down';
	const crane = scene.createGroup({ position: [12, 9, -52] });
	crane.setRotationEuler(0, 0.6, 0);
	const camera = scene.createPerspectiveCamera(
		down
			? { fov: 50, near: 0.5, far: 500, parent: crane, position: [0, 5, 4], target: [0, -4, -4] }
			: { fov: 24, near: 0.5, far: 500, position: [0, 2, 0], target: [0, 2, -50] },
	);
	if (down) camera.setLensShift(0.1, -0.15);
	scene.setActiveCamera(camera);
	const road = scene.createMesh({
		mesh: geometry.plane({ width: 100, height: 100 }),
		material: materials.shader({
			wgsl: squares,
			uniforms: { cells: down ? [100, 100] : [25, 25] },
		}),
		// The road runs on behind the camera. A corner in the plane of the lens has no depth to divide by,
		// and the software GPU then draws the road over the picture in wedges.
		position: [0, 0, -45],
	});
	road.setRotationEuler(-Math.PI / 2, 0, 0);
	scene.createMesh({
		mesh: geometry.plane({ width: 100, height: 6 }),
		material: materials.shader({ wgsl: squares, uniforms: { cells: [50, 3] } }),
		position: [0, 3, -90],
	});
	// Each edge of each post shows a rim where the bend takes the post's color, so many posts make a
	// lost depth check plain.
	const rail = geometry.box({ width: 0.12, height: 3, depth: 0.12 });
	const red = materials.unlit({ color: '#e04020' });
	for (let at = 0; at < 9; at++)
		scene.createMesh({ mesh: rail, material: red, position: [-2.8 + 0.7 * at, 1.5, -8] });
	const pass = render.addPass({
		kind: 'reflection',
		writes: 'mirror',
		scale: 1,
		plane: { point: [0, 0.02, 0] },
	});
	const mirror = scene.createMesh({
		mesh: geometry.plane({ width: 4, height: 12 }),
		material: materials.shader({ wgsl: mirrorWgsl, textures: { mirror: textures.fromPass(pass) } }),
		position: [2.6, 0.02, -27],
	});
	mirror.setRotationEuler(-Math.PI / 2, 0, 0);
	const heat = params.get('heat');
	if (heat === null) return {};
	const shimmer = createHeatShimmer(ctx, camera, {
		air: down
			? [
					{ position: [1, 0, -66], size: [6, 3, 6] },
					{ position: [6, 0, -58], size: [2, 2, 10] },
					{ position: [12, 0, -61], size: [6, 4, 2], strength: 0.6 },
				]
			: [{ position: [0, 0, -60], size: [90, 3.5, 50] }],
		// The road's hot air reaches nearer than this, so the picture shows that its near part stays
		// still.
		start: down ? 0 : 45,
		ripple: down ? 0.6 : 0.1,
	});
	return {
		onLateUpdate() {
			shimmer.update(Number(heat));
		},
	};
});
