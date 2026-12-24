// The shadows of the sky's clouds on land in miniature: 50 m of the sky to a unit, seen from above.
// The ground is two halves, a standard material that receives shadows and a custom one that does not,
// and the clouds must cross the seam unbroken. A pale wall at the left rises through the layer and faces
// the sun, so the clouds shade its foot and its top stands in the sun over them. The green posts are unlit and keep their color. The ground's
// near edge holds a card that turns from the sun, lit by a lamp whose light no cloud takes.
//
// ?mode=layers casts the shadows of a layer that the sky draws, ?mode=flat those of the five flat
// keys' clouds, and ?mode=own those of layers that the scene names, under a background of one color.
// ?shade=off draws the same scene without them. ?x= moves the camera. ?distance= sets how far the
// shadows reach, ?soft gives the sun a width, so its own shadows get soft edges, and ?sun= sets the
// sun's height in degrees. ?fog= adds volumetric fog of that density, which takes the clouds' mean shade.
// ?overcast closes the layer and lights the scene with the sky's own light, so the wall under it casts
// hardly a shadow.
import { type AtmosphereOptions, type CloudLayers, defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const MODE = params.get('mode') ?? 'layers';
const X = Number(params.get('x') ?? 0);
/** The sun stands where the light comes from, so each shadow falls along the rays the sky shows. */
const SUN: [number, number, number] = params.has('sun')
	? sunAt((Number(params.get('sun')) * Math.PI) / 180)
	: [0.45, 0.8, -0.35];
const DISTANCE = Number(params.get('distance') ?? 150);

/** The way to a sun of the height `up`, in radians. */
function sunAt(up: number): [number, number, number] {
	return [Math.cos(up) * 0.8, Math.sin(up), Math.cos(up) * -0.6];
}

/** The layer under the heaps that closes the sky. */
const DECK: NonNullable<CloudLayers['layers']>[number] = {
	kind: 'stratus',
	base: 300,
	thickness: 400,
	coverage: 1,
	size: 1100,
	density: 2,
};

const CLOUDS: CloudLayers = {
	wind: 0,
	boil: 0,
	growth: 0,
	layers: [
		{
			kind: 'cumulus',
			base: 500,
			thickness: 300,
			coverage: params.has('overcast') ? 1 : 0.45,
			size: 700,
			towers: 0,
			density: 2,
		},
		// A layer of full cover still has gaps, and a second one of another size covers most of them.
		...(params.has('overcast') ? [DECK] : []),
	],
};

/** The layer in units of its own scene, with the narrowest pattern that a layer takes. */
const SMALL: CloudLayers['layers'] = [
	{ kind: 'cumulus', base: 60, thickness: 60, coverage: 0.65, size: 200, towers: 0, density: 4 },
];

/** Stripes over the ground's own color, to show that a surface function's material takes the shade. */
const STRIPES = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor *= mix(0.85, 1.0, step(0.5, fract(input.uv.x * 20.0)));
    return s;
}
`;

export default defineSketch(async ({ scene, materials, geometry, assets }) => {
	const camera = scene.createPerspectiveCamera({
		fov: 45,
		near: 0.5,
		far: 400,
		position: [X, 46, 44],
		target: [X, 0, 2],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({
		direction: [-SUN[0], -SUN[1], -SUN[2]],
		intensity: 3,
		castShadows: MODE !== 'own',
		shadow: { distance: 120, cascades: 1, ...(params.has('soft') && { angularSize: 0.05 }) },
	});
	scene.createAmbientLight({ intensity: 0.5 });
	if (MODE === 'own') scene.setBackground('#8fa9c4');
	else {
		const atmosphere: AtmosphereOptions = { sunPosition: SUN, metersPerUnit: 50 };
		if (MODE === 'layers') atmosphere.clouds = CLOUDS;
		// The flat keys' pattern turns round the origin, and a small scale makes its clouds wide.
		else
			Object.assign(atmosphere, {
				cloudCoverage: 0.75,
				cloudDensity: 1,
				cloudScale: 0.0015,
				time: 0,
			});
		scene.setBackground({ atmosphere });
	}
	if (params.has('overcast')) scene.setEnvironment(await assets.skyEnvironment());
	if (params.get('shade') !== 'off')
		scene.setCloudShadows(
			MODE === 'own'
				? // This background has no scale of its own, so the layers take a unit for a meter.
					{ distance: DISTANCE, clouds: { ...CLOUDS, layers: SMALL } }
				: { distance: DISTANCE, height: 600 },
		);

	if (params.has('fog'))
		scene.setFog({
			color: '#20242a',
			density: Number(params.get('fog')),
			volumetric: { distance: 120, intensity: 3 },
		});

	const color = '#b9b4aa';
	const half = geometry.plane({ width: 45, height: 80 });
	const flat: [number, number, number, number] = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
	scene.createMesh({
		mesh: half,
		material: materials.standard({ color, roughness: 0.95 }),
		position: [-22.5, 0, 0],
		rotation: flat,
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: half,
		material: materials.shader({ wgsl: STRIPES, color, roughness: 0.95 }),
		position: [22.5, 0, 0],
		rotation: flat,
	});
	scene.createMesh({
		mesh: geometry.box({ width: 0.6, height: 24, depth: 34 }),
		material: materials.standard({ color: '#d8d2c4', roughness: 0.95 }),
		position: [-26, 12, -8],
		castShadows: true,
		receiveShadows: true,
	});
	const post = geometry.box({ width: 1.6, height: 1.6, depth: 1.6 });
	const unlit = materials.unlit({ color: '#3f9a4a' });
	const red = materials.standard({ color: '#c8503c', roughness: 0.8 });
	for (let k = -5; k <= 5; k++) {
		scene.createMesh({ mesh: post, material: unlit, position: [k * 6, 0.8, 10] });
		scene.createMesh({ mesh: post, material: red, position: [k * 6, 0.8, 16] });
	}
	// The card's face turns from the sun, so all of its light comes from the lamp and the ambient.
	scene.createMesh({
		mesh: geometry.box({ width: 40, height: 3, depth: 0.4 }),
		material: materials.standard({ color, roughness: 0.95 }),
		position: [10, 1.5, 24],
	});
	scene.createPointLight({ position: [22, 3, 27], intensity: 60, range: 14, color: '#ffc37a' });
});
