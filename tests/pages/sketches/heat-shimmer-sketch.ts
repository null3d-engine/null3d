// Hot air over far paving, for the tests of @null3d/particles' heat shimmer. A road of light and dark
// squares runs from the camera to a wall of stripes. A box of hot air lies over the middle of the
// road and starts well behind a post near the camera. A mirror beside the post shows the same road.
// `?heat=` gives the strength, and without it the sketch makes no shimmer. `?taa=on` turns temporal
// anti-aliasing on. The sketch puts the switches of anti-aliasing and time in the page's own address.
import { defineSketch } from '@null3d/engine';
import { createHeatShimmer } from '@null3d/particles';

const squares = /* wgsl */ `
struct Uniforms { size: f32 }

fn unlit(input: SurfaceInput) -> vec4f {
    let cell = floor(input.uv * material.size);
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
	const camera = scene.createPerspectiveCamera({
		fov: 24,
		near: 0.5,
		far: 500,
		position: [0, 2, 0],
		target: [0, 2, -50],
	});
	scene.setActiveCamera(camera);
	const road = scene.createMesh({
		mesh: geometry.plane({ width: 100, height: 100 }),
		material: materials.shader({ wgsl: squares, uniforms: { size: 100 } }),
		position: [0, 0, -50],
	});
	road.setRotationEuler(-Math.PI / 2, 0, 0);
	scene.createMesh({
		mesh: geometry.plane({ width: 100, height: 6 }),
		material: materials.shader({ wgsl: squares, uniforms: { size: 60 } }),
		position: [0, 3, -90],
	});
	scene.createMesh({
		mesh: geometry.box({ width: 0.25, height: 3, depth: 0.25 }),
		material: materials.unlit({ color: '#e04020' }),
		position: [-0.7, 1.5, -8],
	});
	const pass = render.addPass({
		kind: 'reflection',
		writes: 'mirror',
		scale: 1,
		plane: { point: [0, 0.02, 0] },
	});
	const mirror = scene.createMesh({
		mesh: geometry.plane({ width: 1.2, height: 5 }),
		material: materials.shader({ wgsl: mirrorWgsl, textures: { mirror: textures.fromPass(pass) } }),
		position: [1.3, 0.02, -12],
	});
	mirror.setRotationEuler(-Math.PI / 2, 0, 0);
	const heat = params.get('heat');
	if (heat === null) return {};
	const shimmer = createHeatShimmer(ctx, camera, {
		air: [{ position: [0, 0, -60], size: [90, 3.5, 50] }],
		start: 10,
	});
	return {
		onLateUpdate() {
			shimmer.update(Number(heat));
		},
	};
});
