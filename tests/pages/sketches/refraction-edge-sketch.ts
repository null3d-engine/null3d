// A bed under clear water or thick glass that bends the view past the edge of the screen. The bed's
// color says where each of its points lies: over blue, red grows with x and green with z. So every
// pixel of the picture names the part of the bed that it shows.
//
// By default the camera stands low over the water and looks ahead, so the bend passes the screen's
// foot. ?view=down looks straight down on water that leans, and ?view=glass on a leaning block of
// thick glass, so the bend passes a side and the foot or the head. ?flip leans both the other way, so
// the bend passes the two other edges. ?turn=<degrees> turns the camera
// farther down, and ?move=<meters> takes it back. ?split draws the scene again in the right half,
// and ?small draws at a part of the canvas's size.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const number = (name: string) => Number(params.get(name) ?? 0);

/** The depth of the water over the bed, in meters. */
const DEPTH = 0.6;

const bedWgsl = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.0);
    let place = saturate(input.worldPosition.xz / 4.0 + 0.5);
    s.emissive = vec3f(place, 1.0) * 0.8;
    return s;
}
`;

const waterWgsl = /* wgsl */ `
struct Uniforms { leanX: f32, leanZ: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.normal = normalize(vec3f(material.leanX, 1.0, material.leanZ));
    s.transmission = 1.0;
    return s;
}
`;

export default defineSketch(({ scene, materials, geometry, post, quality }) => {
	scene.setBackground('#000000');
	post.set({ toneMapping: 'none' });
	if (params.has('small')) quality.set({ minRenderScale: 0.6, maxRenderScale: 0.6 });
	const view = params.get('view') ?? 'low';
	const side = params.has('flip') ? -1 : 1;
	const pitch = ((view === 'low' ? 30 : 89.9) + number('turn')) * (Math.PI / 180);
	const eye = [0, view === 'low' ? 0.8 : 3.4, number('move') + (view === 'low' ? 0.8 : 0)] as const;
	const camera = scene.createPerspectiveCamera({
		// From above, a narrow view keeps every ray steeper than the surface leans.
		fov: view === 'low' ? 50 : 25,
		position: [...eye],
		target: [0, eye[1] - Math.sin(pitch), eye[2] - Math.cos(pitch)],
	});
	scene.setActiveCamera(camera);
	if (params.has('split')) scene.createView({ camera, rect: [0.5, 0, 0.5, 1] });

	const flat = geometry.plane({ width: 30, height: 30 });
	const bed = scene.createMesh({
		mesh: flat,
		material: materials.shader({ wgsl: bedWgsl, specularIntensity: 0, roughness: 1 }),
		position: [0, -DEPTH, 0],
	});
	bed.setRotationEuler(-Math.PI / 2, 0, 0);
	const clear = {
		color: '#ffffff',
		roughness: 0,
		metalness: 0,
		transmission: 1,
		thickness: view === 'low' ? DEPTH : 2 * DEPTH,
	} as const;
	if (view === 'glass') {
		// The block's scale makes its volume thicker than the material says.
		const block = scene.createMesh({
			mesh: geometry.box({ width: 12, height: 0.1, depth: 12 }),
			material: materials.standard({ ...clear, ior: 1.5 }),
			position: [0, 1, 0],
			scale: [1.5, 1.5, 1.5],
		});
		block.setRotationEuler(0.5 * side, 0, 0.5 * side);
		return {};
	}
	const lean = view === 'down' ? 0.8 * side : 0;
	const water = scene.createMesh({
		mesh: flat,
		material: materials.shader({
			wgsl: waterWgsl,
			...clear,
			ior: 1.33,
			uniforms: { leanX: lean, leanZ: -lean },
		}),
	});
	water.setRotationEuler(-Math.PI / 2, 0, 0);
	return {};
});
