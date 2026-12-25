// Shaders that read a texture of one layer as a texture array. In the middle lies a ground of one
// layer whose two maps are plain textures made by hand. At each side lies a square whose shader
// reads layer 0 of a texture array: the left one gets a texture that is new, and the right one a
// texture that a third square has drawn as a plain map before.
//
// Before them, the scene makes textures of the same size and format that hold a red ground with no
// light on it, so those take the first layers wherever textures share storage. A correct picture
// shows a blue square, a green ground and a yellow square, and no red but the strip at the top.
import { defineSketch } from '@null3d/engine';
import { createTerrain } from '@null3d/terrain';

/** Texels on each side of every texture. */
const SIZE = 16;
/** The meters that the ground takes. */
const GROUND = 10;

const picked = /* wgsl */ `
var layers: texture_2d_array<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.0);
    s.emissive = textureSampleLevel(layers, layersSampler, input.uv, 0, 0.0).rgb;
    return s;
}
`;

export default defineSketch(async (ctx) => {
	const { scene, geometry, materials, textures } = ctx;
	const eye: [number, number, number] = [0, 22, 0.01];
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.1,
		far: 60,
		position: eye,
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	scene.setBackground('#000000');
	scene.createDirectionalLight({ direction: [0, -1, -0.2], color: '#ffffff', intensity: 3 });
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.5 });

	const plain = (texel: readonly number[], colorSpace: 'srgb' | 'linear') =>
		textures.fromData({
			width: SIZE,
			height: SIZE,
			data: Uint8Array.from({ length: SIZE * SIZE * 4 }, (_, k) => texel[k % 4] as number),
			colorSpace,
			wrap: 'repeat',
			mipmaps: true,
		});
	const square = geometry.plane({ width: 5, height: 5 });
	const strip = geometry.plane({ width: 20, height: 1 });
	/** A quarter turn that lays a square on the ground, as a quaternion. */
	const flat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] as const;

	const red = plain([220, 20, 20, 128], 'srgb');
	const unlit = plain([255, 128, 255, 0], 'linear');
	const drawn = plain([220, 200, 20, 255], 'srgb');
	// Every texture here draws as a plain map in the strip, so each one is on the GPU.
	[red, unlit, drawn].forEach((map, k) => {
		scene.createMesh({
			mesh: strip,
			material: materials.unlit({ map }),
			position: [0, k * 0.01, -7],
			rotation: flat,
		});
	});

	const terrain = createTerrain(ctx, {
		size: GROUND,
		height: () => 0,
		resolution: 33,
		splat: (_x, _z, out) => {
			out[0] = 1;
		},
		maps: {
			color: plain([20, 180, 40, 128], 'srgb'),
			surface: plain([128, 128, 255, 255], 'linear'),
		},
		layers: [{ tile: 2 }],
		camera,
	});
	terrain.update(eye);
	await terrain.ready;

	const lay = (layers: typeof red, x: number) =>
		scene.createMesh({
			mesh: square,
			material: materials.shader({ wgsl: picked, textures: { layers } }),
			position: [x, 0, 0],
			rotation: flat,
		});
	lay(plain([20, 60, 220, 255], 'srgb'), -9);
	let waits = true;
	return {
		onUpdate() {
			if (!waits || !drawn.uploaded) return;
			waits = false;
			lay(drawn, 9);
		},
	};
});
