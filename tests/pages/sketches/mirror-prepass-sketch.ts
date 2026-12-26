// A mirror floor under one of each thing that a mirror draws: solid boxes that hide each other, two
// boxes in one place, whose faces tie at every depth, masked leaves before and behind a box, a custom
// shader with holes, see-through panes, sprites, a sky and fog. The floor is a clear mirror, so a difference in the mirror's
// picture shows in the frame.
import { defineSketch } from '@null3d/engine';

const mirrorWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    let uv = reflection_uv(clip, vec2f(0.0));
    s.metalness = 1.0;
    s.roughness = 0.1;
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, uv, 0.0).rgb, 1.0);
    return s;
}
`;

const holedWgsl = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    let cell = fract(input.uv * 4.0) - 0.5;
    if dot(cell, cell) < 0.09 {
        discard;
    }
    return defaultSurface(input);
}
`;

export default defineSketch(async ({ scene, geometry, materials, textures, render }) => {
	scene.setBackground({ sky: { sunPosition: [0.4, 0.35, -0.85], cloudCoverage: 0 } });
	scene.setFog({ color: '#b8c4d0', density: 0.03 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 50, position: [0, 2.2, 9], target: [0, 0.4, 0] }),
	);
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.5], intensity: 2.5 });
	scene.createAmbientLight({ intensity: 0.5 });

	const box = geometry.box({ width: 1.2, height: 1.6, depth: 1.2 });
	const solid = (color: string) => materials.standard({ color, roughness: 0.6 });
	for (const [k, color] of ['#e03030', '#30c040', '#3050e0', '#e0c020'].entries()) {
		scene.createMesh({ mesh: box, material: solid(color), position: [-3, 0.9, 1.5 - 2 * k] });
		scene.createMesh({ mesh: box, material: solid(color), position: [3, 0.9, -4.5 + 2 * k] });
	}
	// These two stand in one place, so the depth rule alone picks the color that shows.
	for (const color of ['#c06020', '#20a0c0'])
		scene.createMesh({ mesh: box, material: solid(color), position: [0, 1.1, -1] });

	const size = 32;
	const data = new Uint8Array(size * size * 4).fill(255);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++)
			data[4 * (y * size + x) + 3] = ((x >> 2) + (y >> 2)) % 2 ? 255 : 0;
	const leaf = materials.standard({
		map: textures.fromData({ width: size, height: size, data, colorSpace: 'srgb' }),
		color: '#6f9a3a',
		alphaMode: 'mask',
		alphaCutoff: 0.5,
		doubleSided: true,
	});
	const card = geometry.plane({ width: 1.6, height: 1.6 });
	// One card stands before a box, one behind it, and one in the plane of its front face.
	for (const [x, z] of [
		[-3, 2.4],
		[3, -6],
		[3, 2.1],
	] as const)
		scene.createMesh({ mesh: card, material: leaf, position: [x, 1.1, z] });

	const holed = materials.shader({ wgsl: holedWgsl, color: '#b060d0' });
	scene.createMesh({ mesh: card, material: holed, position: [0, 1.1, 1] });

	const pane = materials.standard({ color: '#80c0ff', alphaMode: 'blend', opacity: 0.45 });
	for (const [x, z] of [
		[-1.6, 1.2],
		[-1.2, 0.4],
	] as const)
		scene.createMesh({ mesh: card, material: pane, position: [x, 1, z] });

	const sprites = await scene.createSprites({ count: 6, alphaMode: 'opaque', color: '#ffd0f0' });
	for (let row = 0; row < 6; row++) {
		sprites.positions.set([1.2 + 0.25 * row, 0.5 + 0.2 * row, 1.6 - 0.5 * row], row * 3);
		sprites.sizes.set([0.4, 0.4], row * 2);
	}
	sprites.markDirty();

	const reflection = render.addPass({
		kind: 'reflection',
		writes: 'floor',
		plane: { point: [0, 0, 0] },
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 60, height: 60 }),
		material: materials.shader({
			wgsl: mirrorWgsl,
			textures: { mirror: textures.fromPass(reflection) },
		}),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
	});
	return {};
});
