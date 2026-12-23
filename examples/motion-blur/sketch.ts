// Motion blur: a chair swing turns at a fair at dusk. Its rim bulbs draw arcs of light, the riders'
// seats streak past, and the ticket booth and the posts in front stay sharp, because each surface
// blurs along its own movement. The shutter is a time and no share of the frame, so a streak keeps
// its length at every frame rate. The choice sets how long the shutter stays open. The blur stays
// off for a visitor who asks for less motion, until they choose a shutter.
import { defineSketch, type MeshOptions, type Vec3 } from '@null3d/engine';
import { interact } from '../lib/interact';

/** The shutter times that the page offers, in sixtieths of a second. */
const SHUTTERS: Record<string, number> = { Off: 0, '1/120 s': 0.5, '1/60 s': 1, '1/30 s': 2 };
/** The ride's turn in radians per second, its seats, and the bulbs on its rim. */
const [TURN, SEATS, BULBS] = [1.9, 14, 42];
const SUBJECT = [0, 2.5, 0] as const;

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials, post, time, page, preferences } = ctx;
	// The sun has just reached the horizon behind the ride, so the sky glows and the lamps still show.
	scene.setBackground({ atmosphere: { sunPosition: [0.35, 0.03, -1], cloudCoverage: 0.3 } });
	scene.setEnvironment(await assets.skyEnvironment());
	scene.createDirectionalLight({ direction: [-0.35, -0.25, 1], color: '#ff9a5c', intensity: 1.6 });
	const shutter = (open: number) =>
		post.set({ motionBlur: open > 0 && { shutter: open, maxBlur: 0.12 } });
	post.set({
		bloom: { intensity: 0.22, threshold: 1 },
		ao: { radius: 0.4 },
		vignette: {},
		exposure: 1.6,
	});
	const follow = () => shutter(preferences.reducedMotion ? 0 : 1);
	follow();
	const stopFollowing = preferences.onChange(follow);
	page.onMessage((name, value) => {
		if (name !== 'shutter') return;
		stopFollowing();
		shutter(SHUTTERS[String(value)] ?? 1);
	});
	const camera = scene.createPerspectiveCamera({ fov: 42, position: [0, 1.7, 11.5] });
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, { target: SUBJECT });

	const paint = (color: string, roughness = 0.6) => materials.standard({ color, roughness });
	const glow = (emissive: string, emissiveIntensity: number) =>
		materials.standard({ color: '#000000', emissive, emissiveIntensity });
	const [cream, red, steel] = [paint('#efe2c4'), paint('#b3262b', 0.45), paint('#8a93a6', 0.3)];
	const [warm, pink, cyan] = [glow('#ffb765', 9), glow('#ff4f8f', 9), glow('#4fd8ff', 7)];
	const box = geometry.box();
	const drum = geometry.cylinder({ radialSegments: 48 });
	const cone = geometry.cylinder({ radiusTop: 0.12, radialSegments: 28 });
	const ball = geometry.sphere({ radius: 1, widthSegments: 16, heightSegments: 10 });
	const part = (material: MeshOptions['material'], position: Vec3, scale: Vec3, more = {}) =>
		scene.createMesh({ mesh: box, material, position, scale, ...more });

	// The fairground: open ground to the horizon, a floor of worn boards, and a ring of stalls whose
	// lamps light it.
	part(paint('#4d463c', 0.8), [0, -0.3, -60], [400, 0.2, 160]);
	for (let k = 0; k < 40; k++) {
		const shade = ['#4a3d38', '#43372f', '#524439'][(k * 7) % 3];
		part(paint(shade, 0.55), [0, -0.05, 10 - k * 0.62], [46, 0.1, 0.62]);
	}
	const awnings = ['#b3262b', '#1f6f78', '#c98a2b', '#5b3f8c'].map((color) => paint(color));
	for (let k = 0; k < 9; k++) {
		const [x, z] = [(k - 4) * 4.1, -8.6 - 1.2 * Math.cos((k - 4) * 0.7)];
		part(paint('#3a2c2a'), [x, 0.55, z], [3, 1.1, 1.4]);
		for (let s = 0; s < 6; s++) {
			const cloth = s % 2 ? cream : awnings[k % awnings.length];
			part(cloth, [x - 1.375 + s * 0.55, 2.35, z + 0.35], [0.55, 0.06, 2], {
				rotation: tilt(0.32),
			});
		}
		part(steel, [x - 1.55, 1.2, z + 1.1], [0.06, 2.4, 0.06]);
		for (let b = 0; b < 5; b++) {
			const bulb = { mesh: ball, castShadows: false };
			part(warm, [x - 1.4 + b * 0.7, 1.98, z + 1.28], [0.055, 0.055, 0.055], bulb);
		}
		if (k % 2 === 0)
			scene.createPointLight({
				position: [x, 1.7, z + 1.8],
				color: '#ffb765',
				intensity: 14,
				range: 7,
			});
	}

	// The ride: a striped mast that stands still, and a crown that turns with the chairs under it.
	part(red, [0, 0.2, 0], [1.5, 0.4, 1.5], { mesh: drum });
	for (let k = 0; k < 8; k++)
		part(k % 2 ? cream : red, [0, 0.65 + k * 0.5, 0], [0.34, 0.5, 0.34], { mesh: drum });
	const crown = scene.createGroup({ position: [0, 4.6, 0], dynamic: true });
	part(red, [0, 0.62, 0], [2.7, 1, 2.7], { mesh: cone, parent: crown });
	part(cream, [0, 0.02, 0], [2.75, 0.22, 2.75], { mesh: drum, parent: crown });
	for (let k = 0; k < BULBS; k++) {
		const turn = (k / BULBS) * 2 * Math.PI;
		const at = [Math.sin(turn) * 2.8, 0.02, Math.cos(turn) * 2.8] as const;
		const bulb = { mesh: ball, parent: crown, castShadows: false };
		part(k % 3 === 0 ? pink : k % 3 === 1 ? warm : cyan, at, [0.05, 0.05, 0.05], bulb);
	}
	const coats = ['#d9563f', '#e0b23c', '#3f9fb0', '#7d5bb5', '#d8d2c4'].map((c) => paint(c));
	for (let k = 0; k < SEATS; k++) {
		const turn = (k / SEATS) * 2 * Math.PI;
		const spoke = scene.createGroup({ parent: crown, rotation: spin(turn) });
		// The chair hangs from the crown's rim and swings out with the speed of the turn.
		const chair = scene.createGroup({
			parent: spoke,
			position: [0, 0, 2.45],
			rotation: tilt(-0.62),
		});
		const on = { parent: chair };
		for (const x of [-0.2, 0.2]) part(steel, [x, -1.1, 0], [0.018, 2.2, 0.018], on);
		part(red, [0, -2.2, 0], [0.5, 0.06, 0.42], on);
		part(red, [0, -1.98, -0.2], [0.5, 0.42, 0.05], on);
		const coat = coats[k % coats.length];
		part(coat, [0, -1.88, 0], [0.17, 0.3, 0.14], { mesh: ball, ...on });
		part(paint('#d9a07c'), [0, -1.5, 0], [0.11, 0.13, 0.11], { mesh: ball, ...on });
		for (const x of [-0.08, 0.08]) part(paint('#2d3550'), [x, -2.32, 0.22], [0.09, 0.32, 0.1], on);
	}
	scene.createPointLight({ position: [0, 4, 0], color: '#ffc27a', intensity: 40, range: 11 });

	// In front, standing still: a ticket booth and two lamp posts with a chain between them.
	part(red, [-4.1, 0.6, 5.2], [1.3, 1.2, 1]);
	part(cream, [-4.1, 2.25, 5.2], [1.5, 0.35, 1.2]);
	part(warm, [-4.1, 2.25, 5.81], [1.1, 0.16, 0.02]);
	for (const x of [-4.68, -3.52]) part(cream, [x, 1.6, 5.62], [0.09, 1, 0.09]);
	for (const x of [1.5, 4.4]) {
		part(steel, [x, 1.15, 6], [0.05, 2.3, 0.05], { mesh: drum });
		part(warm, [x, 2.4, 6], [0.12, 0.12, 0.12], { mesh: ball });
	}
	scene.createPointLight({ position: [-1.8, 3, 7.2], color: '#ffd09a', intensity: 60, range: 14 });

	return {
		onUpdate(dt) {
			crown.setRotationEuler(0, time.now * TURN, 0);
			if (!view.userCamera) {
				const sway = 0.16 * Math.sin(time.now * 0.22);
				camera.setPosition(Math.sin(sway) * 11.5, 1.7, Math.cos(sway) * 11.5);
				camera.lookAt(SUBJECT[0], SUBJECT[1], SUBJECT[2]);
			}
			view.update(dt);
		},
	};
});

/** A turn of `angle` radians about the x axis, as a quaternion. */
function tilt(angle: number) {
	return [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)] as const;
}

/** A turn of `angle` radians about the y axis, as a quaternion. */
function spin(angle: number) {
	return [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)] as const;
}
