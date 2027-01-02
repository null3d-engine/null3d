// Plants in wind: a grove at the edge of a meadow, swaying in the wind add-on's one field. Oaks,
// birches and beeches, shrubs, ferns and flowers (./planting.ts) read the field at every copy's root
// (../lib/sway.ts). The bend grows toward each plant's tips, so trunks stay firm while crowns and
// fronds move, and each kind bends as its stiffness lets it. The sun shines through the leaves. The
// meadow's grass comes from the grass add-on, grows in clumps and bends in the same air. In Gusts,
// long gusts blow over a light breeze, each hard from a heading of its own for a few seconds: the
// grove leans with it, overshoots, and swings back past rest as it calms. In Sway, the wind's
// bearing sweeps slowly and its strength rises and falls. The sliders set the strength and the
// bearing, and Hold stills the air.
import { defineSketch, timeOfDay, vec3 } from '@null3d/engine';
import { createWind } from '@null3d/wind';
import { interact, overLand } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { createSway } from '../lib/sway';
import { applyWindControl, blowWind, postWindHud, setGusts, type WindControls } from './hud';
import { addressOptions, land, plantStand } from './planting';

/** Meters a second at the field's top, at the strongest of the sweep or of a gust. */
const GUST = 7;
/** The distance from the camera out to which the plants sway, in meters. */
const SWAY_DISTANCE = 90;
const { flight, hour, exposure, tufts } = addressOptions(new URL(import.meta.url).searchParams);

export default defineSketch(async (ctx) => {
	const { scene, assets, post, time, page, quality } = ctx;
	reportLoading(ctx);
	// Coarser foliage levels and earlier leaf-card thinning keep the grove and hills in budget.
	quality.set({ lodThreshold: 4, cardThinning: 24 });
	// A low sun ahead and to the side, so the leaves and the grass glow with the light behind them.
	const day = timeOfDay(hour, { heading: -0.9, model: 'physical', noonSide: 'south' });
	scene.setBackground({
		atmosphere: { ...day.atmosphere, cloudCoverage: 0.35, aerialPerspective: 1.5 },
	});
	const skyLight = assets.skyEnvironment();
	// No fog color, so the haze beyond the grove takes the sky's color.
	scene.setFog({ density: 0.0022, heightFalloff: 0.02, sunGlow: day.fog.sunGlow });
	post.set({
		exposure: day.exposure * exposure,
		localExposure: {},
		vignette: { intensity: 0.35 },
	});
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: SWAY_DISTANCE, angularSize: 0.0093 },
	});

	const camera = scene.createPerspectiveCamera({ fov: 55, near: 0.1, far: 3000 });
	camera.setPosition(1.5, land(1.5, 17) + 1.7, 17);
	camera.lookAt(0, 4.6, -14);
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, {
		target: [0, 4.6, -14],
		...overLand(land, 70, 40),
	});

	// The wind: one field for the whole page. After a gust, tall trees swing back slowly and small
	// plants quickly, and the leaves flutter on top of the bend.
	const wind = createWind(ctx, { camera, box: 160 });
	const sway = createSway(ctx, { wind, swayDistance: SWAY_DISTANCE });
	const stand = await plantStand(ctx, camera, wind, sway, SWAY_DISTANCE, tufts);
	const eye = vec3.create();
	camera.getPosition(eye);
	stand.update(eye);
	await stand.ready;

	// The wind's own state: its kind, its strength in meters a second, its bearing in degrees, and
	// whether it is held still. The panel posts these, and the long gusts follow them. The breeze
	// blows away from the camera, so the gusts, which turn to its two sides in turn, lean the grove
	// left and right on screen.
	const controls: WindControls = { kind: 'gusts', power: GUST, bearing: 270, still: false };
	const postHud = () => postWindHud(page, controls);
	setGusts(wind, controls);
	page.onMessage((name, value) => {
		const next = applyWindControl(controls, name, value);
		if (next === controls) return;
		Object.assign(controls, next);
		setGusts(wind, controls);
		postHud();
	});

	let announced = false;
	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			flight?.(time.now, camera);
			view.update(dt);
			blowWind(wind, controls, time.now);
			wind.update();
			sway.update();
			camera.getPosition(eye);
			stand.update(eye);
			if (!announced) {
				announced = true;
				postHud();
			}
		},
	};
});
