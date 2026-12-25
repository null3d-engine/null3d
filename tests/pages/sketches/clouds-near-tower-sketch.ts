// Tall cloud towers seen from among them, in still air at golden hour. The nearest ones fill much of
// the view, so the picture shows the shape and the light of a tower's surface. The step count comes
// from the page's ?cloudSteps= switch.
import { defineSketch, timeOfDay } from '@null3d/engine';

export default defineSketch(({ scene, post }) => {
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 65, near: 0.1, far: 100, target: [0, 0, -1] }),
	);
	const day = timeOfDay('goldenHour', { heading: 2.2 });
	scene.setBackground({
		atmosphere: {
			...day.atmosphere,
			clouds: {
				layers: [
					{ kind: 'cumulus', base: 1000, thickness: 500, coverage: 0.4, towers: 1, top: 8000 },
				],
				wind: 0,
				boil: 0,
				growth: 0,
				seed: 2,
			},
			altitude: 2500,
			time: 1200,
		},
	});
	post.set({ exposure: day.exposure });
	scene.createDirectionalLight(day.light);
	return {};
});
