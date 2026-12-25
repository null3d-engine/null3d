// Two posts of one size behind calm water that mirrors them. The green one stands still, and the red
// one reads the wind's grid for each vertex, as a plant that sways does. `?water=ocean` lays the open
// sea before them, `?water=plane` a plain mirror, and the default is a lake.
import { defineSketch } from '@null3d/engine';
import { createOcean, createWater } from '@null3d/water';
import { createWind } from '@null3d/wind';

const water = new URL(import.meta.url).searchParams.get('water') ?? 'lake';

const swayWgsl = /* wgsl */ `
var wind: texture_2d_array<f32>;

fn vertexOffset(input: VertexInput) -> vec3f {
    let air = textureLoad(wind, vec2i(0), 0, 0).xy;
    return vec3f(air.x, 0.0, air.y) * 0.001 * max(input.position.y + 1.0, 0.0);
}
`;

const mirrorWgsl = /* wgsl */ `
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
	const { scene, geometry, materials, textures, render } = ctx;
	scene.setBackground('#808890');
	scene.createHemisphereLight({ skyColor: '#ffffff', groundColor: '#c0c0c0', intensity: 3 });
	const camera = scene.createPerspectiveCamera({
		fov: 45,
		near: 0.1,
		far: 200,
		position: [0, 1.2, 8],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	const wind = createWind(ctx, { camera, box: 64, grid: 64 });
	wind.setBase(3, 0.4);
	const mesh = geometry.box({ width: 0.8, height: 2, depth: 0.3 });
	scene.createMesh({
		mesh,
		material: materials.standard({ color: '#00c000' }),
		position: [-1.5, 1, 0],
	});
	const sways = materials.shader({
		wgsl: swayWgsl,
		textures: { wind: wind.field.texture },
		color: '#c00000',
	});
	scene.createMesh({ mesh, material: sways, position: [1.5, 1, 0] });
	const steps = [() => wind.update()];
	if (water === 'plane') {
		const plane = { point: [0, 0, 0] as const };
		const mirror = textures.fromPass(
			render.addPass({ kind: 'reflection', writes: 'floor', plane }),
		);
		scene.createMesh({
			mesh: geometry.box({ width: 80, height: 0.02, depth: 80 }),
			material: materials.shader({
				wgsl: mirrorWgsl,
				textures: { mirror },
				metalness: 1,
				roughness: 0,
				sceneInputs: [],
			}),
			position: [0, -0.01, 0],
		});
	} else if (water === 'ocean') {
		const ocean = createOcean(ctx, {
			camera,
			bands: [
				{ tile: 200, height: 0.01, wind: 3, direction: 0, seed: 1 },
				{ tile: 24, height: 0.01, wind: 3, direction: 0, seed: 2 },
			],
		});
		steps.push(() => ocean.update());
	} else {
		const lake = createWater(ctx, {
			camera,
			shapes: {
				kind: 'lake',
				shore: [
					[-40, -40],
					[40, -40],
					[40, 40],
					[-40, 40],
				],
				depth: 3,
				shoreWidth: 0.5,
				bed: () => 3,
			},
			ripple: 0,
			waveAmplitude: 0,
		});
		steps.push(() => lake.update());
	}
	return {
		onUpdate() {
			for (const step of steps) step();
		},
	};
});
