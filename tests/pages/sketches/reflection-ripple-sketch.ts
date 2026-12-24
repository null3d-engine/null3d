// A red ball over a mirror floor, for the ripples' direction. ?camera=back looks along -z, ?camera=side
// along +x, and ?camera=slant down at 45 degrees across both. ?tilt=x,z tilts the floor's normal
// that far, and the floor finds its reflection as a rippled surface does. ?lean=x,z leans the mirror
// itself that far, about the place where the ball's reflection shows, and the floor reads it flat:
// the picture of a surface that truly stands so. Both must move the ball's reflection alike.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
/** A pair of numbers from the sketch's query, along x and z, or zeros. */
const pair = (name: string): [number, number] => {
	const [x = 0, z = 0] = (params.get(name) ?? '').split(',').map(Number);
	return [x, z];
};

/** The ball's height over the floor, in meters. */
const HEIGHT = 1.2;
const CAMERAS: Record<string, [number, number, number]> = {
	back: [0, 3, 9],
	side: [-9, 3, 0],
	slant: [6, 8.5, 6],
};

const mirrorWgsl = /* wgsl */ `
#import null3d::reflection::{rippled_reflection}

var mirror: texture_2d<f32>;

struct Uniforms { tilt: vec2f, reach: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let place = rippled_reflection(
        camera.viewProjection,
        input.relativePosition,
        normalize(vec3f(material.tilt.x, 1.0, material.tilt.y)),
        vec3f(0.0, 1.0, 0.0),
        material.reach,
    );
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, place.xy, 0.0).rgb, place.z);
    return s;
}
`;

export default defineSketch(({ scene, materials, geometry, textures, render }) => {
	const eye = CAMERAS[params.get('camera') ?? 'back'] ?? [0, 3, 9];
	scene.setBackground('#101418');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 50, position: eye, target: [0, 0, 0] }),
	);
	scene.createMesh({
		mesh: geometry.sphere({ radius: 0.4 }),
		material: materials.unlit({ color: '#ff1010' }),
		position: [0, HEIGHT, 0],
	});

	// The ball's mirror image lies as far under the floor, so the line to it meets the floor here.
	const share = eye[1] / (eye[1] + HEIGHT);
	const place: [number, number, number] = [eye[0] * (1 - share), 0, eye[2] * (1 - share)];
	const [leanX, leanZ] = pair('lean');
	const pass = render.addPass({
		kind: 'reflection',
		writes: 'mirror',
		scale: 1,
		plane: { point: place, normal: [leanX, 1, leanZ] },
	});
	const floor = scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 30 }),
		material: materials.shader({
			wgsl: mirrorWgsl,
			color: '#ffffff',
			roughness: 0,
			metalness: 1,
			uniforms: { tilt: pair('tilt'), reach: Math.hypot(place[0], HEIGHT, place[2]) },
			textures: { mirror: textures.fromPass(pass) },
		}),
	});
	floor.setRotationEuler(-Math.PI / 2, 0, 0);
	return {};
});
