// Hosts one add-on feature whose setting differs on each preset, and posts the preset of each set of
// values that the feature is given for a frame built ahead: a preset other than the one that runs.
// A switch of the running preset gives the feature that preset's values through the usual change,
// with the running preset already the new one, so it posts nothing.
import { declareAddonNamespace, defineFeature, defineSketch, FeatureHost } from '@null3d/engine';
import { FOLLOWED_MESSAGE } from '../../lib/build-ahead-checks';

/** The test add-on's names, claimed once as the sketch's module loads. */
const NAMESPACE = declareAddonNamespace({
	name: 'build_ahead_test',
	package: '@null3d/test-ahead',
});

export default defineSketch(({ scene, geometry, materials, page, quality, engine }) => {
	scene.createDirectionalLight({ direction: [-1, -2, -1] });
	scene.createMesh({ mesh: geometry.box(), material: materials.standard({ color: '#4e8ae8' }) });
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [2, 2, 3], target: [0, 0, 0] }));
	const host = new FeatureHost({
		quality,
		tier: engine.capabilities.tier,
		page,
		namespace: NAMESPACE,
	});
	host.add(
		defineFeature({
			name: 'ahead-level',
			// A value of its own on each preset, so the feature hears each preset's settings.
			settings: { level: { presets: [1, 2, 3, 4], values: [1, 2, 3, 4] } },
			quality: (preset) => {
				if (preset !== quality.preset) page.post(FOLLOWED_MESSAGE, preset);
			},
		}),
	);
});
