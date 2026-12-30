// Capsule shadows' test scene: a floor lit by ambient light, with one upright capsule standing on
// it. The capsule draws nothing itself, so the picture shows its patch alone. ?capsules gives the
// capsule; without it the scene has none. ?at= gives the height of the middle of its bottom ball,
// which rests on the floor by default. ?near= moves it toward the camera, and ?radius= sets its
// radius. ?far= sets the camera's far plane, in meters.
//
// ?ao turns ambient occlusion on. ?wall stands a wall between the camera and the scene's middle.
// ?bounce adds coloured walls around the capsule and draws the screen-space bounce light they send
// onto the floor. ?objects adds a low slab at the capsule's feet, like a person's shoes, and a
// blended sheet beside it. ?sun lights the scene and the slab with a sun alone and no ambient
// light, with contact shadows.
import { defineSketch } from '@null3d/engine';
import { applySketchSwitches } from '../lib/sketch-switches';

const params = new URL(import.meta.url).searchParams;
const AO = params.has('ao');
const SUN = params.has('sun');
const BOUNCE = params.has('bounce') && params.get('bounce') !== 'off';
const OBJECTS = params.has('objects');
/** The capsule's radius in meters. */
const RADIUS = Number(params.get('radius') ?? 0.25);
/** The middle of the capsule's bottom ball, in meters above the floor. */
const BOTTOM = Number(params.get('at') ?? RADIUS);
/** The capsule's place toward the camera, in meters. */
const NEAR = Number(params.get('near') ?? 0);

export default defineSketch(({ scene, materials, geometry, quality, post }) => {
	quality.set({
		governor: false,
		aoScale: 0.5,
		bounceRays: BOUNCE ? 8 : 0,
		contactShadowSteps: SUN ? 8 : 0,
	});
	applySketchSwitches(import.meta.url, quality);
	if (AO) post.set({ ao: { radius: 0.8, scale: 2 } });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			position: [0, 2.6, 4.2],
			target: [0, 0.4, 0.4],
			near: 0.1,
			far: Number(params.get('far') ?? 100),
		}),
	);
	if (SUN)
		scene.createDirectionalLight({
			direction: [-0.6, -1, -0.8],
			intensity: 3,
			castShadows: true,
			shadow: { contactDistance: 0.3 },
		});
	else scene.createAmbientLight({ intensity: 1 });
	const box = (color: string, size: readonly number[], position: [number, number, number]) => {
		const [width, height, depth] = size as [number, number, number];
		scene.createMesh({
			mesh: geometry.box({ width, height, depth }),
			material: materials.standard({ color, roughness: 1, metalness: 0 }),
			position,
			castShadows: SUN,
			receiveShadows: SUN,
		});
	};
	box('#c0c0c0', [30, 0.2, 30], [0, -0.1, 0]);
	if (BOUNCE) {
		// Lit walls around the capsule, so the bounce light they send shows on the floor.
		box('#c06040', [4.4, 4, 0.2], [0, 2, -1]);
		box('#3d9a4a', [0.2, 4, 4], [-2, 2, 0]);
		box('#c8b060', [0.2, 4, 4], [2, 2, 0]);
	}
	if (params.has('wall')) box('#c06040', [6, 4, 0.2], [0, 2, 1]);
	if (OBJECTS || SUN) box('#a08070', [0.3, 0.08, 0.3], [0, 0.04, 0]);
	if (OBJECTS)
		scene.createMesh({
			mesh: geometry.box({ width: 1, height: 1, depth: 0.05 }),
			material: materials.standard({ color: '#e8554e', opacity: 0.55, alphaMode: 'blend' }),
			position: [-1.2, 1.2, 2.8],
		});
	if (params.has('capsules'))
		scene.setCapsuleShadows([0, BOTTOM, NEAR, 0, BOTTOM + 1.05, NEAR, RADIUS]);
});
