// The sun or the moon at an hour of the day, at the middle of the view, behind one even cloud of the
// physical sky. `?hour=` is the hour, and `?light=` picks `sun` or `moon`. `?cloud=` picks the kind
// of cloud: `none`, `broad` for the cloud of the cloud settings, which the page's `?cloudSteps=`
// switch draws flat or as a volume, `layer` for a layered cloud, or `sheet` for a thin high one, which
// every preset draws flat. `?density=` is the cloud's density, or the sheet's opacity. The picture takes the hour's own exposure times `?open=`, as a scene opens its lens in the
// dark, and `?look=film` adds the tone curve and the bloom of a scene.
// `?auto` lets the engine meter the picture. The page's message `drift` moves the clouds for that many
// frames, at the default cloud speed.
import { type AtmosphereOptions, defineSketch, timeOfDay } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const cloud = params.get('cloud') ?? 'none';
const density = Number(params.get('density') ?? 0.4);
const film = params.get('look') === 'film';

const CLOUDS: Record<string, AtmosphereOptions> = {
	none: { cloudCoverage: 0 },
	broad: { cloudCoverage: 1, cloudDensity: density },
	layer: {
		clouds: {
			layers: [{ kind: 'stratus', base: 1500, thickness: 500, coverage: 1, density }],
			wind: 0,
			boil: 0,
			growth: 0,
		},
	},
	sheet: {
		clouds: {
			layers: [{ kind: 'cirrus', coverage: 1, opacity: density }],
			wind: 0,
			boil: 0,
			growth: 0,
		},
	},
};

export default defineSketch(({ scene, post, quality, page }) => {
	quality.set({ physicalSky: true });
	const day = timeOfDay(Number(params.get('hour') ?? 12), { model: 'physical' });
	const { sunPosition, moonPosition } = day.atmosphere;
	post.set({
		exposure: day.exposure * Number(params.get('open') ?? 1),
		toneMapping: film ? 'agx' : 'none',
		...(params.has('auto') && { autoExposure: {} }),
		...(film && { bloom: { intensity: 0.3 } }),
	});
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			position: [0, 0, 0],
			target: params.get('light') === 'moon' ? moonPosition : sunPosition,
		}),
	);
	let [frames, time] = [0, 0];
	const draw = () =>
		scene.setBackground({ atmosphere: { ...day.atmosphere, stars: 0, ...CLOUDS[cloud], time } });
	draw();
	page.onMessage((name, count) => {
		if (name === 'drift') frames = Number(count);
	});
	return {
		onUpdate() {
			if (frames === 0) return;
			frames--;
			time += 1 / 60;
			draw();
		},
	};
});
