// The look of the settling leaves of @null3d/particles: veins drawn with no picture, and light that
// shines through each leaf in its own color.
//
// `?view=near`, `?view=middle` and `?view=far` show leaves under a tree that the low sun shines
// through, from half a meter, two meters and eight meters away. The other views look at leaves over
// a plain background, to be measured: `?view=under` at red and green ones from below, with the sun
// behind them, `?view=shade` at leaves whose right half lies in the shadow of a roof that the
// picture leaves out, and `?view=grid` at leaves whose right half lies in a closed dark room that
// only the probes of a light probe grid see. `?view=laid` lays red leaves with green undersides on
// the left half alone, and `?view=shapes` lays a row of each shape, both with no wind and no fall.
// `?view=side` looks along the ground at the leaves of `?view=near`. `?gust=` sends a gust over the
// laid leaves, `?loose=1` lets it carry them away, and `?again=1` takes them out of the scene and
// lays them once more. `?veins=0` draws plain blades, `?roof=off` leaves the roof out and
// `?probes=off` the grid. `?shadows=off` takes the leaves' shadows away and `?detail=` sets how far
// out they keep their triangles, to count what each costs.
import { bakeProbes, defineSketch, type SketchContext, type Vec3 } from '@null3d/engine';
import {
	createLeaves,
	type LaidLeaf,
	type LeafShape,
	type Leaves,
	type LeavesOptions,
} from '@null3d/particles';
import { createWind } from '@null3d/wind';

const params = new URL(import.meta.url).searchParams;
const view = params.get('view') ?? 'near';
/** What every view hands on to the leaves. */
const shared: Pick<LeavesOptions, 'veins' | 'detail' | 'castShadows'> = {
	veins: Number(params.get('veins') ?? 1),
	detail: Number(params.get('detail') ?? 1),
	castShadows: params.get('shadows') !== 'off',
};

/** Where the camera stands and looks, by the view of the leaves under a tree. */
const CAMERAS: Record<'near' | 'side' | 'middle' | 'far', readonly [eye: Vec3, target: Vec3]> = {
	near: [
		[0, 0.34, 0.42],
		[0, 0.02, 0],
	],
	side: [
		[0, 0.035, 0.42],
		[0, 0.025, 0],
	],
	middle: [
		[0, 0.95, 1.8],
		[0, 0.05, 0],
	],
	far: [
		[0, 1.9, 7.8],
		[0, 0.5, 0],
	],
};

/** The layer of what the probes see and the camera does not. */
const PROBES_ONLY = 2;

/**
 * Bakes the probes of a room whose right half is closed on every side and black. Its wall hides sky
 * from the open half too, at the side and not below, so the probes hold the sky by direction. They
 * stand close together, so the dark inside the wall reaches few of the open leaves.
 */
async function lightRoom({ scene, assets, geometry, materials, textures }: SketchContext) {
	const [width, height] = [32, 16];
	const data = new Float32Array(width * height * 3).fill(1);
	const environment = await assets.environmentFromData({ width, height, data });
	scene.setEnvironment(environment);
	if (params.get('probes') === 'off') return;
	const material = materials.standard({ color: '#000000', roughness: 1 });
	const wall = (size: Vec3, position: Vec3) =>
		scene.createMesh({
			mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
			material,
			position,
			layers: PROBES_ONLY,
		});
	for (const y of [-2, 2]) wall([4, 0.1, 6], [2, y, 0]);
	for (const z of [-3, 3]) wall([4, 4, 0.1], [2, 0, z]);
	for (const x of [0, 4]) wall([0.1, 4, 6], [x, 0, 0]);
	const grid = bakeProbes(scene, {
		box: { min: [-3.5, -1, -2], max: [3.5, 1, 2] },
		spacing: 0.25,
		samples: 64,
		distance: 20,
		layers: PROBES_ONLY,
		liveBounce: true,
		// One bounce, so this picture holds what the page shows and not the light of later bounces.
		bounces: 1,
	}).finish();
	scene.setLightProbeGrid({
		texture: grid.toTexture(textures),
		origin: grid.origin,
		spacing: grid.spacing,
		counts: grid.counts,
	});
}

/** Shapes, each with the color of its leaves and of their undersides. */
const SHAPES: readonly [shape: LeafShape, color: string, under: string][] = [
	['maple', '#b0461e', '#b98a62'],
	['oak', '#96602c', '#a98d64'],
	['chestnut', '#b5772c', '#b39662'],
	['willow', '#6f7a4c', '#b4b8a4'],
	['oval', '#c08a34', '#bb9d66'],
];

/** Leaves that the sketch lays itself, over a plain background with one even light. */
async function laid(ctx: SketchContext): Promise<{ update(): void }> {
	const { scene, materials, geometry, quality, post } = ctx;
	const rows = view === 'shapes';
	const camera = scene.createPerspectiveCamera({
		fov: 40,
		near: 0.02,
		far: 100,
		position: rows ? [0, 0.62, 0.5] : [0, 2.4, 0.05],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	// A held page runs the air of its whole hold in one frame, so the grid is coarse. The gust moves
	// the same leaves on it.
	const wind = createWind(ctx, {
		camera,
		grid: 64,
		air: { speed: 0, gustStrength: 0, swirl: 0 },
	});
	const leaf = (x: number, z: number, more?: Partial<LaidLeaf>): LaidLeaf => ({
		at: [x, 0, z],
		...more,
	});
	const lay = (options: Partial<LeavesOptions>) =>
		createLeaves(ctx, {
			ground: { height: () => 0 },
			wind: wind.field,
			camera,
			...shared,
			...options,
		});
	let sets: Leaves[];
	if (rows) {
		scene.createDirectionalLight({
			direction: [-0.5, -0.7, -0.4],
			intensity: 3.4,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 0.6 });
		scene.createMesh({
			mesh: geometry.plane({ width: 40, height: 40 }),
			material: materials.standard({ color: '#6e6250', roughness: 1 }),
			rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
			receiveShadows: true,
		});
		sets = await Promise.all(
			SHAPES.map(([shape, color, under], row) =>
				lay({
					shape,
					under,
					colors: [color],
					size: [0.05, 0.1],
					seed: row + 1,
					laid: Array.from({ length: 8 }, (_, k) =>
						leaf((k - 3.5) * 0.11, (row - 2) * 0.12, { loose: 0 }),
					),
				}),
			),
		);
	} else {
		post.set({ toneMapping: 'none' });
		quality.set({ bounceRays: 0 });
		scene.setBackground('#0000ff');
		scene.createAmbientLight({ intensity: 2 });
		const own = Array.from({ length: 80 }, (_, k) =>
			leaf(-1.2 + (k % 8) * 0.13, -0.6 + Math.floor(k / 8) * 0.13, {
				color: '#d02010',
				size: 0.14,
				loose: params.has('loose') ? 1 : 0,
			}),
		);
		// The place far away has no part in the picture, and none in the set's rows.
		const options = { laid: [...own, leaf(300, 0)], under: '#20a030' };
		sets = [await lay(options)];
		if (params.has('again')) {
			for (const leaves of sets) leaves.destroy();
			sets = [await lay(options)];
		}
	}
	const gust = Number(params.get('gust') ?? 0);
	if (gust > 0) wind.gust([-2, 0], gust);
	return {
		update() {
			wind.update();
			for (const leaves of sets) leaves.update();
		},
	};
}

/** Leaves over a plain background, with no ground drawn under them. */
async function measured(ctx: SketchContext): Promise<Leaves> {
	const { scene, geometry, materials, quality, post } = ctx;
	post.set({ toneMapping: 'none' });
	quality.set({ bounceRays: 0 });
	scene.setBackground('#0000ff');
	const under = view === 'under';
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 50,
			near: 0.05,
			far: 20,
			position: [0, under ? -2.4 : 2.4, 0.05],
			target: [0, 0, 0],
		}),
	);
	if (view === 'grid') await lightRoom(ctx);
	else {
		scene.createDirectionalLight({ direction: [0, -1, -0.2], intensity: 3, castShadows: true });
		scene.createAmbientLight({ intensity: 0.2 });
	}
	if (view === 'shade' && params.get('roof') !== 'off')
		scene.createMesh({
			mesh: geometry.box({ width: 6, height: 0.1, depth: 12 }),
			material: materials.standard({ color: '#808080' }),
			position: [3, 4, 0],
			castShadows: true,
		});
	const crown = (x: number, colors: LeavesOptions['colors']) =>
		({ at: [x, 0.6, 0], radius: 0.7, ...(colors && { colors }) }) as const;
	return createLeaves(ctx, {
		from: [
			crown(-0.9, under ? ['#d02010'] : undefined),
			crown(0.9, under ? ['#30a020'] : undefined),
		],
		ground: { size: 8, height: () => 0 },
		count: 260,
		rate: 0,
		size: [0.14, 0.2],
		colors: ['#c0a080'],
		shade: [0.9, 1],
		dry: 0,
		...shared,
	});
}

/** Leaves that fall on moss from a tree, with the low sun before the camera. */
async function autumn(ctx: SketchContext): Promise<Leaves> {
	const { scene, assets, geometry, materials } = ctx;
	const sun: Vec3 = [-0.35, 0.42, -1];
	scene.setBackground({ sky: { sunPosition: sun, cloudCoverage: 0.2 } });
	scene.setEnvironment(await assets.skyEnvironment(), { intensity: 0.5 });
	scene.createDirectionalLight({
		direction: [-sun[0], -sun[1], -sun[2]],
		intensity: 4,
		castShadows: true,
	});
	const near = view === 'near' || view === 'side';
	const [eye, target] = CAMERAS[view as keyof typeof CAMERAS];
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			near: 0.02,
			far: 100,
			position: eye,
			target,
		}),
	);
	scene.createMesh({
		mesh: geometry.plane({ width: 40, height: 40 }),
		material: materials.standard({ color: '#39431f', roughness: 1 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: geometry.cylinder({ radiusTop: 0.22, radiusBottom: 0.3, height: 6 }),
		material: materials.standard({ color: '#3a2c20', roughness: 1 }),
		position: [1.1, 3, -1.6],
		castShadows: true,
	});
	return createLeaves(ctx, {
		from: [{ at: [0, 2.6, 0], radius: 1.8 }],
		ground: { size: 16, height: () => 0 },
		count: near ? 1200 : 2500,
		rate: 60,
		size: near ? [0.06, 0.11] : [0.1, 0.16],
		...shared,
	});
}

export default defineSketch(async (ctx) => {
	const isLaid = view === 'laid' || view === 'shapes';
	const leaves = await (isLaid ? laid(ctx) : view in CAMERAS ? autumn(ctx) : measured(ctx));
	return { onLateUpdate: () => leaves.update() };
});
