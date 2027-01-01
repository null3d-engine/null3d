// The fog in the sky's color cost page: a physical sky over the horizon with a dense fog that
// takes the whole background. The page sends 'sky' to leave the fog's color out, so it takes the
// sky's, and 'sky-off' to give it one, so the difference is the sky color's work on every fogged
// pixel.
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, page, post, quality }) => {
	quality.set({ minRenderScale: 1, maxRenderScale: 1, governor: false, physicalSky: true });
	post.set({ toneMapping: 'none', exposure: 1 });
	const atmosphere = {
		sunPosition: [0.2, 0.25, -0.95] as [number, number, number],
		sunIntensity: 3.6,
		showSunDisc: false,
		cloudCoverage: 0,
	};
	scene.setBackground({ atmosphere });
	const fog = { density: 1, background: 1 };
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			near: 1,
			far: 42000,
			position: [0, 2, 0],
			target: [0, 2, -1],
		}),
	);
	scene.setFog(fog);
	page.onMessage((message) => {
		if (message === 'sky') scene.setFog(fog);
		if (message === 'sky-off') scene.setFog({ ...fog, color: '#808080' });
	});
});
