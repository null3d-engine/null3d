// Four spheres, smooth and rough, in metal and in plastic, lit by an environment alone in front of
// that environment, for the test that pixels and a file that holds them light a scene alike. The
// sketch computes a sky whose light differs on every side and whose sun passes the largest
// shared-exponent value. It makes the environment from the pixels with three and with four numbers
// each, from an OpenEXR file of them, and from the pixels mirrored left to right, which the
// comparison must tell apart. The setup does not await them, so the page's loading signals must
// wait for them. On the page's 'show' message, the sketch takes the environment that it names. Each
// frame it posts the name of the environment that the frame shows.
import { defineSketch, type Environment } from '@null3d/engine';
import { floatExr } from '../lib/float-exr';

const WIDTH = 64;
const HEIGHT = 32;

/** The sky's light, three numbers per pixel: a color on each side, a dark ground and a sun. */
function skyLight(): Float32Array {
	const light = new Float32Array(3 * WIDTH * HEIGHT);
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) {
			const around = (2 * Math.PI * (x + 0.5)) / WIDTH;
			const level = y < HEIGHT / 2 ? 1 : 0.15;
			const at = 3 * (y * WIDTH + x);
			light[at] = level * (0.5 + 0.45 * Math.sin(around));
			light[at + 1] = level * (0.4 + 0.3 * Math.cos(2 * around));
			light[at + 2] = level * (0.5 + 0.45 * Math.cos(around));
		}
	light.fill(200_000, 3 * (6 * WIDTH + 50), 3 * (6 * WIDTH + 51));
	return light;
}

/** The same image with another number of values per pixel, or mirrored left to right. */
function rearranged(light: Float32Array, stride: number, mirror: boolean): Float32Array {
	const out = new Float32Array(stride * WIDTH * HEIGHT).fill(1);
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) {
			const from = 3 * (y * WIDTH + (mirror ? WIDTH - 1 - x : x));
			out.set(light.subarray(from, from + 3), stride * (y * WIDTH + x));
		}
	return out;
}

export default defineSketch(
	({ scene, materials, geometry, assets, page, quality }) => {
		quality.set({ minRenderScale: 1 });
		scene.setActiveCamera(scene.createPerspectiveCamera({ fov: 40, position: [0, 0, 5] }));
		const mesh = geometry.sphere({ radius: 0.7, widthSegments: 48, heightSegments: 24 });
		for (const [metalness, y] of [
			[1, 0.8],
			[0, -0.8],
		] as const)
			for (const [roughness, x] of [
				[0.1, -0.9],
				[0.8, 0.9],
			] as const)
				scene.createMesh({
					mesh,
					material: materials.standard({ color: '#ffffff', metalness, roughness }),
					position: [x, y, 0],
				});

		const size = { width: WIDTH, height: HEIGHT };
		const light = skyLight();
		const file = URL.createObjectURL(new Blob([floatExr(WIDTH, HEIGHT, light)]));
		const environments = new Map<string, Environment>();
		const keep = (name: string, making: Promise<Environment>) =>
			making.then(
				(environment) => environments.set(name, environment),
				(error: Error) => page.post('refused', error.message),
			);
		void keep('pixels', assets.environmentFromData({ ...size, data: light }));
		void keep('four', assets.environmentFromData({ ...size, data: rearranged(light, 4, false) }));
		void keep(
			'mirrored',
			assets.environmentFromData({ ...size, data: rearranged(light, 3, true) }),
		);
		void keep('file', assets.loadEnvironment(file));

		let shown = '';
		page.onMessage((message, data) => {
			const environment = message === 'show' && environments.get(data as string);
			if (!environment) return;
			shown = data as string;
			scene.setEnvironment(environment, { intensity: 0.6 });
			scene.setBackground(environment, { intensity: 0.6 });
		});
		return {
			onUpdate() {
				page.post('frame', shown);
			},
		};
	},
	// The scene draws unlit until the page names an environment, so the lighting check is off.
	{ lightingCheck: 'off' },
);
