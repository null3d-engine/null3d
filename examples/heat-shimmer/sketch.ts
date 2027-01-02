// Heat shimmer: hot air bends the view over a sunlit square. The camera looks across checker paving
// toward a tiled wall and warm roofs, with one box of hot air over the far paving and another over
// the roofs. S turns the shimmer off and on, and the strength choice makes the air gentle or hot.
import { defineSketch, type MeshOptions, type Vec3 } from '@null3d/engine';
import { createHeatShimmer } from '@null3d/particles';
import { interact } from '../lib/interact';

/** The hot air: the middle of each box's floor, its width, height and depth, and its strength. */
const AIR = [
	{ position: [0, 0, -9], size: [15, 3, 8.5], strength: 1 },
	{ position: [0, 3.1, -11.5], size: [14, 2.6, 3], strength: 0.8 },
] as const;
/** The strength of each choice. */
const HEAT = { Hot: 4, Gentle: 2 } as const;
/** The strength that a named choice gives, or the opening Hot strength for an unknown name. */
const heatStrength = (name: unknown): number => HEAT[String(name) as keyof typeof HEAT] ?? HEAT.Hot;
/** The length of a ripple in meters, wide enough that the waves read across the square. */
const RIPPLE = 0.4;

export default defineSketch<{ heat?: string }>(async (ctx) => {
	const { scene, geometry, materials, textures, input, page } = ctx;
	scene.setBackground('#8fb9e8');
	scene.setFog({ color: '#c8dbef', density: 0.006 });
	scene.createDirectionalLight({
		direction: [0.42, -0.78, -0.46],
		color: '#fff3dc',
		intensity: 3.4,
		castShadows: true,
	});
	scene.createAmbientLight({ color: '#a9c1e2', intensity: 0.6 });
	const camera = scene.createPerspectiveCamera({
		fov: 42,
		position: [0, 2.4, 8],
		target: [0, 1.6, -9],
	});
	scene.setActiveCamera(camera);
	// The camera orbits the square and stays above the paving: the floor keeps it from turning under.
	const view = interact(ctx, camera, {
		target: [0, 1.6, -9],
		groundY: 0,
		floor: () => 0,
		maxPolarAngle: Math.PI * 0.49,
		screenSpacePanning: false,
	});

	/** A checker of `cols` by `rows` tiles in two colors, once across a plane's texture coordinates. */
	const checker = (cols: number, rows: number, dark: string, light: string) => {
		const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
		const [a, b] = [rgb(dark), rgb(light)];
		const data = new Uint8Array(cols * rows * 4);
		for (let y = 0; y < rows; y++)
			for (let x = 0; x < cols; x++) {
				const c = ((x + y) % 2 ? a : b) as number[];
				data.set([c[0] as number, c[1] as number, c[2] as number, 255], (y * cols + x) * 4);
			}
		return textures.fromData({
			width: cols,
			height: rows,
			data,
			colorSpace: 'srgb',
			mipmaps: true,
			anisotropy: 8,
		});
	};
	const tiled = (cols: number, rows: number, dark: string, light: string) =>
		materials.standard({
			map: checker(cols, rows, dark, light),
			roughness: 0.85,
			doubleSided: true,
		});
	const solid = (color: string, roughness = 0.8) => materials.standard({ color, roughness });
	const mesh = geometry.box();
	const part = (material: MeshOptions['material'], position: Vec3, scale: Vec3) =>
		scene.createMesh({ mesh, material, position, scale, castShadows: true, receiveShadows: true });

	// The square: checker paving from the camera out to a tiled wall, with three warm roofs before it.
	const paving = scene.createMesh({
		mesh: geometry.plane({ width: 24, height: 30 }),
		material: tiled(72, 90, '#8d7a68', '#d8cdb8'),
		position: [0, 0, -3],
		receiveShadows: true,
	});
	paving.setRotationEuler(-Math.PI / 2, 0, 0);
	scene.createMesh({
		mesh: geometry.plane({ width: 24, height: 6 }),
		material: tiled(48, 12, '#4f7ca6', '#f2e6d2'),
		position: [0, 3, -13.5],
		receiveShadows: true,
	});
	const wall = solid('#efe0c6', 0.7);
	const tile = solid('#b8563a', 0.6);
	// Each house and its roof stand 5 mm above the paving, so no bottom face lies in its plane.
	for (let k = -1; k <= 1; k++) {
		part(wall, [k * 5, 1.405, -11.4], [4.2, 2.8, 2.6]);
		part(tile, [k * 5, 2.955, -11.4], [4.8, 0.3, 3.2]);
	}
	// Red posts along the near edge of the hot air: uprights before it keep their straight edges.
	const red = solid('#c23b2c', 0.5);
	for (let k = -3; k <= 3; k++) part(red, [k * 2.2, 0.905, -4.6], [0.12, 1.8, 0.12]);

	const shimmer = createHeatShimmer(ctx, camera, { air: AIR, start: 4, ripple: RIPPLE });
	let on = new URL(import.meta.url).searchParams.get('shimmer') !== 'off';
	let chosen: number = HEAT.Hot;
	if (ctx.data?.heat !== undefined) chosen = heatStrength(ctx.data.heat);
	page.onMessage((name, value) => {
		if (name === 'heat') chosen = heatStrength(value);
	});
	return {
		onUpdate(dt) {
			view.update(dt);
			if (input.wasPressed('KeyS')) {
				on = !on;
				page.post('toast', `Heat shimmer: ${on ? 'on' : 'off'}`);
			}
			shimmer.update(on ? chosen : 0);
		},
	};
});
