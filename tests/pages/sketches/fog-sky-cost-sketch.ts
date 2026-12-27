// The fog in the sky's colour cost page: a physical sky over the horizon with a dense fog that
// takes the whole background. The page sends 'sky' to let the fog take the sky's colour and
// 'sky-off' to keep one colour, so the difference is the sky colour's work on every fogged pixel.
import { defineSketch } from '@null3d/engine';

export default defineSketch(({ scene, page, post, quality }) => {
	quality.set({ minRenderScale: 1, maxRenderScale: 1, governor: false, physicalSky: true });
	post.set({ toneMapping: 'none', exposure: 1 });
	const atmosphere = {
		sunPosition: [0.2, 0.25, -0.95] as [number, number, number],
		sunIntensity: 3.6,
		showSunDisc: false,
		cloudCoverage: 0,
		aerialPerspective: 1,
	};
	scene.setFog({ color: '#808080', density: 1, background: 1 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			near: 1,
			far: 42000,
			position: [0, 2, 0],
			target: [0, 2, -1],
		}),
	);
	let colored = true;
	scene.setBackground({ atmosphere });
	page.onMessage((message) => {
		if (message === 'sky') colored = true;
		if (message === 'sky-off') colored = false;
		scene.setBackground({ atmosphere: { ...atmosphere, aerialPerspective: colored ? 1 : 0 } });
	});
});
