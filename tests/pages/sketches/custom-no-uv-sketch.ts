// A custom material whose WGSL never names the mesh's texture coordinates, drawn on a mesh that
// has none. The material takes the standard template, which once asked every model for the first
// texture coordinates whether or not the shader read them, so the renderer dropped the draw and the
// page stayed black. ?uvs=1 gives the mesh both the coordinates and a shader that reads them, as a
// control that the same quad draws when it has what the shader asks for.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const UVS = params.get('uvs') === '1';

const PLAIN = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.2, 0.8, 0.3);
    return s;
}
`;

const WITH_UVS = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.2, 0.8, 0.3) * (0.5 + 0.5 * input.uv.x);
    return s;
}
`;

export default defineSketch(({ scene, materials, geometry }) => {
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: 2.5 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 45,
			near: 0.1,
			far: 20,
			position: [0, 0, 4],
			target: [0, 0, 0],
		}),
	);
	scene.createMesh({
		mesh: geometry.fromArrays({
			positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
			normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
			...(UVS && { uvs: [0, 0, 1, 0, 1, 1, 0, 1] }),
			indices: [0, 1, 2, 0, 2, 3],
		}),
		material: materials.shader({ wgsl: UVS ? WITH_UVS : PLAIN }),
	});
});
