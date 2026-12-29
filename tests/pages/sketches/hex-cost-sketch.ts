// The hex-tiling cost's wall: one standard material fills the view. With ?maps=four (the default)
// it carries color, normal, metalness-roughness and occlusion maps; ?maps=anisotropy carries one
// anisotropy map. The page sends 'hex' and 'hex-off' to turn hex tiling on and off on that same
// material. ?scale= draws at that render scale, and ?fixed holds it with the governor off.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const SCALE = params.get('scale');
const FIXED = params.get('fixed') === '1';
const MAPS = params.get('maps') ?? 'four';
const SIZE = 64;
const TAU = Math.PI * 2;

function tileData(field: 0 | 1 | 2 | 3 | 4): Uint8Array {
	const data = new Uint8Array(SIZE * SIZE * 4);
	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const u = (x + 0.5) / SIZE;
			const v = (y + 0.5) / SIZE;
			const light =
				0.5 +
				0.22 * Math.sin(TAU * u + 0.7) +
				0.18 * Math.cos(TAU * 2 * v - 0.4) +
				0.1 * Math.sin(TAU * (3 * u + v));
			const mottle = 0.5 + 0.5 * Math.sin(TAU * (5 * u + 3 * v) + 1.3);
			let r = 0.5,
				g = 0.5,
				b = 0.5;
			if (field === 0) {
				r = Math.round(255 * Math.min(1, Math.max(0, light * 1.05)));
				g = Math.round(255 * Math.min(1, Math.max(0, light * 0.9)));
				b = Math.round(255 * Math.min(1, Math.max(0, light * 0.72)));
			} else if (field === 1) {
				const hx = 0.4 * Math.cos(TAU * u) + 0.22 * Math.cos(TAU * (3 * u + 2 * v));
				const hy = 0.3 * Math.sin(TAU * 2 * v) + 0.16 * Math.cos(TAU * (2 * u - 3 * v));
				const len = Math.hypot(hx, hy, 1);
				r = Math.round(((-hx / len) * 0.5 + 0.5) * 255);
				g = Math.round(((-hy / len) * 0.5 + 0.5) * 255);
				b = Math.round(((1 / len) * 0.5 + 0.5) * 255);
			} else if (field === 2) {
				r = 200;
				g = Math.round(255 * (0.5 + 0.3 * mottle));
				b = 20;
			} else if (field === 3) {
				r = g = b = Math.round(255 * (0.65 + 0.3 * (light * 0.5 + 0.5)));
			} else {
				r = 255;
				g = 128;
				b = 255;
			}
			const at = (y * SIZE + x) * 4;
			data[at] = r;
			data[at + 1] = g;
			data[at + 2] = b;
			data[at + 3] = 255;
		}
	}
	return data;
}

export default defineSketch(({ scene, materials, geometry, textures, quality, page }) => {
	if (SCALE !== null) {
		const scale = Number(SCALE);
		quality.set({
			minRenderScale: FIXED ? scale : Math.min(scale, 0.5),
			maxRenderScale: scale,
			governor: !FIXED,
		});
	}
	quality.set({ aoScale: 0, bounceRays: 0 });
	scene.setBackground('#0e1116');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 45,
			near: 0.1,
			far: 50,
			position: [0, 0, 4],
			target: [0, 0, 0],
		}),
	);
	scene.createDirectionalLight({ direction: [-0.5, -0.7, -1], color: '#fff4e6', intensity: 2.4 });
	scene.createAmbientLight({ color: '#9fb4d6', intensity: 0.35 });
	const look = { width: SIZE, height: SIZE, mipmaps: true, wrap: 'repeat' } as const;
	const map = textures.fromData({ ...look, data: tileData(0), colorSpace: 'srgb' });
	const normalMap = textures.fromData({ ...look, data: tileData(1), colorSpace: 'linear' });
	const metalnessRoughnessMap = textures.fromData({
		...look,
		data: tileData(2),
		colorSpace: 'linear',
	});
	const aoMap = textures.fromData({ ...look, data: tileData(3), colorSpace: 'linear' });
	const anisotropyMap = textures.fromData({
		...look,
		data: tileData(4),
		colorSpace: 'linear',
	});
	const material =
		MAPS === 'anisotropy'
			? materials.standard({
					anisotropy: 1,
					anisotropyMap,
					color: '#bfc4cc',
					metalness: 0.85,
					roughness: 0.3,
					uvTransform: { repeat: [8, 8] },
					hexTiling: false,
				})
			: materials.standard({
					map,
					normalMap,
					metalnessRoughnessMap,
					aoMap,
					normalScale: [1.2, 1.2],
					roughness: 0.9,
					metalness: 0.2,
					uvTransform: { repeat: [8, 8] },
					hexTiling: false,
				});
	scene.createMesh({ mesh: geometry.plane({ width: 10, height: 6 }), material });
	page.onMessage((message) => {
		if (message === 'hex') material.set({ hexTiling: true });
		if (message === 'hex-off') material.set({ hexTiling: false });
	});
});
