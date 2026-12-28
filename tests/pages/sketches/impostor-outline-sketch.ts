// One tree of revolution, as its mesh or as its card, from a camera `?el=` degrees above the level
// and `?az=` degrees around it. `?shape=` picks a slim cypress, a cone on a trunk, a flat crown on
// a leaning trunk, a crown of loose leaves, or a wall of narrow upright folds. `?small=on` draws the tree at the size where a card
// takes over from its mesh, and `?tall=` draws it that many pixels tall in a picture 240 pixels
// high. `?views=` sets how many views the card holds, and `?levels=off` leaves the atlases with no
// mipmaps. The tree is white under even light on black, so a test can read its outline.
// `?show=shadow` hides the tree and draws its shadow on white ground from straight above, with the
// sun at those angles in the camera's place. `?show=light` lights the tree by a sun above the
// camera and to its right. `?show=shade` lights it by a sun alone, `?sunel=` degrees up and
// `?sunaz=` degrees around from the camera, 40 by default, whose shadows the tree casts and takes.
// `?cast=off` leaves its cast out, and `?meshcast=off` the mesh's alone. `?cascades=` and `?reach=`
// set the light's cascades and shadow distance, and `?soft=on` gives it soft edges.
// `?wall=` stands a wall that many meters from the tree's middle toward the sun, unseen by the
// camera. `?hand=` draws the mesh and the card together, which hand over at that distance.
import { defineSketch } from '@null3d/engine';
import {
	bakeImpostorAtlas,
	createImpostors,
	handOverToCards,
	octahedralAtlas,
} from '@null3d/impostors';

/** The tree's height, in meters. */
const HEIGHT = 10;
/** The camera's distance, far enough that the view directions hardly differ over the tree. */
const FAR = 120;
/** The layer that the sun sees and the camera does not. */
const HIDDEN = 2;

/** Half the side of a loose leaf, in meters. */
const LEAF = 0.45;

/** Each shape as rings from the foot to the top: the height and the radius, in meters. */
const SHAPES: Record<string, readonly (readonly [number, number])[]> = {
	slim: Array.from({ length: 25 }, (_, ring) => {
		const angle = (ring / 24) * Math.PI;
		return [(1 - Math.cos(angle)) * 0.5 * HEIGHT, 1.4 * Math.sin(angle)];
	}),
	cone: [
		[0, 0.3],
		[2, 0.3],
		[2, 3.6],
		[HEIGHT, 0],
	],
	flat: [
		[0, 0.35],
		[7, 0.35],
		[7.4, 4.4],
		[8.6, 4],
		[HEIGHT, 0],
	],
};

/** A crown of loose square leaves on a trunk, each at a place and a tilt of an even sequence. */
function leafy() {
	const positions: number[] = [];
	const indices: number[] = [];
	const quad = (at: readonly number[], along: readonly number[], up: readonly number[]) => {
		const from = positions.length / 3;
		for (const [s, t] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		] as const)
			positions.push(...at.map((v, k) => v + (along[k] as number) * s + (up[k] as number) * t));
		indices.push(from, from + 1, from + 2, from, from + 2, from + 3);
	};
	for (let side = 0; side < 8; side++) {
		const angle = (side / 4) * Math.PI;
		const half = 0.25 * Math.sin(Math.PI / 8);
		const out = 0.25 * Math.cos(Math.PI / 8);
		quad(
			[Math.sin(angle) * out, 3.2, Math.cos(angle) * out],
			[Math.cos(angle) * half, 0, -Math.sin(angle) * half],
			[0, 3.2, 0],
		);
	}
	const step = (leaf: number, by: number) => (0.5 + leaf * by) % 1;
	for (let leaf = 0; leaf < 100; leaf++) {
		const height = 2 * step(leaf, 0.8191725) - 1;
		const around = 2 * Math.PI * step(leaf, 0.6710436);
		const out = 0.55 + 0.45 * step(leaf, 0.5497005);
		const reach = Math.sqrt(1 - height * height) * out * 3.4;
		const heading = 2 * Math.PI * step(leaf, 0.7548777);
		const rise = 2 * step(leaf, 0.5698403) - 1;
		const level = Math.sqrt(1 - rise * rise);
		const [sin, cos] = [Math.sin(heading) * LEAF, Math.cos(heading) * LEAF];
		quad(
			[Math.sin(around) * reach, 8 + height * out * 2, Math.cos(around) * reach],
			[cos, 0, -sin],
			[-rise * sin, level * LEAF, -rise * cos],
		);
	}
	return { positions, indices };
}

/** A wall of upright folds, whose sides face 60 degrees to the left and right of its front. */
function folded() {
	const positions: number[] = [];
	const indices: number[] = [];
	const wide = 0.15;
	const deep = wide * Math.tan(Math.PI / 3);
	for (let side = 0; side < 48; side++) {
		const from = positions.length / 3;
		const left = (side - 24) * wide;
		const [near, far] = side % 2 === 0 ? [0, deep] : [deep, 0];
		positions.push(
			left,
			0,
			near,
			left + wide,
			0,
			far,
			left + wide,
			HEIGHT,
			far,
			left,
			HEIGHT,
			near,
		);
		indices.push(from, from + 1, from + 2, from, from + 2, from + 3);
	}
	return { positions, indices };
}

/** The rings as a mesh, whose axis leans by `lean` meters for each meter up. */
function lathe(rings: readonly (readonly [number, number])[], lean: number, sides = 48) {
	const positions: number[] = [];
	const indices: number[] = [];
	for (const [ring, [y, radius]] of rings.entries())
		for (let side = 0; side <= sides; side++) {
			const angle = (side / sides) * 2 * Math.PI;
			positions.push(Math.sin(angle) * radius + lean * y, y, Math.cos(angle) * radius);
			if (ring === rings.length - 1 || side === sides) continue;
			const at = ring * (sides + 1) + side;
			indices.push(at, at + 1, at + sides + 2, at, at + sides + 2, at + sides + 1);
		}
	return { positions, indices };
}

export default defineSketch((ctx) => {
	const { scene, materials, geometry, textures, post, engine } = ctx;
	const params = new URL(import.meta.url).searchParams;
	const kind = params.get('shape') ?? 'slim';
	const shadow = params.get('show') === 'shadow';
	const shade = params.get('show') === 'shade';
	const casts = shadow || (shade && params.get('cast') !== 'off');
	const meshCasts = casts && params.get('meshcast') !== 'off';
	const hand = Number(params.get('hand') ?? 0);
	const tall = Number(params.get('tall') ?? 0);
	const tallFov = (Math.atan((HEIGHT * 120) / tall / FAR) * 360) / Math.PI;
	const above = (Number(params.get('el') ?? 0) * Math.PI) / 180;
	const around = (Number(params.get('az') ?? 0) * Math.PI) / 180;
	const toward: [number, number, number] = [
		Math.sin(around) * Math.cos(above),
		Math.sin(above),
		Math.cos(around) * Math.cos(above),
	];
	scene.setBackground('#000000');
	post.set({ toneMapping: 'none' });
	const camera = scene.createPerspectiveCamera({
		fov: shadow ? 14 : tall > 0 ? tallFov : params.get('small') === 'on' ? 24 : 6,
		near: 1,
		far: FAR * 2,
		position: shadow
			? [0, FAR, 0.01]
			: [toward[0] * FAR, HEIGHT / 2 + toward[1] * FAR, toward[2] * FAR],
		target: [0, shadow ? 0 : HEIGHT / 2, 0],
	});
	scene.setActiveCamera(camera);
	const layers = shadow ? HIDDEN : 1;
	if (shadow) {
		scene.createDirectionalLight({
			direction: [-toward[0], -toward[1], -toward[2]],
			color: '#ffffff',
			intensity: 2.5 / toward[1],
			castShadows: true,
			layers: 1 | HIDDEN,
		});
		scene.createMesh({
			mesh: geometry.box({ width: 80, height: 0.2, depth: 80 }),
			material: materials.standard({ color: '#ffffff', roughness: 1 }),
			position: [0, -0.1, 0],
			receiveShadows: true,
		});
	} else if (params.get('show') === 'light') {
		scene.createDirectionalLight({
			direction: [-Math.sin(around + 1), -0.8, -Math.cos(around + 1)],
			color: '#ffffff',
			intensity: 2,
		});
		scene.createAmbientLight({ color: '#ffffff', intensity: 0.8 });
	} else if (shade) {
		const up = (Number(params.get('sunel') ?? 49) * Math.PI) / 180;
		const side = around + (Number(params.get('sunaz') ?? 40) * Math.PI) / 180;
		const sun: [number, number, number] = [
			Math.sin(side) * Math.cos(up),
			Math.sin(up),
			Math.cos(side) * Math.cos(up),
		];
		scene.createDirectionalLight({
			direction: [-sun[0], -sun[1], -sun[2]],
			color: '#ffffff',
			intensity: 2,
			castShadows: true,
			shadow: {
				cascades: Number(params.get('cascades') ?? 1),
				distance: Number(params.get('reach') ?? 200),
				...(params.get('soft') === 'on' && { angularSize: 0.0093 }),
			},
			layers: 1 | HIDDEN,
		});
		const wall = Number(params.get('wall') ?? 0);
		if (wall > 0)
			scene
				.createMesh({
					mesh: geometry.box({ width: 40, height: 40, depth: 0.2 }),
					material: materials.standard({ color: '#ffffff' }),
					position: [sun[0] * wall, HEIGHT / 2 + sun[1] * wall, sun[2] * wall],
					castShadows: true,
					layers: HIDDEN,
				})
				.lookAt(0, HEIGHT / 2, 0);
	} else scene.createAmbientLight({ color: '#ffffff', intensity: 3 });
	const shape =
		kind === 'leafy'
			? leafy()
			: kind === 'folded'
				? folded()
				: lathe(SHAPES[kind] ?? [], kind === 'flat' ? 0.15 : 0);
	const drawsMesh = params.get('as') === 'mesh';
	const meshes =
		drawsMesh || hand > 0
			? scene.createInstances(geometry.fromArrays({ ...shape, computeNormals: true }), 1, {
					material: materials.standard({ color: '#ffffff', roughness: 1, doubleSided: true }),
					castShadows: meshCasts,
					receiveShadows: shade,
					layers,
				})
			: undefined;
	if (drawsMesh) return {};
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	shape.positions.forEach((value, at) => {
		min[at % 3] = Math.min(min[at % 3] as number, value);
		max[at % 3] = Math.max(max[at % 3] as number, value);
	});
	const bake = bakeImpostorAtlas({
		atlas: octahedralAtlas(Number(params.get('views') ?? 25)),
		texels: 128,
		// Thin leaves and narrow folds need more samples than the smooth trees.
		samples: kind === 'leafy' || kind === 'folded' ? 2 : 1,
		parts: [{ ...shape, colors: shape.positions.map(() => 1), doubleSided: true }],
		min,
		max,
	});
	const texture = (from: typeof bake.color, colorSpace: 'srgb' | 'linear') =>
		textures.fromData({
			...from,
			colorSpace,
			wrap: 'clamp',
			mipmaps: params.get('levels') !== 'off',
		});
	const cards = createImpostors(
		{ scene, materials, geometry, engine },
		{
			color: texture(bake.color, 'srgb'),
			surface: texture(bake.surface, 'linear'),
			atlas: bake.atlas,
			size: bake.size,
			offset: bake.offset,
			room: bake.room,
			depth: bake.depth,
			positions: [0, 0, 0],
			roughness: 1,
			castShadows: casts,
			receiveShadows: shade,
			layers,
		},
	);
	if (meshes && hand > 0) handOverToCards(meshes, cards.batch, hand);
	return {};
});
