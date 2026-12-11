// A detailed floor and a row of thin pickets for the temporal resolve's motion test. The camera
// yaws by a fixed step for a set of sketch frames, then holds, so every run draws the same move.
// The floor carries a one-texel checker at a grazing angle, which shimmers without the resolve.
// ?taa=0 starts the resolve off, and ?still=1 keeps the camera still so its history can converge.
// ?pitch=1 tilts the camera by each drag step in place of turning it, so the floor moves down the
// image. The page compares frames of play, so the sketch holds one render scale with the
// frame-budget governor off: a governor step on a slow frame would change what the resolve's
// history holds. ?scale= sets that scale, 1 unless it is given.
import { defineSketch, type MeshArrays } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const STILL = params.has('still');
const ON = params.get('taa') !== '0';
const PITCH = params.has('pitch');
const SCALE = Number(params.get('scale') ?? 1);

/** Radians of yaw per drag step: about a fifth of a pixel at the canvas, so fine detail shimmers. */
const STEP = 0.002;

/** A floor square of side 120, with the stone repeated across it. */
function floor(): MeshArrays {
	const half = 60;
	const repeat = 800;
	return {
		positions: [-half, 0, -half, half, 0, -half, half, 0, half, -half, 0, half],
		normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
		uvs: [0, 0, repeat, 0, repeat, repeat, 0, repeat],
		indices: [0, 2, 1, 0, 3, 2],
	};
}

/** A stone of several octaves of value noise, whose bumps shimmer under a slow drag. */
function stone(): Uint8Array {
	const size = 128;
	const data = new Uint8Array(size * size * 4);
	const hash = (x: number, y: number): number => {
		let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
		h = Math.imul(h ^ (h >>> 13), 1274126177);
		return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
	};
	const smooth = (t: number): number => t * t * (3 - 2 * t);
	const noise = (x: number, y: number, period: number): number => {
		const [gx, gy] = [x / period, y / period];
		const [x0, y0] = [Math.floor(gx), Math.floor(gy)];
		const [fx, fy] = [smooth(gx - x0), smooth(gy - y0)];
		const [a, b] = [hash(x0, y0), hash(x0 + 1, y0)];
		const [c, d] = [hash(x0, y0 + 1), hash(x0 + 1, y0 + 1)];
		return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
	};
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const value = 0.5 * noise(x, y, 32) + 0.3 * noise(x, y, 11) + 0.2 * noise(x, y, 4);
			const tone = Math.round(90 + 120 * value);
			const at = 4 * (y * size + x);
			data[at] = tone;
			data[at + 1] = tone;
			data[at + 2] = tone;
			data[at + 3] = 255;
		}
	return data;
}

export default defineSketch((context) => {
	const { scene, materials, geometry, textures, post, time, page, quality } = context;
	quality.set({ minRenderScale: SCALE, maxRenderScale: SCALE, governor: false });
	post.set({ toneMapping: 'none' });
	scene.setBackground('#0a0c10');
	const camera = scene.createPerspectiveCamera({
		fov: 55,
		near: 0.1,
		far: 60,
		position: [0, 1.2, 3],
	});
	camera.setRotationEuler(-0.45, 0, 0);
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-1, -3, -2], color: '#ffffff', intensity: 4 });
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.25 });

	const stoneMap = textures.fromData({
		width: 128,
		height: 128,
		data: stone(),
		wrap: 'repeat',
		filter: 'nearest',
		mipmaps: false,
	});
	scene.createMesh({
		mesh: geometry.fromArrays(floor()),
		material: materials.standard({ map: stoneMap }),
	});
	// Thin pickets across the floor, which are thinner than a pixel in the distance.
	const pickets = scene.createInstances(
		geometry.box({ width: 0.02, height: 0.7, depth: 0.02 }),
		80,
		{
			material: materials.standard({ color: '#c8c8c8', roughness: 0.5 }),
		},
	);
	for (let k = 0; k < 80; k++) pickets.positions.set([-3.5 + k * 0.09, 0.35, -5], k * 3);

	// The page pins each drag step: it sets the camera, then captures the next published frame. A
	// slow software GPU then cannot skip steps between captures, so every pair is one step apart.
	const place = (step: number) => {
		const turn = STILL ? 0 : step * STEP;
		camera.setRotationEuler(-0.45 + (PITCH ? turn : 0), PITCH ? 0 : turn, 0);
	};
	place(0);
	page.onMessage((type, data) => {
		if (type !== 'step') return;
		place(Number(data));
		page.post('applied', Number(data));
	});
	const on = ON;
	post.set({ taa: on ? { feedback: 0.98 } : false });
	return {
		onUpdate() {
			page.post('frame', time.frame);
		},
	};
});
