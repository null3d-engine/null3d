// A scene of the swap regression test: an unlit marker that a texture maps and that the engine's
// built-in grading table can white balance. The swap frees the table's texture with the scene, so
// the same sketch must bake another table when it draws again, and a scene that follows it must
// not keep a texture that the swap freed. Its start data turns the grade, the map, the environment
// and the light probe grid off for the scene between two graded ones, and gives that scene a color
// lookup table after a few updates, which makes the final pass build its bind group again.
import { defineSketch, LightProbeGridData } from '@null3d/engine';

interface Data {
	color?: string;
	/** False to draw with no color map. */
	map?: boolean;
	/** False to draw ungraded. */
	grade?: boolean;
	/** False to light with no built-in environment. */
	environment?: boolean;
	/** False to light with no light probe grid. */
	grid?: boolean;
	/** The update that sets an identity color lookup table, which rebuilds the final pass's group. */
	lutAfter?: number;
}

/** A table of 2 texels a side that maps each color to itself, red fastest. */
const IDENTITY_LUT = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1];

export default defineSketch<Data>(
	async ({ scene, geometry, materials, textures, assets, post, data }) => {
		const color = data?.color ?? '#808080';
		scene.setBackground('#000000');
		post.set({ toneMapping: 'none' });
		if (data?.grade !== false)
			post.set({ grading: { whiteBalance: { temperature: 8000, tint: 0 } } });
		const camera = scene.createPerspectiveCamera({
			fov: 60,
			near: 0.1,
			far: 20,
			position: [0, 0, 4],
			target: [0, 0, 0],
		});
		scene.setActiveCamera(camera);
		const map =
			data?.map === false
				? undefined
				: textures.fromData({ width: 2, height: 2, data: new Uint8Array(16).fill(255) });
		scene.createMesh({
			mesh: geometry.box({ width: 2, height: 2, depth: 0.2 }),
			material: materials.unlit({ color, map }),
			name: 'grade-marker',
		});
		if (data?.environment !== false)
			scene.setEnvironment(await assets.builtinEnvironment('room'), { intensity: 0.5 });
		if (data?.grid !== false) {
			// A grid of 2 by 2 by 2 probes that bounce no light: the scene draws the marker as it is,
			// and the frame group binds the grid's texture.
			const probes = 2 * 2 * 2;
			const grid = new LightProbeGridData(
				new Float32Array([-1, -1, -1]),
				new Float32Array([1, 1, 1]),
				[2, 2, 2],
				new Float32Array(probes * 12),
				new Float32Array(probes).fill(1),
				new Float32Array(probes).fill(1),
			);
			scene.setLightProbeGrid({
				texture: grid.toTexture(textures),
				origin: [-1, -1, -1],
				spacing: [1, 1, 1],
				counts: [2, 2, 2],
			});
		}
		const lutAfter = data?.lutAfter;
		const lut =
			lutAfter === undefined
				? undefined
				: await assets.lutFromData({ size: 2, data: IDENTITY_LUT });
		let updates = 0;
		return {
			onUpdate() {
				updates++;
				// The table changes what the final pass's group binds, so the pass builds it again.
				if (lut !== undefined && updates === lutAfter) post.set({ lut });
			},
		};
	},
);
