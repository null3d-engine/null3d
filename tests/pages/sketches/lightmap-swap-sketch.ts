// Light maps swapped in place on a loaded model's materials, as a game rebuilds its venue's light.
// The venue is one glTF file of 152 seats, each with a material of its own, and every third one
// with a base color map. The page asks for each step, then reads the frame and the count of
// materials in use:
//
// - `lightA` gives a light map to every material that the file made, by the loop over
//   `prefab.materialValues` and `material.setMaps`.
// - `bright` sets every material's light map brightness, with the first light map in place.
// - `lightB` gives a second light map in place, a light map file at a bake's scale, which the
//   material's light map strength takes with the brightness.
// - `fresh` builds the same scene as a game did before `setMaps`: a new material for each file
//   material, from its values and maps in `prefab.materialValues`, with the second light map and
//   the brightness.
//
// The page requires the in-place frame to match the new materials' frame, and the in-place steps to
// keep the count of materials in use.
import {
	defineSketch,
	type Material,
	type Mesh,
	type StandardValues,
	type Texture,
} from '@null3d/engine';
import { boxPrimitive, GltfBuilder, pngBytes } from '../lib/gltf-files';
import { blobUrl, lightMapUrl } from '../lib/light-map-files';

/** The seats, and the seats in each row. */
const SEATS = 152;
const ROW = 19;
/** The light maps' texels along each side. */
const SIZE = 32;
/** The second light map's bake scale, which the material's light map strength takes. */
const BAKE_SCALE = 0.5;
/**
 * The light map brightness that the materials take before the second light map. The second map's
 * strength is the two multiplied; the first map's scale or the default brightness would differ.
 */
const BRIGHTNESS = 3;

/** The venue: a box per seat, each with its own material, and both texture coordinate sets. */
function venueUrl(): string {
	const b = new GltfBuilder();
	const box = boxPrimitive(b, undefined, 0.7);
	box.attributes.TEXCOORD_1 = box.attributes.TEXCOORD_0;
	// A base color map of four stripes, which every third material takes.
	const stripes = new Uint8Array(4 * 4 * 4);
	for (let k = 0; k < 16; k++)
		stripes.set(k % 4 < 2 ? [240, 230, 210, 255] : [90, 110, 150, 255], k * 4);
	b.json.images = [{ bufferView: b.view(pngBytes(4, 4, stripes)), mimeType: 'image/png' }];
	b.json.textures = [{ source: 0 }];
	for (let k = 0; k < SEATS; k++) {
		const hue = k / SEATS;
		b.json.materials.push({
			name: `seat ${k}`,
			pbrMetallicRoughness: {
				baseColorFactor: [0.35 + 0.6 * hue, 0.55, 0.95 - 0.6 * hue, 1],
				metallicFactor: k % 5 === 0 ? 1 : 0,
				roughnessFactor: 0.3 + 0.07 * (k % 10),
				...(k % 3 === 0 && { baseColorTexture: { index: 0 } }),
			},
		});
		b.json.meshes.push({ primitives: [{ ...box, material: k }] });
		const [x, z] = [(k % ROW) - (ROW - 1) / 2, -Math.floor(k / ROW)];
		b.json.nodes.push({ name: `seat ${k}`, mesh: k, translation: [x, 0.35 + 0.1 * (k % 2), z] });
		b.json.scenes[0].nodes.push(k);
	}
	return blobUrl(b.glb(), 'model/gltf-binary');
}

/** Light map texels as three sRGB bytes: rings of light around a point, or squares. */
function lightBytes(kind: 'rings' | 'squares'): Uint8Array {
	const bytes = new Uint8Array(SIZE * SIZE * 3);
	for (let y = 0; y < SIZE; y++)
		for (let x = 0; x < SIZE; x++) {
			const on =
				kind === 'rings'
					? Math.hypot(x - SIZE / 3, y - SIZE / 2) % 8 < 4
					: (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0;
			bytes.set(
				kind === 'rings'
					? on
						? [250, 200, 140]
						: [60, 40, 30]
					: on
						? [120, 200, 255]
						: [20, 30, 60],
				(y * SIZE + x) * 3,
			);
		}
	return bytes;
}

export default defineSketch(async ({ scene, assets, materials, page, quality }) => {
	// The frame-time governor lowers the render scale while frames are slow, as on a software GPU,
	// and a frame at another scale would differ from the others at every edge.
	quality.set({ governor: false });
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: 0.2 });
	scene.createDirectionalLight({ direction: [0.4, -1, -0.6], intensity: 1.2 });
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		position: [0, 9, 6],
		target: [0, 0, -3.5],
	});
	scene.setActiveCamera(camera);
	const venue = await assets.loadGltf(venueUrl());
	const copy = scene.instantiate(venue);
	const [rings, squares] = await Promise.all([
		assets.loadLightMap(
			lightMapUrl({ width: SIZE, height: SIZE, scale: 1, radiance: lightBytes('rings') }),
		),
		assets.loadLightMap(
			lightMapUrl({
				width: SIZE,
				height: SIZE,
				scale: BAKE_SCALE,
				radiance: lightBytes('squares'),
			}),
		),
	]);
	const swap = (lightMap: Texture) => {
		for (const file of venue.materialValues)
			for (const material of file.materials) material.setMaps({ lightMap });
	};
	// The file's materials are standard ones, as no seat is unlit.
	const brighten = () => {
		for (const file of venue.materialValues)
			for (const material of file.materials)
				(material as Material<StandardValues>).set({ lightMapIntensity: BRIGHTNESS });
	};
	// The scene as a game built it before setMaps: a material of its own for each seat.
	const fresh = () => {
		const made = new Map<Material, Material>();
		for (const file of venue.materialValues) {
			const material = materials.standard({
				...file.values,
				...file.maps,
				lightMap: squares.texture,
				lightMapIntensity: BRIGHTNESS,
			});
			for (const old of file.materials) made.set(old, material);
		}
		for (let k = 0; k < SEATS; k++) {
			const seat = copy.find(`seat ${k}`) as Mesh | undefined;
			if (!seat?.material) throw new Error(`seat ${k} has no material`);
			seat.setMaterial(made.get(seat.material) as Material);
		}
	};
	page.onMessage((name) => {
		if (name === 'lightA') swap(rings.texture);
		else if (name === 'bright') brighten();
		else if (name === 'lightB') swap(squares.texture);
		else if (name === 'fresh') fresh();
		page.post('settled', name);
	});
	page.post('ready', {
		files: venue.materialValues.length,
		made: venue.materialValues.reduce((sum, file) => sum + file.materials.length, 0),
		scale: squares.texture.bakeScale,
	});
});
