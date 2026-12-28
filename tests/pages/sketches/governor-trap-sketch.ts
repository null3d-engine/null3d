// The trap sketch: a light scene whose frames are cheap for each pixel at the whole render scale.
// Below it, the two-step pass's upscale costs a software renderer about what the smaller scene
// saves, and the backdrop's color takes more work, so the step always makes the frames slower, as
// it did when the upscale alone cost more (D-237). It starts
// with the governor off and one step of render scale allowed. On 'governor' it turns the governor
// on or off. It posts each change of the render scale with its own frame count, so the page can
// tell how many frames came between the step down and its return.
import { defineSketch } from '@null3d/engine';
import { TRAP } from '../lib/governor-trap';

/** The turns of the backdrop's loop at each pixel below the whole scale. */
const SLOW_TURNS = 1500;

/** A backdrop whose color takes `turns` turns of a loop. */
const BACKDROP = /* wgsl */ `
struct Uniforms { turns: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    var value = u32(input.uv.x * 65536.0);
    for (var k = 0u; k < u32(material.turns); k++) {
        value = (value ^ (value >> 15u)) * 1664525u + k;
    }
    s.baseColor *= 0.98 + 0.02 * f32(value >> 16u) / 65535.0;
    return s;
}
`;

export default defineSketch(({ scene, materials, geometry, quality, page }) => {
	quality.set({ minRenderScale: TRAP.minScale, maxRenderScale: 1, governor: false });
	scene.setBackground('#a8c0d8');
	scene.createAmbientLight({ intensity: 0.6 });
	const box = geometry.box({ width: 1, height: 1, depth: 1 });
	const looks = ['#d04030', '#30a050', '#3050d0', '#e0b020'].map((color) =>
		materials.unlit({ color }),
	);
	// A few boxes that cover part of the view: the scene draws, and its per-pixel work stays small.
	for (let k = 0; k < 4; k++)
		scene.createMesh({
			mesh: box,
			material: looks[k] as (typeof looks)[number],
			position: [k * 1.2 - 1.8, 0, -3],
		});
	const backdrop = materials.shader({
		wgsl: BACKDROP,
		color: '#a8c0d8',
		uniforms: { turns: 0 },
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 40, height: 40 }),
		material: backdrop,
		position: [0, 0, -10],
	});
	const slow = (on: boolean) => backdrop.setUniform('turns', on ? SLOW_TURNS : 0);
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 50,
			position: [0, 0.5, 0],
			target: [0, 0, -3],
			near: 0.1,
			far: 50,
		}),
	);

	let frame = 0;
	const post = () => page.post('governor-scale', { renderScale: quality.renderScale, frame });
	let scale = quality.renderScale;
	quality.onChange(() => {
		if (quality.renderScale === scale) return;
		scale = quality.renderScale;
		slow(scale < 1);
		post();
	});
	page.onMessage((name, data) => {
		if (name === 'governor') quality.set({ governor: data as boolean });
	});
	return {
		onUpdate() {
			frame++;
			if (quality.renderScale !== scale) {
				scale = quality.renderScale;
				slow(scale < 1);
				post();
			}
		},
	};
});
