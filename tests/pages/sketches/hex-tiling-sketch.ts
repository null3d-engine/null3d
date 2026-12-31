// A tiled stone wall for the hex-tiling image tests: periodic color, normal, roughness and
// occlusion maps on a large plane. ?hex=off reads each map once; the default reads each through
// three hex-tiled copies. ?strength= and ?scale= pass the hex-tiling settings. ?maps= picks a map
// set: all (default), normal, roughness, ao or anisotropy. ?maps=fixed draws the materials that
// ignore hex tiling side by side: a color map with a bump map, with a displacement map drawn as
// relief, with a displacement map beside a normal map, without relief and with it, and with a light
// map. The last one is a card that the color map's alpha cuts, in front of a wall that takes its
// shadow.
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
		castShadows: MAPS === 'fixed',
		shadow: { distance: 12 },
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
	// The occlusion test darkens the cracks so the shade that the map gives direct light shows the
	// turn, where the shared map's narrow range sits near the top of the shade ramp.
	const aoMap = textures.fromData({
		...look,
		data: hexMapData('occlusion', MAPS === 'ao'),
		colorSpace: 'linear',
	});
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
	if (MAPS === 'fixed') {
		const plane = geometry.plane({ width: 2.7, height: 2.3 });
		const displaced = { displacementMap: normalMap, displacementScale: 0.15 };
		const sets = [
			{ map, bumpMap: normalMap, bumpScale: 1.5 },
			{ map, ...displaced, parallax: true },
			{ map, normalMap, ...displaced },
			{ map, normalMap, ...displaced, parallax: true },
			{ map, lightMap },
		];
		const place = (at: number): [number, number] => [
			((at % 3) - 1) * 2.8,
			1.2 - Math.floor(at / 3) * 2.4,
		];
		for (const [at, maps] of sets.entries())
			scene.createMesh({
				mesh: plane,
				material: materials.standard({ ...common, ...maps }),
				position: [...place(at), 0],
				receiveShadows: true,
			});
		const [x, y] = place(sets.length);
		const cut = textures.fromData({ ...look, data: hexMapData('cut'), colorSpace: 'srgb' });
		scene.createMesh({
			mesh: plane,
			material: materials.standard({ color: '#a8a8a8' }),
			position: [x, y, 0],
			receiveShadows: true,
		});
		// The card draws both faces, so the light finds it from either side.
		scene.createMesh({
			mesh: geometry.plane({ width: 1.3, height: 1.3 }),
			material: materials.standard({
				...common,
				uvTransform: { repeat: [2, 2] },
				map: cut,
				alphaMode: 'mask',
				doubleSided: true,
			}),
			position: [x + 0.4, y + 0.4, 0.6],
			castShadows: true,
			receiveShadows: false,
		});
		return;
	}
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
					...(MAPS === 'all' ? { map } : {}),
					...(MAPS === 'all' || MAPS === 'normal' ? { normalMap } : {}),
					...(MAPS === 'all' || MAPS === 'roughness'
						? { metalnessRoughnessMap, metalness: 1, roughness: 1 }
						: {}),
					...(MAPS === 'all' || MAPS === 'ao' ? { aoMap } : {}),
					// The cracks also darken the sun's light, so the occlusion map's turn shows.
					...(MAPS === 'ao' ? { aoMapDirectIntensity: 1 } : {}),
					...(MAPS === 'all' ? { normalScale: [1.2, 1.2], roughness: 0.9, metalness: 0.2 } : {}),
				});
	scene.createMesh({ mesh: geometry.plane({ width: 10, height: 10 }), material });
	// A small lit sphere beside the wall shows the normal map's relief with the tiling.
	const sphere = geometry.sphere({ radius: 0.8, widthSegments: 64, heightSegments: 32 });
	scene.createMesh({ mesh: sphere, material, position: [3.1, 1.4, 1.4] });
});
