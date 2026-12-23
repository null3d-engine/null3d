// The cloth add-on's own page, which the listing check opens and the image tests draw: one piece of
// each maker over a plain ground.
//
// Switches: `?view=motion` shows how far each pixel moved. `?only=flag` draws one maker's piece, close
// to the camera. `?camera=far` stands past the solver's reach, so the wind bend alone moves the
// cloth. `?camera=out` stands near and goes far after a second, and `?camera=back` the other way.
// `?speed=1.5` sets the wind's speed. `?camera=slow` backs away through the edge of the solver's reach.
import { defineSketch } from '@null3d/engine';
import { createCloth } from '../src/index.ts';

const params = new URL(import.meta.url).searchParams;

/** Where the camera stands and looks for a page that draws one maker's piece. */
const CLOSE: Record<string, [[number, number, number], [number, number, number]]> = {
	flag: [
		[-2, 3.2, 4],
		[-2.5, 3.3, 0.6],
	],
	awning: [
		[0.4, 2.2, 3.4],
		[2.3, 2.6, -0.9],
	],
	sheet: [
		[0.3, 1.9, 3.8],
		[-0.25, 1.7, 0.8],
	],
};

export default defineSketch((ctx) => {
	const { scene, geometry, materials, debug, time } = ctx;
	if (params.get('view') === 'motion') debug.view('motion');
	const only = params.get('only');
	const move = params.get('camera');
	scene.setBackground({ sky: { sunPosition: [0.5, 0.35, 0.7], cloudCoverage: 0.2 } });
	const camera = scene.createPerspectiveCamera({ near: 0.1, far: 400 });
	const [eye, look] = CLOSE[only ?? ''] ?? [
		[0.5, 2.4, 8.5],
		[0, 2, 0],
	];
	/** Stands near the cloth, or so far that the wind bend alone moves it, with a lens to match. */
	const stand = (far: boolean) => {
		camera.setFov(far ? 5 : 42);
		const [x, y, z] = far ? [4, 12, 88] : eye;
		camera.setPosition(x, y, z);
		const [a, b, c] = far ? [0, 2, 0] : look;
		camera.lookAt(a, b, c);
	};
	/** Backs away from the cloth at a slow walk, with a long lens that keeps it large. */
	const backAway = (seconds: number) => {
		camera.setFov(12);
		camera.setPosition(look[0] + 2, look[1] + 1, look[2] + 18 + seconds);
		camera.lookAt(look[0], look[1], look[2]);
	};
	stand(move === 'far' || move === 'back');
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({
		direction: [-0.5, -0.6, -0.7],
		intensity: 4,
		castShadows: true,
	});
	scene.createAmbientLight({ intensity: 0.5 });
	const plaster = materials.standard({ color: '#d9cdb8', roughness: 0.95 });
	const box = geometry.box({ width: 1, height: 1, depth: 1 });
	scene.createMesh({
		mesh: box,
		material: plaster,
		position: [0, -0.05, 0],
		scale: [40, 0.1, 40],
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: box,
		material: plaster,
		position: [0, 2, -1.6],
		scale: [12, 4, 0.3],
		receiveShadows: true,
	});
	const pole = materials.standard({ color: '#8a8f94', roughness: 0.4, metalness: 0.8 });
	scene.createMesh({
		mesh: geometry.cylinder({ radiusTop: 0.03, radiusBottom: 0.03, height: 4 }),
		material: pole,
		position: [-3.4, 2, 0.6],
		castShadows: true,
	});
	const cloth = createCloth(ctx, {
		camera,
		air: { speed: Number(params.get('speed') ?? 6), heading: 0.5, gust: 2 },
	});
	if (!only || only === 'flag')
		cloth.flag({
			through: 0.35,
			at: [-3.37, 3.95, 0.6],
			size: [1.8, 1.1],
			colors: ['#4b2e5e', '#e6b23a', '#2f6f6a'],
		});
	if (!only || only === 'awning')
		cloth.awning({
			at: [2.4, 3.2, -1.44],
			width: 3,
			depth: 1.5,
			drop: 0.7,
			valance: 0.28,
			colors: ['#f4efe2', '#a63a32'],
		});
	if (!only || only === 'sheet')
		cloth.sheet({
			corners: [
				[-0.9, 2.3, 0.8],
				[0.4, 2.3, 0.8],
				[0.4, 1.1, 0.8],
				[-0.9, 1.1, 0.8],
			],
			color: '#e8edf2',
		});
	if (!only || only === 'rope') {
		cloth.rope({ from: [-3.4, 2.38, 0.8], to: [3.9, 2.38, 0.8], sag: 0.04 });
		cloth.rope({
			from: [-3.4, 1.2, 1.2],
			to: [-1.2, 1.2, 1.2],
			sag: 0.3,
			hang: {
				mesh: geometry.sphere({ radius: 0.07 }),
				material: materials.standard({
					color: '#ffd9a0',
					emissive: '#ff9a3c',
					emissiveIntensity: 1.2,
				}),
				count: 5,
			},
		});
	}
	if (!only || only === 'bunting')
		cloth.bunting({
			from: [-3.4, 3.4, 0.6],
			to: [5, 3.7, 0.9],
			sag: 0.35,
			pennants: 22,
			colors: ['#c8443c', '#e6b23a', '#3b7a72', '#2f5c8f'],
		});
	return {
		onUpdate() {
			if (move === 'out') stand(time.now >= 1);
			if (move === 'back') stand(time.now < 1);
			if (move === 'slow') backAway(time.now);
			cloth.update();
		},
	};
});
