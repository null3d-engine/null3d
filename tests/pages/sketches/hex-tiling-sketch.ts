// A tiled stone wall for the hex-tiling image test: a periodic colour, normal, roughness and
// occlusion tile, repeated over a large plane. ?hex=off reads each map once; the default reads
// each through three hex-tiled copies. ?strength= and ?scale= pass the hex-tiling settings.
import { defineSketch, type HexTiling } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const SIZE = 64;
const TAU = Math.PI * 2;

/** A periodic height at (u, v), for the normal and occlusion maps' detail. */
function height(u: number, v: number): number {
	return (
		0.34 * Math.sin(TAU * (u + 0.25 * Math.sin(TAU * v))) +
		0.22 * Math.cos(TAU * (2 * v - 0.2 * u)) +
		0.16 * Math.sin(TAU * (3 * u + 2 * v)) +
		0.12 * Math.cos(TAU * (2 * u - 3 * v))
	);
}

/** The four texels at (x, y) of the tile, in the maps' own units. */
function texels(x: number, y: number): readonly [number[], number[], number[], number[]] {
	const u = (x + 0.5) / SIZE;
	const v = (y + 0.5) / SIZE;
	// Broad light and dark bands with finer mottling, all periodic over the tile.
	const light =
		0.5 +
		0.22 * Math.sin(TAU * u + 0.7) +
		0.18 * Math.cos(TAU * 2 * v - 0.4) +
		0.1 * Math.sin(TAU * (3 * u + v));
	const mottle = 0.5 + 0.5 * Math.sin(TAU * (5 * u + 3 * v) + 1.3);
	const warm = 0.5 + 0.5 * Math.cos(TAU * (u - 2 * v) + 0.2);
	const r = Math.round(255 * Math.min(1, Math.max(0, light * (0.72 + 0.18 * warm))));
	const g = Math.round(255 * Math.min(1, Math.max(0, light * (0.64 + 0.12 * mottle))));
	const b = Math.round(255 * Math.min(1, Math.max(0, light * (0.48 + 0.2 * warm))));
	// A single bright fleck in each tile, so a repeating tile is easy to spot.
	const fleck = Math.hypot((u - 0.22) * 1.0, (v - 0.3) * 1.0) < 0.045 ? 1 : 0;
	const color = [
		Math.min(255, r + 150 * fleck),
		Math.min(255, g + 130 * fleck),
		Math.min(255, b + 90 * fleck),
		255,
	];

	const du = 0.002;
	const dv = 0.002;
	const hx = (height(u + du, v) - height(u - du, v)) / (2 * du);
	const hy = (height(u, v + dv) - height(u, v - dv)) / (2 * dv);
	const len = Math.hypot(hx, hy, 1);
	// Tangent-space normal, with +u along red and +v along green, as the engine reads it.
	const normal = [
		Math.round(((-hx / len) * 0.5 + 0.5) * 255),
		Math.round(((-hy / len) * 0.5 + 0.5) * 255),
		Math.round(((1 / len) * 0.5 + 0.5) * 255),
		255,
	];
	const roughness = Math.round(255 * (0.55 + 0.3 * mottle));
	const metal = Math.round(255 * (0.02 + 0.1 * fleck));
	const finish = [Math.round(255 * (0.75 + 0.2 * light)), roughness, metal, 255];
	const ao = Math.round(255 * (0.65 + 0.3 * (height(u, v) * 0.5 + 0.5)));
	const occlusion = [ao, ao, ao, 255];
	return [color, normal, finish, occlusion];
}

function tileData(field: 0 | 1 | 2 | 3): Uint8Array {
	const data = new Uint8Array(SIZE * SIZE * 4);
	for (let y = 0; y < SIZE; y++)
		for (let x = 0; x < SIZE; x++) data.set(texels(x, y)[field], (y * SIZE + x) * 4);
	return data;
}

export default defineSketch(({ scene, materials, geometry, textures }) => {
	scene.setBackground('#20242c');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			near: 0.1,
			far: 50,
			position: [0, 0, 7],
			target: [0, 0, 0],
		}),
	);
	scene.createDirectionalLight({
		direction: [-0.45, -0.6, -0.75],
		color: '#fff4e6',
		intensity: 2.4,
	});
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
	const off = params.get('hex') === 'off';
	const strength = params.get('strength');
	const scale = params.get('scale');
	const hexTiling: boolean | HexTiling = off
		? false
		: strength !== null || scale !== null
			? {
					...(strength !== null ? { strength: Number(strength) } : {}),
					...(scale !== null ? { scale: Number(scale) } : {}),
				}
			: true;
	const material = materials.standard({
		map,
		normalMap,
		metalnessRoughnessMap,
		aoMap,
		normalScale: [1.2, 1.2],
		roughness: 0.9,
		metalness: 0.2,
		uvTransform: { repeat: [4, 4] },
		hexTiling,
	});
	const plane = geometry.plane({ width: 10, height: 10 });
	scene.createMesh({ mesh: plane, material });
	// A small lit sphere beside the wall shows the normal map's relief with the tiling.
	const sphere = geometry.sphere({ radius: 0.8, widthSegments: 64, heightSegments: 32 });
	scene.createMesh({ mesh: sphere, material, position: [3.1, 1.4, 1.4] });
});
