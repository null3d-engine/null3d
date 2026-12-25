// Two striped pillars in still, clear water over a deep bed that the water's shape describes. One
// breaks the surface, and the other ends under it. The water bends the view of each stripe as far as
// the stripe's own depth asks. `?balls=high` and
// `?balls=low` show two banded balls under water that finds its bed in the picture's depth, from above
// and from low over the water. The switch `dry` leaves the water out.
import { defineSketch } from '@null3d/engine';
import { createWater } from '@null3d/water';
import {
	BALL_EYES,
	BALLS,
	BANDS,
	BED,
	EYE,
	FOV,
	PILLARS,
	STRIPE,
	TARGET,
} from './water-stone-scene';

const switches = new URL(import.meta.url).searchParams;
const balls = switches.get('balls') as keyof typeof BALL_EYES | null;

/** A band of a ball of radius 1, from one height to a lower one. */
function band(from: number, to: number) {
	const positions: number[] = [];
	const indices: number[] = [];
	const [ROWS, SIDES] = [3, 96];
	for (let row = 0; row <= ROWS; row++) {
		const y = from + ((to - from) * row) / ROWS;
		const wide = Math.sqrt(Math.max(0, 1 - y * y));
		for (let side = 0; side <= SIDES; side++) {
			const angle = (side / SIDES) * Math.PI * 2;
			positions.push(Math.cos(angle) * wide, y, Math.sin(angle) * wide);
			if (row === ROWS || side === SIDES) continue;
			const at = row * (SIDES + 1) + side;
			indices.push(at, at + 1, at + SIDES + 1, at + 1, at + SIDES + 2, at + SIDES + 1);
		}
	}
	return { positions, normals: positions, indices };
}

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: FOV,
		near: 0.05,
		far: 100,
		position: balls ? [...BALL_EYES[balls]] : EYE,
		target: TARGET,
	});
	scene.setActiveCamera(camera);
	const paint = (color: string) => materials.unlit({ color });
	scene.createMesh({
		mesh: geometry.box({ width: 60, height: 0.2, depth: 60 }),
		material: paint('#000040'),
		position: [0, -BED - 0.1, 0],
	});
	const colors = [paint('#ff0000'), paint('#00ff00')];
	if (balls)
		for (let k = 0; k < BANDS; k++) {
			const mesh = geometry.fromArrays(band(1 - (2 * k) / BANDS, 1 - (2 * (k + 1)) / BANDS));
			const red = Math.round(90 + (165 * k) / (BANDS - 1));
			for (const { x, y, radius } of BALLS)
				scene.createMesh({
					mesh,
					material: materials.unlit({ color: red << 16, doubleSided: true }),
					position: [x, y, 0],
					scale: [radius, radius, radius],
				});
		}
	for (const { x, z, width, top } of balls ? [] : PILLARS)
		for (let k = 0; top - (k + 0.5) * STRIPE > -BED; k++)
			scene.createMesh({
				mesh: geometry.box({ width, height: STRIPE, depth: width }),
				material: colors[k % 2] as (typeof colors)[number],
				position: [x, top - (k + 0.5) * STRIPE, z],
			});
	if (switches.has('dry')) return {};
	const water = createWater(ctx, {
		shapes: {
			kind: 'lake',
			shore: [
				[-20, -20],
				[20, -20],
				[20, 20],
				[-20, 20],
			],
			depth: BED,
			shoreWidth: 0.5,
			bed: () => BED,
		},
		bed: balls ? 'scene' : 'shape',
		ripple: 0,
		waveAmplitude: 0,
		material: { attenuationColor: '#ffffff', attenuationDistance: Number.POSITIVE_INFINITY },
	});
	return { onUpdate: () => water.update() };
});
