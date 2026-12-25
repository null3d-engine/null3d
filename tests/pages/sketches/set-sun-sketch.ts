// A sun or a moon at a height near the horizon, at the middle of a narrow view over nothing but
// sky, so a camera sees under the horizon. `?sky=` picks the sky: `analytic`, `second` for the
// analytic sky's second sun, `physical`, or `moon` for the physical sky's moon. `?elevation=` is the
// height in degrees, and `?altitude=` the physical sky's height above the ground in meters.
import { type BackgroundSource, defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const elevation = (Number(params.get('elevation') ?? 1) * Math.PI) / 180;
const altitude = Number(params.get('altitude') ?? 0);

const BODY: [number, number, number] = [0, Math.sin(elevation), -Math.cos(elevation)];
/** A sun so far under the horizon that it gives the sky no light and no disc. */
const GONE: [number, number, number] = [0, -1, 0];

const SKIES: Record<string, BackgroundSource> = {
	analytic: { sky: { sunPosition: BODY, cloudCoverage: 0 } },
	second: {
		sky: { sunPosition: GONE, secondSunPosition: BODY, secondSkyWeight: 1, cloudCoverage: 0 },
	},
	physical: { atmosphere: { sunPosition: BODY, altitude, cloudCoverage: 0 } },
	moon: {
		atmosphere: {
			sunPosition: [0, -Math.sin(elevation), Math.cos(elevation)],
			sunIntensity: 0,
			moonPosition: BODY,
			moonIntensity: 1,
			altitude,
			cloudCoverage: 0,
		},
	},
};

export default defineSketch(({ scene, post, quality }) => {
	quality.set({ physicalSky: true });
	// A disc clips to white at an exposure that leaves the sky around it nearly black.
	post.set({ toneMapping: 'none', exposure: 0.01 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 8, position: [0, 0, 0], target: BODY }),
	);
	scene.setBackground(SKIES[params.get('sky') ?? 'analytic'] as BackgroundSource);
});
