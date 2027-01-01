// A scattering ball flies across a dark scene in front of a still camera. Motion blur on smears it
// where its motion vectors reach the blur; the lookup form of light under the surface draws it on
// Low and Medium, so those tiers must still write its motion vectors. ?blur turns the blur on.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;

export default defineSketch(({ scene, materials, geometry, post, quality, time }) => {
	quality.set({
		minRenderScale: 1,
		maxRenderScale: 1,
		governor: false,
		bounceRays: 0,
		aoScale: 0,
		contactShadowSteps: 0,
		ssrScale: 0,
		dofSamples: 0,
	});
	scene.setBackground('#10141c');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 35, position: [0, 0, 4.4], target: [0, 0, 0] }),
	);
	scene.createDirectionalLight({
		direction: [-0.4, -0.2, -1],
		color: '#ffffff',
		intensity: 2.5,
		castShadows: false,
	});
	scene.createAmbientLight({ color: '#9fb4d8', intensity: 0.2 });
	if (params.has('blur')) post.set({ motionBlur: { shutter: 0.5, maxBlur: 0.05 } });
	const ball = scene.createMesh({
		mesh: geometry.sphere({ radius: 0.3, widthSegments: 32, heightSegments: 24 }),
		material: materials.standard({
			color: '#e0b49c',
			roughness: 0.5,
			subsurfaceRadius: 0.24,
			subsurfaceColor: [1, 0.4, 0.25],
		}),
		dynamic: true,
	});
	return {
		onUpdate() {
			// At the held frame the ball is at the center; a frame step before it was 0.2 m left.
			ball.setPosition(12 * (time.now - 1), 0.1, 0);
		},
	};
});
