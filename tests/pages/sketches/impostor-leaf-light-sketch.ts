// A round crown of loose leaves on a trunk, as its mesh with `?as=mesh` or as its card, under a sun
// that casts shadows. `?sun=` turns the camera that many degrees from the side that the sun lights,
// so 180 looks at the crown against the sun. The leaves let light through, unless `?through=off`
// leaves it out of the card.
import { defineSketch } from '@null3d/engine';
import { bakeImpostorAtlas, createImpostors, octahedralAtlas } from '@null3d/impostors';

/** The height of the crown's middle and its radius, in meters. */
const MIDDLE = 6;
const RADIUS = 3;
/** How many leaves the crown holds, and half the side of each. */
const LEAVES = 1500;
const LEAF = 0.22;
/** The trunk's radius, and the height that it reaches inside the crown. */
const TRUNK = 0.35;
/** The leaves' and the trunk's linear colors, and the light that passes through a leaf. */
const LEAF_COLOR = [0.05, 0.09, 0.02] as const;
const WOOD_COLOR = [0.2, 0.13, 0.08] as const;
const THROUGH = { share: 0.1, color: [0.74, 1, 0.28] } as const;
/** The sun's height over the ground, and the camera's distance. */
const SUN_UP = Math.PI / 5;
const FAR = 90;

interface Part {
	positions: number[];
	normals: number[];
	indices: number[];
}

/** Leaves spread evenly through a ball, each one square that faces its own way. */
function leaves(): Part {
	const part: Part = { positions: [], normals: [], indices: [] };
	let seed = 7;
	const next = () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
	for (let leaf = 0; leaf < LEAVES; leaf++) {
		const rise = next() * 2 - 1;
		const around = next() * 2 * Math.PI;
		const out = RADIUS * Math.cbrt(next());
		const level = Math.sqrt(1 - rise * rise);
		const middle = [
			Math.cos(around) * level * out,
			MIDDLE + rise * out,
			Math.sin(around) * level * out,
		] as const;
		const up = next() * 2 - 1;
		const turn = next() * 2 * Math.PI;
		const flat = Math.sqrt(1 - up * up);
		const normal = [Math.cos(turn) * flat, up, Math.sin(turn) * flat] as const;
		const a = [-Math.sin(turn), 0, Math.cos(turn)] as const;
		const b = [
			normal[1] * a[2] - normal[2] * a[1],
			normal[2] * a[0] - normal[0] * a[2],
			normal[0] * a[1] - normal[1] * a[0],
		] as const;
		const at = part.positions.length / 3;
		for (const [u, v] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		] as const) {
			for (let k = 0; k < 3; k++)
				part.positions.push(
					(middle[k] as number) + LEAF * (u * (a[k] as number) + v * (b[k] as number)),
				);
			part.normals.push(...normal);
		}
		part.indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
	}
	return part;
}

/** An open tube from the ground to the crown's middle. */
function trunk(): Part {
	const part: Part = { positions: [], normals: [], indices: [] };
	const sides = 12;
	for (let side = 0; side <= sides; side++) {
		const angle = (side / sides) * 2 * Math.PI;
		for (const y of [0, MIDDLE]) {
			part.positions.push(Math.sin(angle) * TRUNK, y, Math.cos(angle) * TRUNK);
			part.normals.push(Math.sin(angle), 0, Math.cos(angle));
		}
		if (side === sides) continue;
		const at = side * 2;
		part.indices.push(at, at + 2, at + 3, at, at + 3, at + 1);
	}
	return part;
}

export default defineSketch((ctx) => {
	const { scene, materials, geometry, textures, post, engine } = ctx;
	const params = new URL(import.meta.url).searchParams;
	const around = (Number(params.get('sun') ?? 0) * Math.PI) / 180;
	scene.setBackground('#000000');
	post.set({ toneMapping: 'none', ao: false });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 9,
			near: 1,
			far: FAR * 3,
			position: [Math.sin(around) * FAR, MIDDLE + FAR * 0.2, Math.cos(around) * FAR],
			target: [0, MIDDLE - 1.5, 0],
		}),
	);
	scene.createDirectionalLight({
		direction: [0, -Math.sin(SUN_UP), -Math.cos(SUN_UP)],
		intensity: 6,
		castShadows: true,
		shadow: { distance: FAR * 2 },
	});
	scene.createAmbientLight({ color: '#ffffff', intensity: 1.2 });
	const crown = leaves();
	const stem = trunk();
	if (params.get('as') === 'mesh') {
		const stand = (part: Part, material: ReturnType<typeof materials.standard>) =>
			scene.createMesh({
				mesh: geometry.fromArrays(part),
				material,
				castShadows: true,
				receiveShadows: true,
			});
		stand(
			crown,
			materials.standard({
				color: LEAF_COLOR,
				roughness: 1,
				doubleSided: true,
				diffuseTransmission: THROUGH.share,
				diffuseTransmissionColor: THROUGH.color,
			}),
		);
		stand(stem, materials.standard({ color: WOOD_COLOR, roughness: 1 }));
		return {};
	}
	const white = (part: Part) => part.positions.map(() => 1);
	const bake = bakeImpostorAtlas({
		atlas: octahedralAtlas(25),
		texels: 128,
		samples: 2,
		occlusion: 0.7,
		parts: [
			{
				...crown,
				colors: white(crown),
				tint: LEAF_COLOR,
				doubleSided: true,
				diffuseTransmission: THROUGH.share,
				diffuseTransmissionColor: THROUGH.color,
			},
			{ ...stem, colors: white(stem), tint: WOOD_COLOR },
		],
		min: [-RADIUS, 0, -RADIUS],
		max: [RADIUS, MIDDLE + RADIUS, RADIUS],
	});
	const texture = (from: typeof bake.color, colorSpace: 'srgb' | 'linear') =>
		textures.fromData({ ...from, colorSpace, wrap: 'clamp', mipmaps: true });
	createImpostors(
		{ scene, materials, geometry, engine },
		{
			color: texture(bake.color, 'srgb'),
			surface: texture(bake.surface, 'linear'),
			atlas: bake.atlas,
			size: bake.size,
			offset: bake.offset,
			room: bake.room,
			depth: bake.depth,
			roughness: bake.roughness,
			...(params.get('through') !== 'off' && bake.leafLight && { leafLight: bake.leafLight }),
			positions: [0, 0, 0],
			castShadows: true,
			receiveShadows: true,
		},
	);
	return {};
});
