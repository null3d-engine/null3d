// Fills every view that the camera leaves with a scene pass, each of a size of its own, so no two
// passes share a texture. Each pass sees nothing and clears its texture to a color of its own,
// which one plane of a grid shows.
import { defineSketch } from '@null3d/engine';
import { LEVELS, PASSES, passLevels, planeCenter } from '../../lib/many-passes.ts';

export default defineSketch(({ scene, geometry, materials, textures, render, post, page }) => {
	scene.setBackground('#000000');
	// Tone mapping would mix the channels of a pass's color.
	post.set({ toneMapping: 'none' });
	scene.setActiveCamera(
		scene.createOrthographicCamera({ height: 1, position: [0, 0, 2], target: [0, 0, 0] }),
	);
	const away = scene.createPerspectiveCamera({ position: [0, 0, 100], target: [0, 0, 200] });
	const plane = geometry.plane({ width: 0.2, height: 0.2 });
	const hex = (level: number) => (LEVELS[level] as number).toString(16).padStart(2, '0');
	for (let k = 0; k < PASSES; k++) {
		const pass = render.addPass({
			kind: 'scene',
			camera: away,
			writes: `pass${k}`,
			size: [20 + 4 * k, 24 + 4 * k],
			clearColor: `#${passLevels(k).map(hex).join('')}`,
		});
		const [x, y] = planeCenter(k);
		scene.createMesh({
			mesh: plane,
			material: materials.unlit({ map: textures.fromPass(pass) }),
			position: [(x - 0.5) * 2, 0.5 - y, 0],
		});
	}
	let frames = 0;
	return {
		onUpdate() {
			if (++frames === 4) page.post('drawn');
		},
	};
});
