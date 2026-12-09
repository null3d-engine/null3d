// One sphere and a floor lit by a light probe grid alone: no environment, no lights, so the grid
// is the only light that the surfaces receive. The material names one of the standard material's
// features that the plain surface has not: a clear coat and a sheen, transmission, a bump map, or a
// parallax displacement map. An optional rectangle light stands 100 m away with a range of 0.1 m,
// far from every surface, so it lights nothing. The page captures the frame of each case and reads
// the grid's light from it.
import { defineSketch, LightProbeGridData } from '@null3d/engine';

/** The case that the page asks for. */
export interface GridLightBugData {
	/** The sphere's material: the plain surface, or one feature above it. */
	material: 'plain' | 'coat' | 'glass' | 'bump' | 'parallax';
	/** True sets the grid; false leaves the scene with no light at all. */
	grid: boolean;
	/** True adds the far rectangle light that reaches nothing. */
	area: boolean;
}

/** The grid's probes along each axis. */
const COUNTS: [number, number, number] = [2, 2, 2];
/** The grid's corner of least x, y and z. */
const ORIGIN: [number, number, number] = [-5, 0, -3];
/** The distance between probes along each axis. */
const SPACING: [number, number, number] = [10, 4, 6];

/** A height texture for the bump and parallax maps: a soft grid of ridges. */
function heights(): Uint8Array {
	const size = 32;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const at = (y * size + x) * 4;
			const ridge =
				128 + 100 * Math.sin((x / size) * Math.PI * 4) * Math.sin((y / size) * Math.PI * 4);
			data[at] = ridge;
			data[at + 1] = ridge;
			data[at + 2] = ridge;
			data[at + 3] = 255;
		}
	return data;
}

export default defineSketch<GridLightBugData>(
	({ scene, materials, geometry, textures, quality, data, page }) => {
		// The page compares its own frames, so the frame-budget governor must not change the render
		// scale between two of them. On a slow software GPU it steps the scale down and back, and
		// each step moves the lit edges of the sphere and the floor.
		quality.set({ governor: false });
		const chosen = data?.material ?? 'plain';
		const grid = data?.grid !== false;
		const area = data?.area === true;
		scene.setBackground('#000000');
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				fov: 45,
				position: [0, 1.9, 5.2],
				target: [0, 0.9, 0],
				near: 0.1,
				far: 100,
			}),
		);
		const plain = materials.standard({ color: '#c8c8c8', roughness: 0.75 });
		const height = textures.fromData({
			width: 32,
			height: 32,
			data: heights(),
			mipmaps: true,
			wrap: 'repeat',
			colorSpace: 'linear',
		});
		const material =
			chosen === 'coat'
				? materials.standard({
						color: '#c8c8c8',
						roughness: 0.5,
						clearcoat: 1,
						sheenColor: '#ffffff',
					})
				: chosen === 'glass'
					? materials.standard({
							color: '#c8c8c8',
							roughness: 0.2,
							transmission: 0.9,
							thickness: 0.5,
						})
					: chosen === 'bump'
						? materials.standard({
								color: '#c8c8c8',
								roughness: 0.6,
								bumpMap: height,
								bumpScale: 0.08,
							})
						: chosen === 'parallax'
							? materials.standard({
									color: '#c8c8c8',
									roughness: 0.6,
									displacementMap: height,
									displacementScale: 0.08,
									parallax: true,
								})
							: plain;
		// The floor takes the same material as the sphere, so a material that loses the grid's
		// light leaves the whole frame dark and the page cannot mistake the floor's light for it.
		scene.createMesh({
			mesh: geometry.box({ width: 10, height: 0.2, depth: 6 }),
			material,
			position: [0, -0.1, 0],
		});
		scene.createMesh({
			mesh: geometry.sphere({ radius: 0.75, widthSegments: 64, heightSegments: 48 }),
			material,
			position: [0, 0.75, 0],
		});
		if (grid) {
			// A constant probe light: every probe sends the same neutral bounce, so the grid's light
			// does not vary across the scene and the difference between frames is the grid alone.
			const coefficients = new Float32Array(COUNTS[0] * COUNTS[1] * COUNTS[2] * 12);
			for (let probe = 0; probe < coefficients.length / 12; probe++) {
				coefficients[probe * 12] = 3;
				coefficients[probe * 12 + 1] = 3;
				coefficients[probe * 12 + 2] = 3;
			}
			const probes = COUNTS[0] * COUNTS[1] * COUNTS[2];
			const held = new LightProbeGridData(
				new Float32Array(ORIGIN),
				new Float32Array(SPACING),
				COUNTS,
				coefficients,
				new Float32Array(probes).fill(1),
				new Float32Array(probes),
			);
			scene.setLightProbeGrid({
				texture: held.toTexture(textures),
				origin: ORIGIN,
				spacing: SPACING,
				counts: COUNTS,
			});
		}
		if (area)
			scene.createRectAreaLight({
				position: [0, 0, -100],
				range: 0.1,
				intensity: 1,
				width: 0.1,
				height: 0.1,
			});
		void scene.warmUp().then(() => page.post('ready'));
	},
);
