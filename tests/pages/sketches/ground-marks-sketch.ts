// The map of the ground marks add-on, seen from straight above: red shows how deep the ground lies
// and green how high a rim stands, each as a share of 5 cm. The picture's up is -z and its right is +x,
// and it covers 4 m each way. `?case=foot` presses one sole at x 1, z 0.5, `wheel` rolls a tire along x
// at z -1, `start` opens with a mark at x -1, z 1, and `heal` presses the sole and lets it heal. The
// sketch posts `pressed` once 45 frames have passed, when the pass sleeps again.
import { defineSketch } from '@null3d/engine';
import { createGroundMarks } from '../../../examples/addons/ground-marks/index';

const CASE = new URL(import.meta.url).searchParams.get('case');

const wgsl = /* wgsl */ `
struct Uniforms { square: vec4f }

var marks: texture_2d_array<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let share = (input.worldPosition.xz - material.square.xy) / material.square.z + 0.5;
    let state = textureSampleLevel(marks, marksSampler, share, i32(material.square.w + 0.5), 0.0);
    s.baseColor = vec3f(0.0);
    s.emissive = vec3f(state.rg / 0.05, 0.0);
    return s;
}
`;

export default defineSketch((ctx) => {
	const { scene, geometry, materials, post, page } = ctx;
	post.set({ toneMapping: 'none' });
	scene.setBackground('#000000');
	const marks = createGroundMarks(ctx, {
		center: [0, 0],
		size: 4,
		texels: 256,
		heal: CASE === 'heal' ? 0.04 : 0,
		...(CASE === 'start' && {
			start: (x: number, z: number) => (Math.hypot(x + 1, z - 1) < 0.2 ? 0.05 : 0),
		}),
	});
	const ground = materials.shader({
		wgsl,
		specularIntensity: 0,
		uniforms: { square: [...marks.square] },
		textures: { marks: marks.texture },
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 4, height: 4 }),
		material: ground,
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
	});
	const camera = scene.createOrthographicCamera({ height: 4, near: 0.1, far: 10 });
	camera.setPosition(0, 5, 0);
	camera.setRotationEuler(-Math.PI / 2, 0, 0);
	scene.setActiveCamera(camera);
	let frame = 0;
	return {
		onUpdate() {
			if (frame === 0 && (CASE === 'foot' || CASE === 'heal'))
				marks.foot(1, 0.5, 0, { length: 0.6, radius: 0.15, depth: 0.05 });
			// Ten steps of 15 cm, one in each frame.
			if (CASE === 'wheel' && frame <= 10)
				marks.roll(0, -0.75 + 0.15 * frame, -1, { radius: 0.15, depth: 0.05 });
			marks.update(1 / 60, ground);
			if (++frame === 45) page.post('pressed');
		},
	};
});
