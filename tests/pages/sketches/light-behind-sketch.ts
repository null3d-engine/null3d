// Two upright sheets that let all of their diffuse light through and reflect nothing, so each shows
// only the light that reaches its back. The left one is a standard material and the right one a
// custom material. No sun or lamp shines.
//
// `?sky=clouds` lights the scene with the environment of a cloudy sky in place of an even white one.
// `?probes=dark` lays a light probe grid baked in a closed black room around the sheets, and
// `?probes=open` one baked in the open. `&live` gives the grid a live bounce. `?probes=reflection`
// puts a reflection probe in the black room instead, whose walls the camera does not see.
// `?probes=curtain` closes the black room with the sheets themselves: the room stands on the camera's
// side of them and the open sky on the other. `?probes=shade` puts the room behind the sheets, and
// `?probes=wall` puts one around them whose wall stands close behind them.
// `?probes=paper` closes the room of the curtain with a thin white sheet, which is in the bake too.
// `?probes=lit-room` puts a reflection probe in a black room whose wall behind the sheets glows.
//
// `&bent` gives the custom material a normal for the sky's light that points the other way.
// `&roof` turns the whole scene, so the camera looks up at the sheets. `&between` moves the grid, so
// the light behind the sheets comes from probes on both sides of them. `&edge` moves the probes, so
// the sheets stand halfway through the faded edge of the grid or of the reflection probe.
// `&lamp` lights the sheets with an even ambient light, under a black sky. `?probes=spot` then lays
// a grid around them whose probes hold a small bright spot on the camera's side.
import { bakeProbes, defineSketch, type Material, type Mesh, type Vec3 } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const probes = params.get('probes');
const roof = params.has('roof');
const shift = params.has('between') ? 0.3 : 0;

/** The layer of what the probes see and the camera does not. */
const PROBES_ONLY = 2;

const sheetWgsl = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.diffuseTransmissionColor = vec3f(0.6);
    return s;
}
`;
const bentWgsl = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.diffuseTransmissionColor = vec3f(0.6);
    s.ambientNormal = -input.normal;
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
	const even = new Float32Array(width * height * 3).fill(params.has('lamp') ? 0 : 0.5);
	const environment =
		params.get('sky') === 'clouds'
			? await assets.skyEnvironment()
			: await assets.environmentFromData({ width, height, data: even });
	scene.setEnvironment(environment);
	if (params.has('lamp')) scene.createAmbientLight({ intensity: 1.5 });
	/** A place in the scene as it stands, or turned so that the camera's side is below. */
	const turned = ([x, y, z]: Vec3): Vec3 => (roof ? [x, -z, y] : [x, y, z]);
	const [eyeX, eyeY, eyeZ] = turned([0, 0, 5]);
	scene.setActiveCamera(
		// A camera that looks straight up has no upright direction, so it stands a little aside.
		scene.createPerspectiveCamera({
			fov: 40,
			position: [eyeX, eyeY, roof ? 0.01 : eyeZ],
			target: [0, 0, 0],
		}),
	);
	/** Turns a sheet's front to the camera. */
	const facing = (sheet: Mesh) => sheet.setRotationEuler(roof ? Math.PI / 2 : 0, 0, 0);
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
		[0.9, materials.shader({ ...thin, wgsl: params.has('bent') ? bentWgsl : sheetWgsl })],
	] as const)
		facing(
			scene.createMesh({
				mesh: geometry.plane({ width: 1.4, height: 1.4 }),
				material,
				position: [x, 0, 0],
				layers: 1,
			}),
		);
	if (probes === null) return;
	if (probes !== 'open' && probes !== 'spot') {
		const black = materials.standard({ color: '#000000', roughness: 1, specularIntensity: 0 });
		const glowing = materials.unlit({ color: '#808080' });
		const wall = (size: Vec3, position: Vec3, material: Material = black) =>
			scene.createMesh({
				mesh: geometry.box({
					width: size[0],
					height: roof ? size[2] : size[1],
					depth: roof ? size[1] : size[2],
				}),
				material,
				position: turned(position),
				layers: PROBES_ONLY,
			});
		// The room's back and front, along the camera's axis. The sheets stand at 0.
		const [back, front] =
			probes === 'curtain' || probes === 'paper'
				? [0, 4]
				: probes === 'shade'
					? [-4, 0]
					: probes === 'wall'
						? [-0.75, 4]
						: [-4, 4];
		const [depth, middle] = [front - back, (front + back) / 2];
		for (const side of [-1, 1]) {
			wall([8, 0.2, depth], [0, 3 * side, middle]);
			wall([0.2, 6, depth], [4 * side, 0, middle]);
		}
		if (probes === 'paper')
			facing(
				scene.createMesh({
					mesh: geometry.plane({ width: 8, height: 6 }),
					material: materials.standard(thin),
					layers: PROBES_ONLY,
				}),
			);
		else wall([8, 6, 0.2], [0, 0, back], probes === 'lit-room' ? glowing : black);
		wall([8, 6, 0.2], [0, 0, front]);
	}
	if (probes === 'reflection' || probes === 'lit-room') {
		scene.createReflectionProbe({
			box: { min: [-4, -3, params.has('edge') ? 1 : -4], max: [4, 3, 4] },
			position: [0, 0, 1.5],
			blend: params.has('edge') ? 2 : 0,
			layers: PROBES_ONLY,
		});
		return;
	}
	const grid = bakeProbes(scene, {
		// No probe stands in the plane of the sheets. They stand midway between two rows of probes, or
		// a third of a spacing from that place.
		box: roof
			? { min: [-3, -3.5 - shift, -2], max: [3, 3.5 - shift, 2] }
			: { min: [-3, -2, -3.5 + shift], max: [3, 2, 3.5 + shift] },
		spacing: 1,
		samples: 128,
		distance: 50,
		layers: PROBES_ONLY,
		liveBounce: params.has('live'),
		environment,
		albedo: () => [0, 0, 0],
	}).finish();
	if (probes === 'spot')
		for (let at = 0; at < grid.coefficients.length; at += 12)
			for (let c = 0; c < 3; c++) {
				// The even light and the lean toward the camera of a small spot of light.
				grid.coefficients[at + c] = 0.282095;
				grid.coefficients[at + 6 + c] = 0.488603;
			}
	scene.setLightProbeGrid({
		texture: grid.toTexture(textures),
		// One and a half spacings between the last probe and the sheets.
		origin: params.has('edge') ? [-3, -2, 1.5] : grid.origin,
		spacing: grid.spacing,
		counts: grid.counts,
	});
});
