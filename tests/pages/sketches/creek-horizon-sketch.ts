// Creek's sea of cloud alone toward a low sun, under the garden's own light shafts: no cliff, no
// water and no plants, so each row of the picture shows the sea, the horizon or the sky. The camera
// stands over the sea as an opening view does and looks at the sun. ?hour= sets the sun's height by
// the time of day, and ?slices= the slices of the shafts' grid. ?turn= turns the camera away from the
// sun, in degrees. ?garden draws the shorter shafts of a low view among the trees. ?above looks
// straight down on the sea from high over the cliff's middle.
import { defineSketch } from '@null3d/engine';
import { EFFECT_LAYER } from '../../../examples/lib/layers';
import { createClouds } from '../../../examples/showcase/creek/clouds';
import { createCreekStage, shaftsOf } from '../../../examples/showcase/creek/look';

const params = new URL(import.meta.url).searchParams;
/** The time that holds the clouds still. */
const CLOCK = 8;

export default defineSketch(async (ctx) => {
	const { scene, assets, quality } = ctx;
	const slices = params.get('slices');
	if (slices !== null) quality.set({ fogSlices: Number(slices) as 32 | 64 });
	const sun = scene.createDirectionalLight({ castShadows: false });
	const sky = await assets.skyEnvironment();
	const garden = params.has('garden');
	const stage = createCreekStage(ctx, sun, sky, sky, 0, garden);
	stage.setHour(Number(params.get('hour') ?? 17.8));
	for (let step = 0; step < 600; step++) stage.update(1 / 60);
	const clouds = await createClouds(ctx, quality.preset, {
		clock: CLOCK,
		shafts: shaftsOf(garden).distance,
	});
	clouds.update(stage.airColor, stage.light, stage.sunToward);
	const above = params.has('above');
	const eye = [0, above ? 600 : 12, 0] as const;
	const turn = (Number(params.get('turn') ?? 0) * Math.PI) / 180;
	const [sunX, , sunZ] = stage.sunToward;
	const x = sunX * Math.cos(turn) - sunZ * Math.sin(turn);
	const z = sunX * Math.sin(turn) + sunZ * Math.cos(turn);
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 50,
			near: 0.5,
			// Past the far side of the spheres that carry the sea and the sky, seen from high above.
			far: 4000,
			position: eye,
			// The sea of cloud draws on the layer of the demo's effects.
			layers: 1 | EFFECT_LAYER,
			// A little off the vertical, so the view keeps an upward side.
			target: above ? [0, 0, -0.5] : [x * 100, eye[1] - 4, z * 100],
		}),
	);
	return {};
});
