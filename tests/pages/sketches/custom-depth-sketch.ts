// Custom materials whose depth a pass draws before they shade, for their image test. A depth that
// lies in another place than the surface leaves holes in it. The first row keeps its vertices where
// the mesh puts them: a sphere, a sheet that shows its back face, and a sphere that morph targets
// shape. The second row moves them during play: a sphere whose vertex offset a uniform switches on,
// one that takes a material with an offset in place of one without, and one that goes back to the
// material without.
import { defineSketch } from '@null3d/engine';
import { morphMesh } from '../../../bench/scenes/morph';

/** Colors each face by the side that it shows. */
const sides = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = select(vec3f(1.0, 0.4, 0.05), s.baseColor, input.frontFacing);
    return s;
}
`;

/** Pushes the surface out in bands once its uniform is above 0. */
const bands = /* wgsl */ `
struct Uniforms { swell: f32 }

fn vertexOffset(input: VertexInput) -> vec3f {
    if material.swell <= 0.0 {
        return vec3f(0.0);
    }
    return input.normal * sin(input.position.y * 12.0) * material.swell;
}
`;

/** The time in seconds at which the second row changes. */
const CHANGE = 0.2;

export default defineSketch(({ scene, materials, geometry, time }) => {
	scene.setBackground('#20242a');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 35, near: 0.1, far: 50, position: [0, 0, 10] }),
	);
	scene.createDirectionalLight({ direction: [-0.5, -0.7, -1], intensity: 3 });
	scene.createAmbientLight({ intensity: 0.4 });
	scene.createMesh({
		mesh: geometry.box({ width: 12, height: 7, depth: 0.2 }),
		material: materials.standard({ color: '#8a8f99' }),
		position: [0, 0, -1.6],
	});

	const plain = materials.shader({ wgsl: sides, color: '#4a8cff', doubleSided: true });
	const switched = materials.shader({ wgsl: bands, color: '#e8554e', uniforms: { swell: 0 } });
	const moving = materials.shader({ wgsl: bands, color: '#3fb87f', uniforms: { swell: 0.12 } });
	const sphere = geometry.sphere({ radius: 0.9, widthSegments: 48, heightSegments: 48 });
	const place = (mesh: typeof sphere, material: typeof plain, x: number, y: number) =>
		scene.createMesh({ mesh, material, position: [x, y, 0] });

	place(sphere, plain, -2.8, 1.4);
	place(geometry.plane({ width: 1.8, height: 1.8 }), plain, 0, 1.4).setRotationEuler(0.3, 2.6, 0);
	const { positions, normals, indices, positionDeltas, normalDeltas } = morphMesh();
	const shape = geometry.fromArrays({
		positions,
		normals,
		indices,
		morphTargets: { positions: positionDeltas, normals: normalDeltas },
	});
	const morphed = place(shape, plain, 2.8, 1.4);
	[0.6, -0.5, 1].forEach((weight, k) => {
		morphed.setMorphWeight(k, weight);
	});

	place(sphere, switched, -2.8, -1.4);
	const starts = place(sphere, plain, 0, -1.4);
	const stops = place(sphere, moving, 2.8, -1.4);
	let changed = false;
	return {
		onUpdate() {
			if (changed || time.now < CHANGE) return;
			changed = true;
			switched.set({ swell: 0.12 });
			starts.setMaterial(moving);
			stops.setMaterial(plain);
		},
	};
});
