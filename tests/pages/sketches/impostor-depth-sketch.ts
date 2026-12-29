// Two round crowns that grow into each other, as meshes with `?as=mesh` or as cards, from a camera
// `?el=` degrees above the level, `?az=` degrees around and `?far=` meters away. The near crown is
// red and the far one green. `?block=` stands a small blue block that many meters from the near
// crown's middle toward the camera. `?pan=` turns the camera until the crowns stand that share of
// the half picture off its middle. `?ao=on` draws ambient occlusion, which needs the depth pass.
// `?lamp=spot` and `?lamp=point` light the crowns by a lamp that casts shadows on them and on a
// floor, and `?cast=off` leaves the crowns' casts out. `?alone=on` stands the near crown alone.
// `?mirror=on` lays a mirror under the crowns and looks at it, so the lower half of the picture shows
// them in the mirror alone. `?flat=on` asserts that `?vertex-textures=off` made the engine report no
// vertex texture reads, for the test that draws the flat card path.
import { defineSketch } from '@null3d/engine';
import { bakeImpostorAtlas, createImpostors, octahedralAtlas } from '@null3d/impostors';

/** The height of a crown's middle and its radius, in meters. */
const MIDDLE = 6;
const RADIUS = 3;
/** The height of the mirror, and how far the view with a mirror reaches from its middle. */
const MIRROR = 2;
const MIRROR_REACH = 9;
/** The rings and the sides of a crown's mesh. */
const RINGS = 24;
const SIDES = 48;

const mirrorWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn unlit(input: SurfaceInput) -> vec4f {
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    return vec4f(textureSampleLevel(mirror, mirrorSampler, reflection_uv(clip, vec2f(0.0)), 0.0).rgb, 1.0);
}
`;

/** A round crown whose foot stands `MIDDLE - RADIUS` meters over its origin. */
function crown() {
	const positions: number[] = [];
	const indices: number[] = [];
	for (let ring = 0; ring <= RINGS; ring++)
		for (let side = 0; side <= SIDES; side++) {
			const rise = (ring / RINGS - 0.5) * Math.PI;
			const angle = (side / SIDES) * 2 * Math.PI;
			positions.push(
				Math.sin(angle) * Math.cos(rise) * RADIUS,
				MIDDLE + Math.sin(rise) * RADIUS,
				Math.cos(angle) * Math.cos(rise) * RADIUS,
			);
			if (ring === RINGS || side === SIDES) continue;
			const at = ring * (SIDES + 1) + side;
			indices.push(at, at + 1, at + SIDES + 2, at, at + SIDES + 2, at + SIDES + 1);
		}
	return { positions, indices };
}

export default defineSketch((ctx) => {
	const { scene, materials, geometry, textures, post, render, engine } = ctx;
	const params = new URL(import.meta.url).searchParams;
	// ?flat=on asserts that the engine reports no vertex texture reads, as ?vertex-textures=off asks.
	if (params.get('flat') === 'on' && engine.capabilities.vertexTextures !== false)
		throw new Error(
			'?flat=on needs ?vertex-textures=off, and the engine still reports vertex textures.',
		);
	const number = (name: string, or: number) => Number(params.get(name) ?? or);
	const lamp = params.get('lamp');
	const mirrored = params.get('mirror') === 'on';
	const middle = mirrored ? MIRROR : MIDDLE;
	const casts = lamp !== null && params.get('cast') !== 'off';
	const up = (number('el', 10) * Math.PI) / 180;
	const around = (number('az', 20) * Math.PI) / 180;
	const far = number('far', 60);
	const toward = [
		Math.sin(around) * Math.cos(up),
		Math.sin(up),
		Math.cos(around) * Math.cos(up),
	] as const;
	const right = [Math.cos(around), 0, -Math.sin(around)] as const;
	scene.setBackground('#000000');
	post.set({ toneMapping: 'none', ao: params.get('ao') === 'on' ? { radius: 0.5 } : false });
	const half = Math.atan((mirrored ? MIRROR_REACH : 7) / far);
	const fov = (half * 360) / Math.PI;
	// The camera turns about the world's up, away from the crowns.
	const turn = Math.atan(number('pan', 0) * Math.tan(half));
	const eye = [toward[0] * far, middle + toward[1] * far, toward[2] * far] as const;
	const aim = [-toward[0] * far, -toward[2] * far] as const;
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov,
			near: 0.5,
			far: far * 3,
			position: [eye[0], eye[1], eye[2]],
			target: [
				eye[0] + aim[0] * Math.cos(turn) - aim[1] * Math.sin(turn),
				middle,
				eye[2] + aim[0] * Math.sin(turn) + aim[1] * Math.cos(turn) + 1e-3,
			],
		}),
	);
	if (lamp === null) scene.createAmbientLight({ color: '#ffffff', intensity: 3 });
	else {
		const place = {
			position: [6, 14, 5] as [number, number, number],
			range: 60,
			intensity: 3000,
			castShadows: true,
		};
		if (lamp === 'spot') scene.createSpotLight({ ...place, target: [0, MIDDLE, 0], angle: 0.9 });
		else scene.createPointLight(place);
		scene.createMesh({
			mesh: geometry.box({ width: 40, height: 0.2, depth: 40 }),
			material: materials.standard({ color: '#ffffff', roughness: 1 }),
			position: [0, 0, 0],
			receiveShadows: true,
		});
	}
	if (mirrored) {
		const pass = render.addPass({
			kind: 'reflection',
			writes: 'mirror',
			scale: 1,
			plane: { point: [0, MIRROR, 0] },
		});
		const floor = scene.createMesh({
			mesh: geometry.plane({ width: 200, height: 200 }),
			material: materials.shader({
				wgsl: mirrorWgsl,
				textures: { mirror: textures.fromPass(pass) },
			}),
			position: [0, MIRROR, 0],
		});
		floor.setRotationEuler(-Math.PI / 2, 0, 0);
	}
	const shape = crown();
	// The near crown stands to the right of the far one and toward the camera on the level.
	const stands: [[number, number, number], string][] = [
		[[right[0] * 1.5 + Math.sin(around), 0, right[2] * 1.5 + Math.cos(around)], '#ff0000'],
	];
	if (params.get('alone') !== 'on')
		stands.push([
			[-right[0] * 1.5 - Math.sin(around), 0, -right[2] * 1.5 - Math.cos(around)],
			'#00ff00',
		]);
	const block = number('block', 0);
	if (block > 0) {
		const at = (stands[0] as (typeof stands)[number])[0];
		scene.createMesh({
			mesh: geometry.box({ width: 0.8, height: 0.8, depth: 0.8 }),
			material: materials.unlit({ color: '#0000ff' }),
			position: [at[0] + toward[0] * block, MIDDLE + toward[1] * block, at[2] + toward[2] * block],
		});
	}
	if (params.get('as') === 'mesh') {
		const mesh = geometry.fromArrays({ ...shape, computeNormals: true });
		for (const [position, color] of stands)
			scene.createMesh({
				mesh,
				material: materials.standard({ color, roughness: 1 }),
				position,
				castShadows: casts,
				receiveShadows: lamp !== null,
			});
		return {};
	}
	const bake = bakeImpostorAtlas({
		atlas: octahedralAtlas(25),
		texels: 128,
		parts: [{ ...shape, colors: shape.positions.map(() => 1) }],
		min: [-RADIUS, MIDDLE - RADIUS, -RADIUS],
		max: [RADIUS, MIDDLE + RADIUS, RADIUS],
	});
	const texture = (from: typeof bake.color, colorSpace: 'srgb' | 'linear') =>
		textures.fromData({ ...from, colorSpace, wrap: 'clamp', mipmaps: true });
	const color = texture(bake.color, 'srgb');
	const surface = texture(bake.surface, 'linear');
	for (const [positions, tint] of stands)
		createImpostors(
			{ scene, materials, geometry, engine },
			{
				color,
				surface,
				atlas: bake.atlas,
				size: bake.size,
				offset: bake.offset,
				room: bake.room,
				depth: bake.depth,
				positions,
				tint,
				roughness: 1,
				castShadows: casts,
				receiveShadows: lamp !== null,
			},
		);
	return {};
});
