// A venue's setup: a model of many parts, each with a material of its own, whose copy gets a new
// material on every part before the first frame, and whose old materials the setup destroys at
// once. The destroyed materials free their places as they go, so the new ones fit the material
// table though the model's and the new ones together would not. The page can then ask for more
// rounds of the same replacement, to show that the places stay flat.
import { defineSketch, type Material, type Mesh } from '@null3d/engine';
import { boxPrimitive, GltfBuilder } from '../lib/gltf-files';

/** The model's parts, each with a material of its own: more than half the material table. */
const VENUE_PARTS = 600;
/** Rounds of replacement that the setup runs after the first, with no frame between them. */
const SETUP_ROUNDS = 20;

/** A model of `parts` boxes in a row, each box a mesh with a material of its own. */
function venueModel(parts: number): Uint8Array {
	const b = new GltfBuilder();
	const shared = boxPrimitive(b, undefined, 0.5);
	for (let k = 0; k < parts; k++) {
		const material = b.material({
			pbrMetallicRoughness: { baseColorFactor: [k / parts, 0.5, 0.5, 1], metallicFactor: 0 },
		});
		const mesh = b.mesh([{ ...shared, material }]);
		b.node({ name: `part ${k}`, mesh, translation: [(k % 40) - 20, Math.floor(k / 40), 0] });
	}
	return b.glb();
}

export default defineSketch(async ({ scene, assets, materials, page }) => {
	scene.setBackground('#000000');
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 8, 40], target: [0, 8, 0] }));
	const url = URL.createObjectURL(
		new Blob([venueModel(VENUE_PARTS) as Uint8Array<ArrayBuffer>], { type: 'model/gltf-binary' }),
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
	for (let round = 0; round <= SETUP_ROUNDS; round++) replace();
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
