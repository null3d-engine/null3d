// One tree of revolution, as its mesh or as its card, from a camera `?el=` degrees above the level
// and `?az=` degrees around it. `?shape=` picks a slim cypress, a cone on a trunk, or a flat crown
// on a leaning trunk. The tree is white under even light on black, so a test can read its outline.
// `?show=shadow` hides the tree and draws its shadow on white ground from straight above, with the
// sun at those angles in the camera's place. `?show=light` lights the tree by a sun beside the camera.
import { defineSketch } from '@null3d/engine';
import { bakeImpostorAtlas, createImpostors, octahedralAtlas } from '@null3d/impostors';

/** The tree's height, in meters. */
const HEIGHT = 10;
/** The camera's distance, far enough that the view directions hardly differ over the tree. */
const FAR = 120;
/** The layer that the sun sees and the camera does not. */
const HIDDEN = 2;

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
	const { scene, materials, geometry, textures, post } = ctx;
	const params = new URL(import.meta.url).searchParams;
	const kind = params.get('shape') ?? 'slim';
	const shadow = params.get('show') === 'shadow';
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
		fov: shadow ? 14 : 6,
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
			direction: [-Math.sin(around + 1), -0.4, -Math.cos(around + 1)],
			color: '#ffffff',
			intensity: 2,
		});
		scene.createAmbientLight({ color: '#ffffff', intensity: 0.8 });
	} else scene.createAmbientLight({ color: '#ffffff', intensity: 3 });
	const shape = lathe(SHAPES[kind] ?? [], kind === 'flat' ? 0.15 : 0);
	if (params.get('as') === 'mesh') {
		scene.createMesh({
			mesh: geometry.fromArrays({ ...shape, computeNormals: true }),
			material: materials.standard({ color: '#ffffff', roughness: 1, doubleSided: true }),
			castShadows: shadow,
			layers,
		});
		return {};
	}
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	shape.positions.forEach((value, at) => {
		min[at % 3] = Math.min(min[at % 3] as number, value);
		max[at % 3] = Math.max(max[at % 3] as number, value);
	});
	const bake = bakeImpostorAtlas({
		atlas: octahedralAtlas(25),
		texels: 128,
		parts: [{ ...shape, colors: shape.positions.map(() => 1), doubleSided: true }],
		min,
		max,
	});
	const texture = (from: typeof bake.color, colorSpace: 'srgb' | 'linear') =>
		textures.fromData({ ...from, colorSpace, wrap: 'clamp', mipmaps: false });
	createImpostors(
		{ scene, materials, geometry },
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
			castShadows: shadow,
			layers,
		},
	);
	return {};
});
