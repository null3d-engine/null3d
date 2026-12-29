// Two boxes in front of a white wall, under a light that throws their shadows onto the wall beside
// them. The floor below shows the wall, the boxes and the shadows a second time, upside down.
// `floor` says how: `mirror` through a reflection pass, `water` through the pass of the water
// add-on, and `probe` through a reflection probe that captures the room. `casters` says what the
// boxes are: `seen` glows magenta, `only` casts shadows and shows nothing, and `none` leaves them
// out. `light` is the `sun`, a `point` light or a `spot` light. `kind` says how the boxes get their
// size: from their mesh (`plain`), from a morph target (`morph`) or from the vertex offset of a
// custom shader (`custom`). One box is an object, and the other is a row of a batch, but a batch
// takes no morph weights, so morphed boxes are two objects.
import { defineSketch, type SketchContext, type Vec3 } from '@null3d/engine';
import { createWater, type Water } from '@null3d/water';

const params = new URL(import.meta.url).searchParams;
const floor = params.get('floor') ?? 'mirror';
const casters = params.get('casters') ?? 'only';
const light = params.get('light') ?? 'sun';
const kind = params.get('kind') ?? 'plain';

/** The wall's place along z, and half the width of the room. */
const WALL = -6;
const HALF = 20;
const BOXES: Vec3[] = [
	[-1.5, 1.6, -3.5],
	[1.9, 1.6, -3.5],
];
/** Half the width of a box, and of the mesh that a morph target or a vertex offset grows to it. */
const BOX = 0.6;
const SEED = 0.1;

/** Grows the seed's vertices to the box's: each moves by the ratio of the two sizes, less one. */
const growWgsl = /* wgsl */ `
fn vertexOffset(input: VertexInput) -> vec3f {
    return input.position * 5.0;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.emissive = vec3f(1.0, 0.0, 1.0);
    return s;
}
`;

/** The corners of a cube, `half` of its width from its middle on each axis. */
const cube = (half: number) =>
	Float32Array.from({ length: 24 }, (_, i) => (((i / 3) >> (i % 3)) & 1 ? half : -half));
/** The cube's triangles, which face outward. */
const CUBE_SIDES = [
	0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 2, 3, 0, 3, 1, 4, 5, 7,
	4, 7, 6,
];

/** The boxes' mesh. */
function boxMesh({ geometry }: SketchContext) {
	const width = 2 * (kind === 'plain' ? BOX : SEED);
	if (kind !== 'morph') return geometry.box({ width, height: width, depth: width });
	const seed = cube(SEED);
	return geometry.fromArrays({
		positions: seed,
		normals: seed.map((v) => Math.sign(v) / Math.sqrt(3)),
		indices: CUBE_SIDES,
		morphTargets: { positions: [cube(BOX - SEED)], names: ['grow'] },
	});
}

/** The boxes' material. */
function boxMaterial({ materials }: SketchContext) {
	const hidden = casters === 'only' ? { colorWrite: false, depthWrite: false } : {};
	const shared = { ...hidden, shadowSide: 'both' } as const;
	return kind === 'custom'
		? materials.shader({ ...shared, wgsl: growWgsl, color: '#000000' })
		: materials.unlit({ ...shared, color: '#ff00ff' });
}

/** The light in front of the boxes, to their left. */
function addLight({ scene }: SketchContext): void {
	if (light === 'sun') {
		scene.createDirectionalLight({
			direction: [0.6, -0.15, -1],
			intensity: 2,
			castShadows: true,
			shadow: { distance: 40 },
		});
		return;
	}
	const lamp = { position: [-3, 2.5, 3] as Vec3, intensity: 200, range: 40, castShadows: true };
	if (light === 'point') scene.createPointLight(lamp);
	else scene.createSpotLight({ ...lamp, target: [0.5, 1.5, WALL], angle: 0.7 });
}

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

/** Lays the floor that reflects the room, and returns the water, where the floor is one. */
function layFloor(ctx: SketchContext): Water | undefined {
	const { scene, geometry, materials, render, textures } = ctx;
	const smooth = { color: '#ffffff', metalness: 1, roughness: 0 } as const;
	if (floor === 'water') {
		const shore: [number, number][] = [
			[-HALF, WALL - 1],
			[HALF, WALL - 1],
			[HALF, HALF],
			[-HALF, HALF],
		];
		const water = createWater(ctx, {
			shapes: { kind: 'lake', shore, depth: 1.5, shoreWidth: 0.1 },
			ripple: 0,
			waveAmplitude: 0,
			reflectionEvery: { low: 1, medium: 1, high: 1, ultra: 1 },
		});
		scene.createMesh({
			mesh: geometry.box({ width: 2 * HALF, height: 0.2, depth: 2 * HALF }),
			material: materials.unlit({ color: '#000000' }),
			position: [0, -2, 0],
		});
		return water;
	}
	if (floor === 'probe')
		scene.createReflectionProbe({
			box: { min: [-HALF, 0, WALL], max: [HALF, HALF, HALF] },
			position: [0, 2, 3],
			blend: 0,
		});
	const material =
		floor === 'probe'
			? materials.standard(smooth)
			: materials.shader({
					...smooth,
					wgsl: mirrorWgsl,
					textures: {
						mirror: textures.fromPass(
							render.addPass({ kind: 'reflection', writes: 'mirror', plane: { point: [0, 0, 0] } }),
						),
					},
				});
	scene.createMesh({
		mesh: geometry.plane({ width: 2 * HALF, height: 2 * HALF }),
		material,
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
	});
	return undefined;
}

export default defineSketch((ctx) => {
	const { scene, geometry, materials, post } = ctx;
	post.set({ toneMapping: 'none' });
	scene.setBackground('#404040');
	// The foot of the wall is the middle line of the picture, between the room and its reflection.
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 50, position: [0, 2, 8], target: [0, 0, WALL] }),
	);
	addLight(ctx);
	scene.createMesh({
		mesh: geometry.box({ width: 2 * HALF, height: 12, depth: 0.2 }),
		material: materials.standard({ color: '#ffffff', roughness: 1 }),
		position: [0, 6, WALL - 0.1],
		receiveShadows: true,
	});
	const water = layFloor(ctx);
	const onUpdate = () => water?.update();
	if (casters === 'none') return { onUpdate };
	const material = boxMaterial(ctx);
	const mesh = boxMesh(ctx);
	const addObject = (position: Vec3) =>
		scene.createMesh({ mesh, material, position, castShadows: true });
	if (kind === 'morph') {
		for (const position of BOXES) addObject(position).setMorphWeight('grow', 1);
		return { onUpdate };
	}
	const [object, row] = BOXES as [Vec3, Vec3];
	addObject(object);
	const batch = scene.createInstances(mesh, 1, { material, castShadows: true });
	batch.positions.set(row);
	batch.markDirty();
	return { onUpdate };
});
