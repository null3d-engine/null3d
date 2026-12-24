// Motion blur's scene: a red ball and a small bright lamp fly past a wall of colored columns, a bar
// turns at the right, and a still white post stands in front of them all. ?blur turns motion blur
// on, with ?shutter=, ?max= and ?samples= for its settings. With ?pan the camera turns, with ?dolly
// it drives forward, and with ?chase it follows the ball, so the ball stays sharp and the wall
// streaks. ?chase= flies both at that speed in meters per second, with the camera close to the ball.
// ?spin= makes the bar a long rotor that turns at that speed in radians per second. With ?still
// nothing moves. ?jump moves the ball to its place in the held frame alone, and
// ?cut the camera, each from far away, so neither may leave a streak; ?nudge moves the camera by a
// step too small to tell from a move, and calls post.cut(). ?swap draws the held frame with another
// camera a short step from the first. ?taa turns temporal anti-aliasing on.
// ?weapon holds a striped bar in front of a camera that slides from side to side. The bar's origin is
// at the camera's eye and sways through it by a hair, as a first-person weapon's does.
// ?inset draws a second, still camera into a corner of the canvas. ?scale= draws at that render scale, with a range that reaches down to 0.5. With ?fixed the range
// holds that scale alone, the governor is off and the motion repeats for ever, for timing.
//
// On the page's 'blur' message it turns motion blur on, waits until its pipelines are built and posts
// 'settled'. The 'blur-off' message turns it off.
//
// The module uses no type annotations: an address whose last value holds a dot, such as scale=0.5,
// makes the dev server read the module as JavaScript.
import { defineSketch } from '@null3d/engine';
import { MOTION_BLUR_SAMPLES } from '../../../bench/scenes/dof';

const params = new URL(import.meta.url).searchParams;
const on = (name = '') => params.has(name);
const number = (name = '', other = 0) => Number(params.get(name) ?? other);
const STILL = on('still');
const FIXED = on('fixed');
// The ball's speed, the camera's distance as it follows, and the bar's turning speed.
const SPEED = number('chase') || 14;
const FOLLOW_Z = number('chase') ? 3.4 : 7;
const SPIN = number('spin') || 16;
/** The striped bar's distance ahead of its origin, and its sway in meters and radians per second. */
const [WEAPON_AHEAD, SWAY, SWAY_RATE] = [0.6, 0.0002, 24];

/** Every second upright stripe of the bar, from stripe `first` on, ahead of the origin. */
function stripes(first = 0) {
	const [width, low, high] = [0.04, -0.2, -0.06];
	const positions = [];
	const normals = [];
	const indices = [];
	for (let k = first; k < 8; k += 2) {
		const left = (k - 4) * width;
		const base = positions.length / 3;
		for (const [x, y] of [
			[left, low],
			[left + width, low],
			[left + width, high],
			[left, high],
		])
			positions.push(x ?? 0, y ?? 0, -WEAPON_AHEAD);
		normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1);
		indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		indices: new Uint16Array(indices),
	};
}

export default defineSketch(({ scene, materials, geometry, post, quality, time, page }) => {
	const camera = scene.createPerspectiveCamera({
		position: [0, 1.6, 7],
		target: [0, 1.4, 0],
		fov: 45,
		near: 0.1,
		far: 80,
	});
	scene.setActiveCamera(camera);
	const beside = scene.createPerspectiveCamera({
		position: [0.4, 1.6, 7],
		target: [0.4, 1.4, 0],
		fov: 45,
		near: 0.1,
		far: 80,
	});
	if (on('swap')) scene.setActiveCamera(beside);
	if (on('inset')) scene.createView({ camera: beside, rect: [0.55, 0.05, 0.4, 0.4] });
	scene.setBackground('#26324a');
	scene.createDirectionalLight({ direction: [-0.5, -1, -0.6], color: '#fff2dd', intensity: 2.6 });
	scene.createAmbientLight({ color: '#a8bbdd', intensity: 0.7 });
	const paint = (color = '#ffffff', emissiveIntensity = 0) =>
		materials.standard({
			color,
			roughness: 0.6,
			emissive: emissiveIntensity > 0 ? color : '#000000',
			emissiveIntensity,
		});
	const box = geometry.box({});
	const [dark, pale] = [paint('#5d6470'), paint('#c9c4b8')];
	for (let x = -9; x < 9; x++)
		for (let z = -8; z < 8; z++)
			scene.createMesh({
				mesh: box,
				material: (x + z) & 1 ? pale : dark,
				position: [x + 0.5, -0.5, z + 0.5],
			});
	const colors = ['#e6b450', '#4fa3a5', '#d9d3c3', '#7a5ea8', '#3c6fb4', '#c65b3f'];
	const columns = colors.map((color) => paint(color));
	for (let k = -14; k < 14; k++)
		scene.createMesh({
			mesh: box,
			material: columns[(k + 18) % columns.length] ?? pale,
			position: [k * 0.8, 1.8, -4],
			scale: [0.5, 3.6, 0.5],
		});
	scene.createMesh({
		mesh: box,
		material: paint('#f4f2ec'),
		position: [-0.9, 1.1, 2.6],
		scale: [0.28, 2.2, 0.28],
	});
	const ball = scene.createMesh({
		mesh: geometry.sphere({ radius: 0.55 }),
		material: paint('#d8362a'),
	});
	const lamp = scene.createMesh({
		mesh: geometry.sphere({ radius: 0.05 }),
		material: paint('#ffd9a0', 60),
	});
	const bar = scene.createMesh({
		mesh: box,
		material: paint('#48c77a'),
		scale: on('spin') ? [4.4, 0.4, 0.24] : [2.2, 0.24, 0.24],
	});
	if (on('spin')) bar.setPosition(1.5, 2, 0);
	else bar.setPosition(2.9, 1.7, 0);
	// Two combs of stripes, one of each color, which fill each other's gaps.
	const weapon = !on('weapon')
		? []
		: [pale, paint('#a8322a')].map((material, k) =>
				scene.createMesh({ mesh: geometry.fromArrays(stripes(k)), material }),
			);

	const blur = { shutter: number('shutter', 0.5), maxBlur: number('max', 0.05) };
	if (on('blur')) post.set({ motionBlur: blur });
	if (on('samples')) {
		const samples = MOTION_BLUR_SAMPLES.find((count) => count === number('samples'));
		quality.set({ motionBlurSamples: samples ?? 0 });
	}
	if (on('taa')) post.set({ taa: true });
	if (on('scale')) {
		const scale = number('scale');
		quality.set({
			minRenderScale: FIXED ? scale : Math.min(scale, 0.5),
			maxRenderScale: scale,
			governor: !FIXED,
		});
	}
	page.onMessage((message) => {
		if (message === 'blur-off') post.set({ motionBlur: false });
		if (message !== 'blur') return;
		post.set({ motionBlur: blur });
		void scene.warmUp().then(() => page.post('settled'));
	});
	return {
		onUpdate() {
			// The held frame shows time 1, where each thing stands at its middle.
			const held = time.now > 0.999;
			const t = STILL ? 0 : FIXED ? 0.3 * Math.sin(time.now * 2) : time.now - 1;
			ball.setPosition(on('jump') && !held ? 4 : -0.2 + SPEED * t, 1.5, 0.4);
			lamp.setPosition(0.6 + 20 * t, 2.9 - 9 * t, 0);
			bar.setRotationEuler(0, 0, 0.5 + SPIN * t);
			if (on('pan')) camera.lookAt(9 * t, 1.4 + t, 0);
			if (on('dolly')) camera.setPosition(0, 1.6, 7 - 25 * t);
			if (on('chase')) {
				camera.setPosition(SPEED * t, 1.6, FOLLOW_Z);
				camera.lookAt(SPEED * t, 1.4, 0);
			}
			if (on('weapon')) {
				// The camera passes the middle at full speed in the held frame, and the sway passes the eye
				// halfway between that frame and the one before it.
				const x = 1.5 * Math.sin(4 * (time.now - 1));
				const sway = SWAY * Math.sin(SWAY_RATE * (time.now - 1 + 1 / 120));
				camera.setPosition(x, 1.6, 7);
				camera.lookAt(x, 1.6, 0);
				for (const comb of weapon) comb.setPosition(x + sway, 1.6, 7);
			}
			if (on('cut')) {
				camera.setPosition(held ? 0 : 6, 1.6, held ? 7 : 3);
				camera.lookAt(0, 1.4, 0);
			}
			if (on('swap') && held) scene.setActiveCamera(camera);
			if (on('nudge') && held) post.cut();
			if (on('nudge')) camera.setPosition(held ? 0 : 0.4, 1.6, 7);
		},
	};
});
