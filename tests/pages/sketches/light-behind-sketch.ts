// Two upright sheets that let all of their diffuse light through and reflect nothing, so each shows
// only the light that reaches its back. The left one is a standard material and the right one a
// custom material. No sun or lamp shines.
//
// `?sky=clouds` lights the scene with the environment of a cloudy sky in place of an even white one.
// `?probes=dark` lays a light probe grid baked in a closed black room around the sheets, and
// `?probes=open` one baked in the open. `&live` gives the grid a live bounce. `?probes=reflection`
// puts a reflection probe in the black room instead, whose walls the camera does not see.
import { bakeProbes, defineSketch, type Vec3 } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const probes = params.get('probes');

/** The layer of what the probes see and the camera does not. */
const PROBES_ONLY = 2;

const sheetWgsl = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.diffuseTransmissionColor = vec3f(0.6);
    return s;
}
`;

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials, textures, quality, post } = ctx;
	quality.set({ bounceRays: 0, contactShadowSteps: 0 });
	post.set({ toneMapping: 'none' });
	scene.setBackground('#0000ff');
	if (params.get('sky') === 'clouds')
		scene.setBackground({ sky: { sunPosition: [0.3, 0.6, -1], cloudCoverage: 0.9 } });
	const [width, height] = [32, 16];
	const even = new Float32Array(width * height * 3).fill(0.5);
	const environment =
		params.get('sky') === 'clouds'
			? await assets.skyEnvironment()
			: await assets.environmentFromData({ width, height, data: even });
	scene.setEnvironment(environment);
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 0, 5], target: [0, 0, 0] }),
	);
	const thin = {
		color: '#ffffff',
		roughness: 1,
		specularIntensity: 0,
		diffuseTransmission: 1,
		diffuseTransmissionColor: [0.6, 0.6, 0.6] as Vec3,
		doubleSided: true,
	};
	for (const [x, material] of [
		[-0.9, materials.standard(thin)],
		[0.9, materials.shader({ ...thin, wgsl: sheetWgsl })],
	] as const)
		scene.createMesh({
			mesh: geometry.plane({ width: 1.4, height: 1.4 }),
			material,
			position: [x, 0, 0],
			layers: 1,
		});
	if (probes === null) return;
	if (probes !== 'open') {
		const black = materials.standard({ color: '#000000', roughness: 1, specularIntensity: 0 });
		const wall = (size: Vec3, position: Vec3) =>
			scene.createMesh({
				mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
				material: black,
				position,
				layers: PROBES_ONLY,
			});
		for (const side of [-1, 1]) {
			wall([8, 0.2, 8], [0, 3 * side, 0]);
			wall([0.2, 6, 8], [4 * side, 0, 0]);
			wall([8, 6, 0.2], [0, 0, 4 * side]);
		}
	}
	if (probes === 'reflection') {
		scene.createReflectionProbe({
			box: { min: [-4, -3, -4], max: [4, 3, 4] },
			position: [0, 0, 1],
			blend: 0,
			layers: PROBES_ONLY,
		});
		return;
	}
	const grid = bakeProbes(scene, {
		box: { min: [-3, -2, -3], max: [3, 2, 3] },
		spacing: 1,
		samples: 128,
		distance: 50,
		layers: PROBES_ONLY,
		liveBounce: params.has('live'),
		environment,
		albedo: () => [0, 0, 0],
	}).finish();
	scene.setLightProbeGrid({
		texture: grid.toTexture(textures),
		origin: grid.origin,
		spacing: grid.spacing,
		counts: grid.counts,
	});
});
