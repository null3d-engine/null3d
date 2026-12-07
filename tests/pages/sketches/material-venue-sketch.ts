// A venue's setup: a model of many parts, each with a material of its own, whose copy gets a new
// material on every part before the first frame, and whose old materials the setup destroys at
// once. The destroyed materials free their places as they go, so the new ones fit the material
// table though the model's and the new ones together would not. The page can then ask for more
// rounds of the same replacement, to show that the places stay flat. The page's data can change
// the number of parts, leave out the boxes' tangents, and change the rounds that the setup runs.
import { defineSketch, type Material, type Mesh } from '@null3d/engine';
import { boxArrays, boxPrimitive, GltfBuilder } from '../lib/gltf-files';

/** The venue that the page asks for. */
export interface VenueData {
	/** The model's parts, each with a material of its own. */
	parts?: number;
	/** False to leave out the boxes' tangents. */
	tangents?: boolean;
	/** Rounds of replacement that the setup runs, with no frame between them. */
	setupRounds?: number;
}

/** The model's parts, each with a material of its own: more than half the material table. */
const VENUE_PARTS = 600;
/** Rounds of replacement that the setup runs, its own first one among them. */
const SETUP_ROUNDS = 21;

/** A model of `parts` boxes in rows, each box a mesh with a material of its own. */
function venueModel(parts: number, withTangents: boolean): Uint8Array {
	const b = new GltfBuilder();
	const shared = boxPrimitive(b, undefined, 0.5);
	if (withTangents) {
		const vertices = boxArrays().positions.length / 3;
		const tangents = new Float32Array(vertices * 4);
		for (let k = 0; k < vertices; k++) tangents.set([1, 0, 0, 1], k * 4);
		shared.attributes.TANGENT = b.accessor(tangents, 4);
	}
	for (let k = 0; k < parts; k++) {
		const material = b.material({
			pbrMetallicRoughness: { baseColorFactor: [k / parts, 0.5, 0.5, 1], metallicFactor: 0 },
		});
		const mesh = b.mesh([{ ...shared, material }]);
		b.node({ name: `part ${k}`, mesh, translation: [(k % 40) - 20, Math.floor(k / 40), 0] });
	}
	return b.glb();
}

export default defineSketch<VenueData>(async ({ scene, assets, materials, page, data }) => {
	const { parts: count = VENUE_PARTS, tangents = true, setupRounds = SETUP_ROUNDS } = data ?? {};
	scene.setBackground('#000000');
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 8, 40], target: [0, 8, 0] }));
	scene.createDirectionalLight({ direction: [-1, -2, -1], intensity: 3 });
	const url = URL.createObjectURL(
		new Blob([venueModel(count, tangents) as Uint8Array<ArrayBuffer>], {
			type: 'model/gltf-binary',
		}),
	);
	const copy = scene.instantiate(await assets.loadGltf(url));
	const parts = copy.objects.filter((object): object is Mesh => 'setMaterial' in object);
	let made = 0;
	/** Gives every part a new material and destroys the one that it had. */
	const replace = () => {
		for (const part of parts) {
			const old = part.material as Material;
			made++;
			part.setMaterial(materials.standard({ color: (made * 2654435761) >>> 8, roughness: 0.8 }));
			old.destroy();
		}
	};
	// The venue's own replacement, then the rounds that a setup which rebuilds its looks would run.
	for (let round = 0; round < setupRounds; round++) replace();
	/** The parts, which hold the only live materials, and the materials that the sketch made. */
	const report = () => ({ parts: parts.length, made });

	page.onMessage((name) => {
		if (name === 'replace') {
			replace();
			page.post('replaced', report());
		}
		if (name === 'report') page.post('reported', report());
	});
	return {};
});
