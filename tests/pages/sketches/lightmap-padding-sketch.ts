// A model whose second texture coordinates collapse every triangle onto one point samples a
// single texel of its light map. The sketch loads the same glTF twice: once with
// lightMapUvCheck: 'error', which must refuse it, and once to draw. It gives that box a light map
// whose lit island lies away from the point, so the point is in the unlit space. With the default
// padding the ring reaches it and the box draws the island's color; a map loaded with padding 0
// leaves it black. The page reads both frames.
import { defineSketch, type Texture } from '@null3d/engine';
import { boxPrimitive, GltfBuilder } from '../lib/gltf-files';
import { blobUrl, lightMapUrl } from '../lib/light-map-files';

/** The light map's texels along each side. */
const SIZE = 32;
/** The lit island: its first and last column and row, which the point at the middle is away from. */
const ISLAND = 8;
const ISLAND_START = 2;

/** The model: one box of two meters, with every second texture coordinate at the middle. */
function modelUrl(): string {
	const b = new GltfBuilder();
	const box = boxPrimitive(b, undefined, 2);
	const positions = box.attributes.POSITION as number;
	const vertices = (b.json.accessors[positions] as { count: number }).count;
	box.attributes.TEXCOORD_1 = b.accessor(new Float32Array(vertices * 2).fill(0.5), 2);
	const material = b.material({
		name: 'floor',
		pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 },
	});
	box.material = material;
	const mesh = b.mesh([box], 'floor');
	b.node({ name: 'Floor', mesh });
	return blobUrl(b.glb(), 'model/gltf-binary');
}

/** The radiance: a lit island, and the rest of the page black. */
function radiance(): Uint8Array {
	const bytes = new Uint8Array(SIZE * SIZE * 3);
	for (let y = ISLAND_START; y <= ISLAND; y++)
		for (let x = ISLAND_START; x <= ISLAND; x++) bytes.set([220, 140, 70], (y * SIZE + x) * 3);
	return bytes;
}

export default defineSketch(
	async ({ scene, assets, page }) => {
		scene.setBackground('#000000');
		const camera = scene.createPerspectiveCamera({
			fov: 50,
			position: [0, 0, 4],
			target: [0, 0, 0],
		});
		scene.setActiveCamera(camera);
		const url = modelUrl();
		let refused: string | undefined;
		try {
			await assets.loadGltf(url, { lightMapUvCheck: 'error' });
		} catch (error) {
			refused = (error as { code?: string }).code ?? String(error);
		}
		const model = await assets.loadGltf(url);
		scene.instantiate(model);
		const mapUrl = lightMapUrl({ width: SIZE, height: SIZE, radiance: radiance() });
		const padded = await assets.loadLightMap(mapUrl, { uvSet: 1 });
		const swap = (texture: Texture) => {
			for (const file of model.materialValues)
				for (const material of file.materials) material.setMaps({ lightMap: texture });
		};
		swap(padded.texture);
		page.onMessage(async (name) => {
			if (name === 'off') {
				const plain = await assets.loadLightMap(mapUrl, { uvSet: 1, padding: 0 });
				swap(plain.texture);
			}
			page.post('settled', name);
		});
		page.post('ready', { refused });
	},
	{ serialLoadWarning: false },
);
