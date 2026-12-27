// A beach with a shore: the sea shoals toward a curved sand shore, breaks on it and washes up the
// sand. `shore=off` leaves the sea without a shore, `dry=` sets the seconds that the wet film
// takes to dry, and `view=band` looks down at the band where the sea's own mesh and the surf mesh
// cross-fade. A picture test compares the sea with and without the shore and the film at two dry
// times, on every GPU path, and checks the cross-fade from above.
import { defineSketch } from '@null3d/engine';
import { createOcean } from '@null3d/water';

const switches = new URL(import.meta.url).searchParams;
const shoreMode = switches.get('shore') ?? 'on';
const dryTime = Number(switches.get('dry') ?? '12');
const view = switches.get('view') ?? 'shore';

/** The ground's height over the sea level at a point: sand above the waterline at z > 0, the bed below it. */
function ground(x: number, z: number): number {
	// The waterline bends along the shore, so its travel time and its breakers curve with it.
	const at = z - 1.6 * Math.sin(x * 0.055) - 0.7 * Math.sin(x * 0.16 + 1.1);
	return at >= 0 ? 0.11 * at + 0.004 * at * at : 0.11 * at - 0.0016 * at * at;
}

/** A grid of the ground over the shore's box, with the ground's own heights. */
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
	const { scene, geometry, materials } = ctx;
	scene.setBackground({ sky: { sunPosition: [-0.35, 0.4, -0.85], cloudCoverage: 0 } });
	scene.createDirectionalLight({ direction: [0.3, -0.5, -0.8], intensity: 3 });
	scene.createAmbientLight({ intensity: 0.7 });
	// The band view looks straight down at the depth range where the sea and the surf overlap.
	const camera = scene.createPerspectiveCamera(
		view === 'band'
			? { fov: 46, near: 0.05, far: 300, position: [0, 34, -9], target: [0, 0, -7.5] }
			: { fov: 46, near: 0.05, far: 300, position: [-34, 3.4, -5], target: [6, 0.4, 1.8] },
	);
	scene.setActiveCamera(camera);
	scene.createMesh({
		mesh: geometry.fromArrays(beach()),
		material: materials.standard({ color: '#c9b38a', roughness: 0.92 }),
	});
	const ocean = createOcean(ctx, {
		camera,
		reach: 80,
		segments: 96,
		bands: [
			{ tile: 36, height: 0.12, wind: 3, direction: 0.5, seed: 1 },
			{ tile: 12, height: 0.05, wind: 2, direction: 0.6, seed: 2 },
		],
		foam: 0.2,
		softness: 0.35,
		reflectionScale: 0.25,
		...(shoreMode !== 'off' && {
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
				dryTime,
			},
		}),
	});
	return {
		onUpdate() {
			ocean.update();
		},
	};
});
