// Makes and destroys materials as the page asks, and reports the error of the first material that
// does not fit the material table. A box keeps one destroyed material in use, so that material's
// place stays taken while the others free theirs at their destroy.
import { defineSketch, type EngineError, type Material } from '@null3d/engine';

/** More materials than any table holds, so a fill that never fails ends. */
const MOST = 4096;

export default defineSketch(({ scene, materials, geometry, page }) => {
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({ position: [0, 0, 4], target: [0, 0, 0] });
	scene.setActiveCamera(camera);
	const made: Material[] = [];
	const held = materials.unlit({ color: '#ffffff' });
	scene.createMesh({ mesh: geometry.box(), material: held });
	const make = () => made.push(materials.unlit({ color: '#808080' }));

	page.onMessage((name, data) => {
		if (name === 'make') {
			for (let k = 0; k < (data as number); k++) make();
			page.post('made');
		}
		if (name === 'destroy') {
			for (const material of made.splice(0, data as number)) material.destroy();
			if (held.live) held.destroy();
			page.post('destroyed');
		}
		if (name === 'fill') {
			let count = 0;
			try {
				while (count < MOST) {
					make();
					count++;
				}
				page.post('filled', { count });
			} catch (e) {
				const error = e as EngineError;
				page.post('filled', { count, code: error.code, message: error.message });
			}
		}
	});
	return {};
});
