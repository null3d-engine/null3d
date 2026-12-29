// Twelve pairs that must look the same. The left of each pair draws a mesh at scale [-1, 1, 1], and
// the right draws the same mesh with its vertices mirrored and its triangles wound back, at scale 1.
// A sphere and a box are their own mirror images. The camera is orthographic and the sun is far
// away, so the two of a pair differ only in their place. A draw that loses the mirror makes the left
// one dark, shows its inside or leaves it out.
//
// Top row: a two-sided sheet, the sheet with a normal map, the sheet with a hole in its vertex
// alpha, and sheets that turn their inside to the camera, red where the custom material reads it.
// Middle row: a two-sided sphere, a one-sided one, and a batch of each with a row of each sign.
// Bottom row: a blended box, a batch of it with a row of each sign, spheres that cast shadows on the
// ground, and sheets behind a mirror.
import { defineSketch, type Material, type MeshGeometry } from '@null3d/engine';

const ROWS = [1.45, 0.3, -1] as const;
const FLOOR = -1.5;
const SIZE = 0.8;

/** A row and a pair in it, then the place of the pair's left (0) or right (1) object. */
type Spot = readonly [row: 0 | 1 | 2, pair: number];
const place = ([row, pair]: Spot, side: number): [number, number, number] => [
	pair * 2 + side - 3.5,
	ROWS[row],
	0,
];

/** Green where the engine says that the pixel shows the mesh's outside, and red elsewhere. */
const SIDES = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = select(vec3f(0.8, 0.1, 0.05), vec3f(0.05, 0.6, 0.1), input.frontFacing);
    return s;
}
`;

const POND = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let uv = reflection_uv(camera.viewProjection * vec4f(input.relativePosition, 1.0), vec2f(0.0));
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, uv, 0.0).rgb, 1.0);
    return s;
}
`;

/** A sheet of 4 x 4 quads that faces +z, or its mirror image wound back. */
function sheet(mirrored: boolean, hole = false) {
	const turn = mirrored ? -1 : 1;
	const each = (values: (column: number, row: number) => number[]) =>
		new Float32Array(Array.from({ length: 25 }, (_, k) => values(k % 5, Math.floor(k / 5))).flat());
	const quads = Array.from({ length: 16 }, (_, k) => {
		const a = k + Math.floor(k / 4);
		return mirrored ? [a, a + 6, a + 1, a, a + 5, a + 6] : [a, a + 1, a + 6, a, a + 6, a + 5];
	});
	return {
		positions: each((x, y) => [(x / 4 - 0.5) * SIZE * turn, (y / 4 - 0.5) * SIZE, 0]),
		normals: each(() => [0, 0, 1]),
		uvs: each((x, y) => [x / 4, y / 4]),
		tangents: each(() => [turn, 0, 0, turn]),
		// The hole lies in one corner, so a sheet that loses its mirror shows it on the other side.
		...(hole && { colors: each((x, y) => [1, 1, 1, x > 2 && y > 1 ? 0 : 1]) }),
		indices: new Uint16Array(quads.flat()),
	};
}

export default defineSketch(({ scene, materials, geometry, textures, render }) => {
	scene.setBackground('#101418');
	scene.createAmbientLight({ intensity: 0.25 });
	scene.createDirectionalLight({
		direction: [-0.5, -0.9, -0.8],
		intensity: 3,
		castShadows: true,
		shadow: { cascades: 1, mapSize: 1024, distance: 40 },
	});
	const lens = { height: 4.5, near: 0.5, far: 40 };
	scene.setActiveCamera(
		scene.createOrthographicCamera({ ...lens, position: [0, 4, 14], target: [0, 0, 0] }),
	);

	type Images = readonly [MeshGeometry, MeshGeometry];
	type Options = { rotation?: [number, number, number, number]; castShadows?: boolean };
	const pair = (at: Spot, [mesh, image]: Images, material: Material, options: Options = {}) => {
		const mirrored = { position: place(at, 0), scale: [-1, 1, 1] as [number, number, number] };
		scene.createMesh({ mesh, material, ...mirrored, ...options });
		scene.createMesh({ mesh: image, material, position: place(at, 1), ...options });
	};
	const batch = (at: Spot, mesh: MeshGeometry, material: Material) => {
		const rows = scene.createInstances(mesh, 2, { material });
		rows.positions.set([...place(at, 0), ...place(at, 1)]);
		rows.scales.set([-1, 1, 1, 1, 1, 1]);
		rows.markDirty();
	};

	const paint = { color: '#c9a27e', roughness: 0.7, doubleSided: true };
	const twoSided = materials.standard(paint);
	const oneSided = materials.standard({ color: '#4f9a68', roughness: 0.7 });
	const glass = materials.standard({ ...paint, alphaMode: 'blend', opacity: 0.5 });
	const images = (hole: boolean): Images => [
		geometry.fromArrays(sheet(false, hole)),
		geometry.fromArrays(sheet(true, hole)),
	];
	const sheets = images(false);
	const sphere = geometry.sphere({ radius: SIZE / 2 });
	const box = geometry.box({ width: 0.6, height: 0.6, depth: 0.6 });
	// A texel that leans the surface along its coordinates' u and v.
	const lean = new Uint8Array([205, 175, 215, 255]);
	const normalMap = textures.fromData({ width: 1, height: 1, data: lean, colorSpace: 'linear' });

	pair([0, 0], sheets, twoSided);
	pair([0, 1], sheets, materials.standard({ ...paint, normalMap }));
	const cut = { vertexColors: true, alphaMode: 'mask', alphaCutoff: 0.5 } as const;
	pair([0, 2], images(true), materials.standard({ ...paint, ...cut }));
	const sides = materials.shader({ wgsl: SIDES, doubleSided: true });
	pair([0, 3], sheets, sides, { rotation: [0, 1, 0, 0] });
	pair([1, 0], [sphere, sphere], twoSided);
	pair([1, 1], [sphere, sphere], oneSided);
	batch([1, 2], sphere, twoSided);
	batch([1, 3], sphere, oneSided);
	pair([2, 0], [box, box], glass);
	batch([2, 1], box, glass);
	pair([2, 2], [sphere, sphere], oneSided, { castShadows: true });
	pair([2, 3], sheets, twoSided);

	const ground = geometry.box({ width: 2, height: 0.02, depth: 3 });
	const stone = materials.standard({ color: '#a0a0a0', roughness: 1 });
	scene.createMesh({
		mesh: ground,
		material: stone,
		position: [1, FLOOR, 0],
		receiveShadows: true,
	});
	const mirror = textures.fromPass(
		render.addPass({ kind: 'reflection', writes: 'pond', plane: { point: [0, FLOOR, 0] } }),
	);
	const pond = materials.shader({ wgsl: POND, textures: { mirror }, metalness: 1, roughness: 0 });
	scene.createMesh({ mesh: ground, material: pond, position: [3, FLOOR, 0.5] });
});
