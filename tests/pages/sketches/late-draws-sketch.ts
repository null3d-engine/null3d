// Plants, cards and particles that arrive after the first frame, as a page's later loads bring
// them: grass whose compute pass writes its instance count, a row of impostor cards and a fountain
// of particles. The sun casts in two cascades, and a still pond mirrors them all. The page test
// draws it on the direct draw path and on the path that culls on the GPU, and compares the two
// frames. `?bare=1` in the sketch's address leaves the late draws out. `?kept=1` keeps the maps of
// still casters, which the late ones must then join.
import { defineSketch } from '@null3d/engine';
import { createGrass } from '@null3d/grass';
import { bakeImpostorAtlas, createImpostors, octahedralAtlas } from '@null3d/impostors';
import { createParticles } from '@null3d/particles';
import { pineArrays } from '../lib/pines';

/** True when the page shows only the scene that stands before the late draws. */
const BARE = new URL(import.meta.url).searchParams.has('bare');
/** True when the lights keep the maps of still casters, as High does. */
const KEPT = new URL(import.meta.url).searchParams.has('kept');
/** The height of a baked tree in meters, and how many cards stand in the row. */
const TREE = 5;
const CARDS = 7;
/** The box of the tree model, which stands 1 high, in its own units. */
const LOW = [-0.4, 0, -0.4] as const;
const HIGH = [0.4, 1, 0.4] as const;

const pondWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    let uv = reflection_uv(clip, vec2f(0.0));
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, uv, 0.0).rgb, 1.0);
    return s;
}
`;

export default defineSketch((ctx) => {
	const { scene, geometry, materials, textures, render, engine, quality } = ctx;
	// Only the path that culls on the GPU keeps maps of still casters, and those make a cascade's
	// texels a thirty-second part larger (D-282). Without them both paths draw the same shadows, so
	// any other difference is a fault.
	quality.set({ keepStillShadows: KEPT });
	scene.setBackground('#a9c7e6');
	scene.createAmbientLight({ intensity: 0.55, color: '#cfe0ff' });
	scene.createDirectionalLight({
		direction: [-0.5, -1, 0.35],
		intensity: 2.6,
		castShadows: true,
		shadow: { cascades: 2, mapSize: 1024, distance: 45 },
	});
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.1,
		far: 200,
		position: [0, 5, 17],
		target: [0, 1, 0],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.box({ width: 60, height: 0.2, depth: 60 }),
		material: materials.standard({ color: '#6f7f45', roughness: 0.95 }),
		position: [0, -0.1, 0],
		receiveShadows: true,
	});
	const mirror = textures.fromPass(
		render.addPass({ kind: 'reflection', writes: 'pond', plane: { point: [0, 0.05, 0] } }),
	);
	scene.createMesh({
		mesh: geometry.box({ width: 16, height: 0.04, depth: 6 }),
		material: materials.shader({
			wgsl: pondWgsl,
			textures: { mirror },
			metalness: 1,
			roughness: 0,
			sceneInputs: [],
		}),
		position: [0, 0.03, 7],
	});

	const add = async (): Promise<void> => {
		await createGrass(ctx, {
			height: () => 0,
			area: { x: 0, z: -4, size: 14 },
			count: 3000,
			seed: 7,
			camera,
		});
		const { positions, colors, indices } = pineArrays(2);
		const bake = bakeImpostorAtlas({
			atlas: octahedralAtlas(9),
			texels: 64,
			parts: [
				{
					positions: positions.map((value) => value * TREE),
					indices,
					colors,
				},
			],
			min: [LOW[0] * TREE, LOW[1] * TREE, LOW[2] * TREE],
			max: [HIGH[0] * TREE, HIGH[1] * TREE, HIGH[2] * TREE],
		});
		const texture = (from: typeof bake.color, colorSpace: 'srgb' | 'linear') =>
			textures.fromData({ ...from, colorSpace, wrap: 'clamp', mipmaps: true });
		createImpostors(
			{ scene, materials, geometry, engine },
			{
				color: texture(bake.color, 'srgb'),
				surface: texture(bake.surface, 'linear'),
				atlas: bake.atlas,
				size: bake.size,
				offset: bake.offset,
				room: bake.room,
				depth: bake.depth,
				positions: Array.from({ length: CARDS }, (_, k) => [(k - 3) * 3.4, 0, -12]).flat(),
				roughness: 1,
				castShadows: true,
				receiveShadows: true,
			},
		);
		await createParticles(ctx, {
			position: [6.5, 0.1, 1],
			rate: 200,
			lifetime: [1.4, 2],
			shape: { type: 'cone', radius: 0.05, angle: 0.25 },
			speed: [5, 7],
			gravity: [0, -9.8, 0],
			size: [0.12, 0.2],
			colors: ['#ff7a30', '#ffd070'],
			intensity: 2,
			seed: 1,
		});
	};
	if (BARE) return;
	engine.settleAfter(engine.firstFrame.then(add));
});
