// Close views of thin things in front of a wall, in one color, lit by ambient light alone: a
// balcony railing, a row of columns, a cafe table and chair, and blades of grass. ?scene names the
// view (rail, columns, cafe or grass), ?ao turns the occlusion on with its radius, and ?radius sets
// that radius. The color is dark under a strong light, so almost no light bounces back, and the
// picture shows the occlusion itself. The occlusion scale is set to half, which compatibility mode
// and WebGL2's presets leave at 0.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const sceneName = params.get('scene') ?? 'rail';

export default defineSketch(({ scene, geometry, materials, post, quality }) => {
	quality.set({ governor: false, aoScale: 0.5 });
	post.set({
		ao: params.has('ao') ? { radius: Number(params.get('radius') ?? 0.25) } : false,
		bloom: false,
		vignette: false,
		toneMapping: 'none',
	});
	scene.setBackground('#8090a0');
	const material = materials.standard({ color: [0.02, 0.02, 0.02], roughness: 1, metalness: 0 });
	const box = (width: number, height: number, depth: number, x: number, y: number, z: number) =>
		scene.createMesh({
			mesh: geometry.box({ width, height, depth }),
			material,
			position: [x, y, z],
		});
	const camera = (position: [number, number, number], target: [number, number, number], fov = 48) =>
		scene.setActiveCamera(
			scene.createPerspectiveCamera({ fov, near: 0.05, far: 100, position, target }),
		);
	scene.createAmbientLight({ color: '#ffffff', intensity: 30 });
	// A dark wall whose front face is the plane z = 0.
	box(10, 6, 0.2, 0, 2.7, -0.1);
	if (sceneName === 'rail') {
		// A balcony railing half a meter before the wall: two rails and a row of thin balusters.
		box(3.2, 0.05, 0.06, 0, 1.02, 0.5);
		box(3.2, 0.04, 0.05, 0, 0.12, 0.5);
		for (let k = 0; k < 21; k++) box(0.022, 0.88, 0.022, -1.5 + k * 0.15, 0.57, 0.5);
		box(10, 0.2, 10, 0, -0.1, 4.5);
		camera([0.45, 1.5, 2.5], [0, 0.65, 0.4]);
	} else if (sceneName === 'columns') {
		// A row of square columns in front of the wall, spaced along the view.
		for (let k = 0; k < 5; k++) box(0.22, 3.6, 0.22, -1.8 + k * 0.9, 1.8, 0.58);
		box(10, 4, 10, 0, -0.1, 4.5);
		camera([1.35, 1.65, 2.7], [0, 1.45, 0.3]);
	} else if (sceneName === 'cafe') {
		// A small table with four thin legs, and a chair, on the floor before the wall.
		box(0.85, 0.03, 0.85, 0, 0.75, 0.55);
		for (const [dx, dz] of [
			[-1, -1],
			[1, -1],
			[-1, 1],
			[1, 1],
		] as const)
			box(0.03, 0.73, 0.03, dx * 0.34, 0.37, 0.55 + dz * 0.34);
		box(0.44, 0.03, 0.44, 0.85, 0.46, 0.72);
		for (const [dx, dz] of [
			[-1, -1],
			[1, -1],
			[-1, 1],
			[1, 1],
		] as const)
			box(0.025, 0.45, 0.025, 0.85 + dx * 0.19, 0.225, 0.72 + dz * 0.19);
		box(0.44, 0.42, 0.03, 0.85, 0.72, 0.51);
		box(10, 0.2, 10, 0, -0.1, 4.5);
		camera([1.15, 1.2, 2.35], [0.15, 0.55, 0.55], 50);
	} else {
		// A stand of thin blades of grass, close to the wall and to the camera.
		box(10, 0.2, 10, 0, -0.1, 4.5);
		let seed = 7;
		const next = () => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed / 0x7fffffff;
		};
		for (let k = 0; k < 140; k++) {
			const x = (next() - 0.5) * 1.7;
			const z = 0.28 + next() * 0.9;
			const tall = 0.22 + next() * 0.28;
			const lean = (next() - 0.5) * 0.25;
			scene.createMesh({
				mesh: geometry.box({ width: 0.012, height: tall, depth: 0.002 }),
				material,
				position: [x, tall / 2 - 0.005, z],
				rotation: [0, 0, Math.sin(lean / 2), Math.cos(lean / 2)],
			});
		}
		camera([0.05, 0.34, 1.25], [0, 0.24, 0.2], 50);
	}
});
