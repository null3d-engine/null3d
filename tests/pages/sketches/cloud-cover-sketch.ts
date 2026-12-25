// One layer of cloud at a set cover. `?view=up` looks straight up, where open sky is a deep blue and
// cloud is pale. `?view=ground` looks down at white ground that the sun lights through the clouds'
// shadows alone. `?view=above` looks along the tops of the layer from over it. `?cover=` sets the cover,
// `?seed=` and `?time=` pick the clouds, `?kind=` the kind of layer, and `?thickness=` and
// `?density=` its depth and density. With `?flat`, the clouds of the
// five flat keys draw in place of a layer. The manifest's `?cloudSteps=` switch picks the march or the
// flat planes.
import { type AtmosphereOptions, type CloudLayers, defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const COVER = Number(params.get('cover') ?? 1);
const VIEW = params.get('view') ?? 'up';
const SUN: [number, number, number] = [0.55, 0.75, -0.35];

type Layer = NonNullable<CloudLayers['layers']>[number];

const LAYER: Layer = {
	kind: (params.get('kind') ?? 'cumulus') as NonNullable<Layer['kind']>,
	base: 1000,
	thickness: Number(params.get('thickness') ?? 700),
	size: 800,
	density: Number(params.get('density') ?? 2),
	towers: 0,
	coverage: COVER,
};

const FLAT: AtmosphereOptions = {
	cloudCoverage: COVER,
	cloudDensity: 1,
	cloudElevation: 0.5,
	cloudScale: 0.0006,
	cloudSpeed: 0.0002,
};

export default defineSketch(({ scene, materials, geometry }) => {
	const atmosphere: AtmosphereOptions = {
		sunPosition: SUN,
		time: Number(params.get('time') ?? 0),
		altitude: VIEW === 'above' ? 2600 : 0,
		...(params.has('flat')
			? FLAT
			: { clouds: { seed: Number(params.get('seed') ?? 0), layers: [LAYER] } }),
	};
	scene.setBackground({ atmosphere });
	scene.createDirectionalLight({ direction: [-SUN[0], -SUN[1], -SUN[2]], intensity: 3 });
	const ground = VIEW === 'ground';
	if (ground) {
		scene.setCloudShadows({ distance: 4000 });
		scene.createMesh({
			mesh: geometry.box({ width: 6000, height: 1, depth: 6000 }),
			material: materials.standard({ color: '#ffffff', roughness: 1 }),
			position: [0, -0.5, 0],
		});
	}
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: VIEW === 'above' ? 60 : 90,
			near: 1,
			far: 5000,
			position: [0, ground ? 1200 : 1, 0],
			target: ground ? [0, 0, -0.01] : VIEW === 'above' ? [0, 0.7, -1] : [0, 100, -0.01],
		}),
	);
});
