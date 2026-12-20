// Colors that are light, past 1, for tests/image/bright-colors.spec.ts. The scene has no lights, so
// each pixel shows the fog, the background, or a surface whose color is light: an unlit panel, with
// and without a map, sprites, a line, an emissive box, a custom material whose uniform gives off
// light, and a screen with the texture of a scene pass that only clears. ?dim draws every color at
// half its value with the exposure at 1, and without it the colors go past 1 with the exposure at
// one half, so the two draw the same light. ?limit draws the brightest background that the call
// takes, at an exposure that takes it past the largest 16-bit float.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const DIM = params.has('dim');
const LIMIT = params.has('limit');
/** The largest linear component of a color that is light. */
const BRIGHTEST = 65504;

/** A color of light, at half its value in the dim scene. */
const light = (r: number, g: number, b: number): [number, number, number] =>
	DIM ? [r / 2, g / 2, b / 2] : [r, g, b];

const glow = /* wgsl */ `
struct Uniforms {
    glow: vec3f,
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.emissive = material.glow;
    return s;
}
`;

export default defineSketch(async ({ scene, materials, geometry, textures, render, post }) => {
	post.set({ exposure: LIMIT ? 4 : DIM ? 1 : 0.5 });
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.1,
		far: 100,
		position: [0, 0, 8],
	});
	scene.setActiveCamera(camera);
	if (LIMIT) {
		scene.setBackground([BRIGHTEST, BRIGHTEST, BRIGHTEST]);
		return {};
	}
	scene.setBackground(light(1.2, 0.9, 0.3));
	scene.setFog({ curve: 'linear', color: light(0.5, 1, 1.6), near: 4, far: 14 });

	const panel = geometry.plane({ width: 1.4, height: 1.4 });
	const grey = textures.fromData({
		width: 1,
		height: 1,
		data: new Uint8Array([188, 188, 188, 255]),
		colorSpace: 'srgb',
	});
	const empty = scene.createPerspectiveCamera({ fov: 40, near: 0.1, far: 1, position: [0, 50, 0] });
	const cleared = render.addPass({
		kind: 'scene',
		camera: empty,
		writes: 'cleared',
		size: [16, 16],
		clearColor: light(0.2, 1.4, 0.6),
	});
	const panels = [
		materials.unlit({ color: light(1.8, 0.4, 0.2) }),
		materials.unlit({ color: light(1.8, 1.8, 0.4), map: grey }),
		materials.standard({ color: '#000000', emissive: light(0.2, 1.6, 0.4) }),
		materials.shader({
			wgsl: glow,
			color: '#000000',
			uniforms: { glow: light(1.5, 0.3, 1.2) },
		}),
		// The pass's texture holds the light after the exposure, as the camera's own image does, and
		// the panel that shows it takes the exposure a second time. Its color rises as the exposure
		// falls, so the panel shows the texture as it is in both scenes.
		materials.unlit({ map: textures.fromPass(cleared), color: light(2, 2, 2) }),
	];
	panels.forEach((material, k) => {
		scene.createMesh({ mesh: panel, material, position: [-3.4 + k * 1.7, 1.2, 0] });
	});
	// A wall far behind the panels, so deep in the fog that the fog gives it most of its color.
	scene.createMesh({
		mesh: geometry.plane({ width: 5, height: 1.2 }),
		material: materials.unlit({ color: light(1, 1, 1) }),
		position: [-1.5, -1.6, -4],
	});
	const sprites = await scene.createSprites({ count: 1, color: light(1.7, 0.6, 1.1) });
	sprites.positions.set([1.6, -1, 0]);
	sprites.sizes.set([1, 1]);
	sprites.colors.set([1, 1, 1, 1]);
	await scene.createLines({
		positions: [2.6, -1.6, 0, 3.8, -0.4, 0],
		color: light(0.3, 1.5, 1.5),
		width: 12,
	});
	return {};
});
