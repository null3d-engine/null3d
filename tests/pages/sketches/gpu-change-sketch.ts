// A sketch that tells the page each change of the GPU that it hears, with the updates it had run by
// then. Its first handler throws, which must not keep the engine or the second handler from going
// on. It keeps the whole canvas, so dynamic resolution never changes its frames. Only the lowest
// quality level after a GPU loss goes below that, so each change comes with the render scale. It has
// no scene, but with ?sky it draws a sphere in the light of the sky and of a reflection probe, whose
// maps a new GPU makes again with programs of its own.
import { defineSketch, type SketchContext } from '@null3d/engine';

async function lightBySky({ scene, assets, geometry, materials }: SketchContext): Promise<void> {
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 0, 6], target: [0, 0, 0] }),
	);
	scene.setBackground({ sky: { sunPosition: [0, 1, -0.3], cloudCoverage: 0 } });
	scene.setEnvironment(await assets.skyEnvironment());
	scene.createReflectionProbe({ box: { min: [-4, -4, -4], max: [4, 4, 4] }, refresh: 'always' });
	const mirror = materials.standard({ metalness: 1, roughness: 0.2 });
	scene.createMesh({ mesh: geometry.sphere({ radius: 1 }), material: mirror });
}

export default defineSketch(async (context) => {
	const { engine, page, quality } = context;
	quality.set({ minRenderScale: 1 });
	if (new URL(import.meta.url).searchParams.has('sky')) await lightBySky(context);
	let updates = 0;
	engine.onGpuChange((state) => {
		throw new Error(`the sketch's first handler threw at ${state}`);
	});
	engine.onGpuChange((state) => page.post('gpu', { state, updates, scale: quality.renderScale }));
	return {
		onUpdate() {
			updates++;
		},
	};
});
