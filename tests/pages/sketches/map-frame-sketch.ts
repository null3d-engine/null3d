// Domes that a normal map draws on flat squares, with no tangents on the mesh, lit from the upper
// left. A dome is the same dome when its picture lies mirrored, so each one must be bright on its
// upper left side however the texture coordinates run. From left to right they run as an image does,
// mirrored sideways, mirrored up and down, and turned by a quarter.
//   ?material=sway draws them with the examples' wind material, which every plant wears.
//   ?material=frame draws them with a shader that takes only the shared directions.
//   ?side=back turns every square round, so the camera sees its back, where a dome is a hollow.
import { defineSketch } from '@null3d/engine';
import { createWind } from '@null3d/wind';
import { createSway } from '../../../examples/lib/sway';

const params = new URL(import.meta.url).searchParams;
const SIZE = 64;
/** The dome's slope at its rim, which leaves its normals well over the surface. */
const STEEP = 0.7;

/** Each square's texture coordinates at its lower left, lower right, upper right and upper left corner. */
const LAYOUTS = [
	[0, 1, 1, 1, 1, 0, 0, 0],
	[1, 1, 0, 1, 0, 0, 1, 0],
	[0, 0, 1, 0, 1, 1, 0, 1],
	[0, 0, 0, 1, 1, 1, 1, 0],
] as const;

const FRAME_ONLY = /* wgsl */ `
#import examples::map_frame::{map_frame, map_normal}

var normalMap: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let bent = textureSample(normalMap, normalMapSampler, input.uv).xyz * 2.0 - 1.0;
    let frame = map_frame(
        s.normal, input.frontFacing, dpdx(input.relativePosition), dpdy(input.relativePosition), dpdx(input.uv), dpdy(input.uv),
    );
    s.normal = map_normal(s.normal, bent, frame);
    return s;
}
`;

/** A dome's normals as an image: red points to the image's right and green to its top. */
function dome(): Uint8Array {
	const data = new Uint8Array(SIZE * SIZE * 4);
	for (let row = 0; row < SIZE; row++)
		for (let column = 0; column < SIZE; column++) {
			const right = ((column + 0.5) / SIZE) * 2 - 1;
			const up = 1 - ((row + 0.5) / SIZE) * 2;
			const inside = Math.hypot(right, up) < 1 ? STEEP : 0;
			const normal = [right * inside, up * inside, 1];
			const length = Math.hypot(...normal);
			data.set(
				[...normal.map((part) => Math.round((part / length + 1) * 127.5)), 255],
				(row * SIZE + column) * 4,
			);
		}
	return data;
}

export default defineSketch((ctx) => {
	const { scene, materials, geometry, textures } = ctx;
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: 0.1 });
	const light = scene.createDirectionalLight({ intensity: 0.8, position: [-3, 3, 4] });
	light.lookAt(0, 0, 0);
	const camera = scene.createPerspectiveCamera({
		fov: 20,
		near: 0.1,
		far: 50,
		position: [0, 0, 12],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	const normalMap = textures.fromData({
		width: SIZE,
		height: SIZE,
		data: dome(),
		colorSpace: 'linear',
	});
	const material =
		params.get('material') === 'sway'
			? createSway(ctx, { wind: createWind(ctx, { camera, box: 16, grid: 16 }) }).material({
					normalMap,
					sway: 0,
					vertexColors: false,
					roughness: 1,
				})
			: materials.shader({
					wgsl: FRAME_ONLY,
					roughness: 1,
					doubleSided: true,
					textures: { normalMap },
				});
	LAYOUTS.forEach((uvs, column) => {
		scene.createMesh({
			mesh: geometry.fromArrays({
				positions: [-0.8, -0.8, 0, 0.8, -0.8, 0, 0.8, 0.8, 0, -0.8, 0.8, 0],
				normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
				uvs: [...uvs],
				indices: [0, 1, 2, 0, 2, 3],
			}),
			material,
			position: [(column - 1.5) * 1.75, 0, 0],
			// Half a turn about the upright axis.
			rotation: params.get('side') === 'back' ? [0, 1, 0, 0] : [0, 0, 0, 1],
		});
	});
});
