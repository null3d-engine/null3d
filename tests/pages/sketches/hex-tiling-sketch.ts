// A tiled stone wall for the hex-tiling image test: periodic color, normal, roughness and
// occlusion maps on a large plane. ?hex=off reads each map once; the default reads each through
// three hex-tiled copies. ?strength= and ?scale= pass the hex-tiling settings. ?maps= picks a map
// set: all (default), color, normal, roughness, ao, anisotropy, bump, displacement,
// displacement-normal, displacement-normal-parallax or light. The bump, displacement and light
// sets pair a color map with a map that stays on the mesh's grid, so hex tiling is ignored for
// them, with or without a normal map beside a displacement map and with or without parallax.
import { defineSketch, type HexTiling } from '@null3d/engine';
import { HEX_SIZE, hexMapData } from './hex-tiling-maps.ts';

const params = new URL(import.meta.url).searchParams;
const MAPS = params.get('maps') ?? 'all';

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
	scene.createAmbientLight({ color: '#9fb4d6', intensity: MAPS === 'ao' ? 1.4 : 0.35 });

	const look = { width: HEX_SIZE, height: HEX_SIZE, mipmaps: true, wrap: 'repeat' } as const;
	const map = textures.fromData({ ...look, data: hexMapData('color'), colorSpace: 'srgb' });
	const normalMap = textures.fromData({
		...look,
		data: hexMapData('normal'),
		colorSpace: 'linear',
	});
	const metalnessRoughnessMap = textures.fromData({
		...look,
		data: hexMapData('finish'),
		colorSpace: 'linear',
	});
	const aoMap = textures.fromData({ ...look, data: hexMapData('occlusion'), colorSpace: 'linear' });
	const anisotropyMap = textures.fromData({
		...look,
		data: hexMapData('anisotropy'),
		colorSpace: 'linear',
	});
	const lightMap = textures.fromData({ ...look, data: hexMapData('color'), colorSpace: 'srgb' });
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
	const common = {
		uvTransform: { repeat: [4, 4] },
		hexTiling,
	} as const;
	const material =
		MAPS === 'anisotropy'
			? materials.standard({
					...common,
					anisotropy: 1,
					anisotropyMap,
					color: '#bfc4cc',
					metalness: 0.85,
					roughness: 0.3,
				})
			: materials.standard({
					...common,
					...(MAPS === 'all' || MAPS === 'color' ? { map } : {}),
					...(MAPS === 'all' || MAPS === 'normal' ? { normalMap } : {}),
					...(MAPS === 'all' || MAPS === 'roughness'
						? { metalnessRoughnessMap, metalness: 1, roughness: 1 }
						: {}),
					...(MAPS === 'all' || MAPS === 'ao' ? { aoMap } : {}),
					...(MAPS === 'all' ? { normalScale: [1.2, 1.2], roughness: 0.9, metalness: 0.2 } : {}),
					...(MAPS === 'bump' ? { map, bumpMap: normalMap, bumpScale: 1.5 } : {}),
					...(MAPS === 'displacement'
						? { map, displacementMap: normalMap, displacementScale: 0.15, parallax: true }
						: {}),
					...(MAPS === 'displacement-normal'
						? { map, normalMap, displacementMap: normalMap, displacementScale: 0.15 }
						: {}),
					...(MAPS === 'displacement-normal-parallax'
						? {
								map,
								normalMap,
								displacementMap: normalMap,
								displacementScale: 0.15,
								parallax: true,
							}
						: {}),
					...(MAPS === 'light' ? { map, lightMap } : {}),
				});
	scene.createMesh({ mesh: geometry.plane({ width: 10, height: 10 }), material });
	// A small lit sphere beside the wall shows the normal map's relief with the tiling.
	const sphere = geometry.sphere({ radius: 0.8, widthSegments: 64, heightSegments: 32 });
	scene.createMesh({ mesh: sphere, material, position: [3.1, 1.4, 1.4] });
});
