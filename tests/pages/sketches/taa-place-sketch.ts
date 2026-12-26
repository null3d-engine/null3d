// Thin white lines on black at the places that tests/lib/smoothing-lines.ts gives for each frame.
// `?move=` names how they move, `?taa=0` turns the temporal resolve off, `?scale=` sets the render
// scale, `?phone` picks the resolve's cheaper path, and `?blur` turns motion blur on.
import { defineSketch } from '@null3d/engine';
import { FAR, FOV, heading, LONG, lines, type Move, THICK } from '../../lib/smoothing-lines';

const params = new URL(import.meta.url).searchParams;
const MOVE = (params.get('move') ?? 'still') as Move;
const SCALE = Number(params.get('scale') ?? 1);

export default defineSketch(({ scene, materials, geometry, post, quality, time }) => {
	quality.set({ minRenderScale: SCALE, maxRenderScale: SCALE, governor: false });
	post.set({
		toneMapping: 'none',
		taa: params.get('taa') === '0' ? false : params.has('phone') ? { phone: true } : true,
		motionBlur: params.has('blur') ? {} : false,
	});
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({ fov: FOV, near: 1, far: 2 * FAR });
	scene.setActiveCamera(camera);
	const material = materials.standard({
		color: '#000000',
		roughness: 1,
		emissive: '#ffffff',
		emissiveIntensity: 0.6,
	});
	const start = lines(MOVE, 0);
	const count = start.filter(({ upright }) => upright).length;
	const upright = scene.createInstances(
		geometry.box({ width: THICK, height: LONG, depth: THICK }),
		count,
		{ material, dynamic: true },
	);
	const lying = scene.createInstances(
		geometry.box({ width: LONG, height: THICK, depth: THICK }),
		Math.max(1, start.length - count),
		{ material, dynamic: true },
	);
	const place = (frame: number) => {
		const now = lines(MOVE, frame);
		now.forEach(({ at }, k) => {
			if (k < count) upright.positions.set(at, 3 * k);
			else lying.positions.set(at, 3 * (k - count));
		});
		camera.setRotationEuler(0, heading(MOVE, frame), 0);
	};
	place(0);
	return {
		onUpdate() {
			place(time.frame);
		},
	};
});
