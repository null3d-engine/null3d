// The shore's cost, for the effect cost page: a sea with a beach that breaks its swell and lays a
// wash, beside a plain sea of the same bands. The page's 'water-shore' message draws the sea with
// the shore, 'water-shore-off' draws the plain sea alone, and 'settled' follows.
import { defineSketch } from '@null3d/engine';
import { createOcean } from '@null3d/water';

/** The ground's height over the sea level: sand above the waterline at z > 0, the bed below it. */
function ground(x: number, z: number): number {
	const at = z - 1.6 * Math.sin(x * 0.055) - 0.7 * Math.sin(x * 0.16 + 1.1);
	return at >= 0 ? 0.11 * at + 0.004 * at * at : 0.11 * at - 0.0016 * at * at;
}

function beach() {
	const [x0, x1, z0, z1] = [-60, 60, -30, 30];
	const [nx, nz] = [120, 60];
	const positions = new Float32Array((nx + 1) * (nz + 1) * 3);
	const indices: number[] = [];
	for (let j = 0; j <= nz; j++)
		for (let i = 0; i <= nx; i++) {
			const x = x0 + ((x1 - x0) * i) / nx;
			const z = z0 + ((z1 - z0) * j) / nz;
			const at = (j * (nx + 1) + i) * 3;
			positions[at] = x;
			positions[at + 1] = ground(x, z);
			positions[at + 2] = z;
		}
	for (let j = 0; j < nz; j++)
		for (let i = 0; i < nx; i++) {
			const at = j * (nx + 1) + i;
			indices.push(at, at + nx + 1, at + 1, at + 1, at + nx + 1, at + nx + 2);
		}
	return { positions, indices: new Uint32Array(indices), computeNormals: true };
}

export default defineSketch((ctx) => {
	const { scene, geometry, materials, page } = ctx;
	scene.setBackground({ sky: { sunPosition: [-0.35, 0.4, -0.85], cloudCoverage: 0 } });
	scene.createDirectionalLight({ direction: [0.3, -0.5, -0.8], intensity: 3 });
	scene.createAmbientLight({ intensity: 0.7 });
	const camera = scene.createPerspectiveCamera({
		fov: 46,
		near: 0.05,
		far: 300,
		position: [-34, 3.4, -5],
		target: [6, 0.4, 1.8],
	});
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.fromArrays(beach()),
		material: materials.standard({ color: '#c9b38a', roughness: 0.92 }),
	});
	const common = {
		camera,
		reach: 80,
		segments: 96,
		bands: [
			{ tile: 36, height: 0.12, wind: 3, direction: 0.5, seed: 1 },
			{ tile: 12, height: 0.05, wind: 2, direction: 0.6, seed: 2 },
		],
		foam: 0.2,
		softness: 0.35,
		reflectionScale: 0.25 as const,
		reflectionEvery: { low: 16, medium: 16, high: 16, ultra: 16 },
	};
	const ocean = createOcean(ctx, {
		...common,
		shore: {
			origin: [-60, -30],
			size: [120, 60],
			width: 192,
			height: 96,
			depthAt: (x: number, z: number) => -ground(x, z),
			period: 6,
			breakHeight: 0.55,
			breakDepth: 1.1,
			runUp: 0.7,
			dryTime: 12,
		},
	});
	let settle: (() => void) | undefined;
	const set = (withShore: boolean) => {
		ocean.setShoreDrawn(withShore);
		settle = () => page.post('settled');
	};
	page.onMessage((type) => {
		if (type === 'water-shore') set(true);
		else if (type === 'water-shore-off') set(false);
	});
	return {
		onUpdate() {
			ocean.update();
			if (settle) {
				const report = settle;
				settle = undefined;
				report();
			}
		},
	};
});
