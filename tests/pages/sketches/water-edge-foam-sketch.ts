// A round lake over a dark, even bed that rises through the surface to a dark beach, seen from low
// over the near shore. The waterline runs close by at the foot of the frame and far off under the
// horizon, so a white line along it shows at once. The sky is as dark as the beach and no sun glitters
// on the waves, so foam is the only bright thing that the water can draw. The water lies calm, and
// `waves` gives it the add-on's own waves. `sky` draws a bright sky, which the water at the foot of
// the far bank must not show. `ripple`, `amplitude` and `roughness` set the calm water's own values.
import { defineSketch } from '@null3d/engine';
import { createWater } from '@null3d/water';

/** The lake's radius, and how far the ground rises for each meter away from its middle. */
const RADIUS = 40;
const SLOPE = 0.1;
/** The depth of the lake's middle. */
const DEPTH = RADIUS * SLOPE;
const params = new URL(import.meta.url).searchParams;
const waves = params.has('waves');
const value = (name: string, usual: number) => Number(params.get(name) ?? usual);

/** A cone with its tip below the middle of the lake, which meets the surface along the shore. */
function bowl() {
	const positions = [0, -DEPTH, 0];
	const normals = [0, 1, 0];
	const indices: number[] = [];
	const sides = 256;
	for (let k = 0; k < sides; k++) {
		const turn = (k / sides) * Math.PI * 2;
		const [x, z] = [Math.cos(turn), Math.sin(turn)];
		positions.push(x * RADIUS * 3, DEPTH * 2, z * RADIUS * 3);
		normals.push(-x * SLOPE, 1, -z * SLOPE);
		indices.push(0, 1 + ((k + 1) % sides), 1 + k);
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		indices: new Uint16Array(indices),
	};
}

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground(params.has('sky') ? '#6f8ca3' : '#2b2620');
	scene.createAmbientLight({ intensity: 2 });
	scene.createMesh({
		mesh: geometry.fromArrays(bowl()),
		material: materials.standard({ color: '#3a332b', roughness: 1 }),
	});
	const camera = scene.createPerspectiveCamera({
		fov: 45,
		near: 0.1,
		far: 400,
		position: [0, 2.4, RADIUS + 8],
		target: [0, -1.5, 0],
	});
	scene.setActiveCamera(camera);
	const shore = Array.from({ length: 128 }, (_, k): [number, number] => {
		const turn = (k / 128) * Math.PI * 2;
		return [Math.cos(turn) * (RADIUS + 1), Math.sin(turn) * (RADIUS + 1)];
	});
	const water = createWater(ctx, {
		shapes: { kind: 'lake', shore, depth: DEPTH },
		camera,
		...(!waves && {
			ripple: value('ripple', 0.12),
			waveAmplitude: value('amplitude', 0.4),
			material: { roughness: value('roughness', 0.03) },
		}),
	});
	return { onUpdate: () => water.update() };
});
