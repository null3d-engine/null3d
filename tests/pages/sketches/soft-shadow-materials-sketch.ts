// Soft sun shadows on each kind of material, whose shaders take the soft edges in turn. Tiles lie
// side by side under one long beam: the standard material, one with a texture in every common map,
// instances, a double-sided card and a custom material's stripes. The beam rises from left to
// right, so its shadow is sharp on the first tile and widest on the last, and must run across the
// seams unbroken. ?angle= sets the sun's angular size in radians. ?later= sets it that many frames
// after the first instead, so the frames before show edges of a fixed width.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const ANGLE = Number(params.get('angle') ?? 0.02);
const LATER = Number(params.get('later') ?? 0);
/** The length of each tile along the beam, and across it, in meters. */
const TILE = [2, 6] as const;

/** Stripes along the ground, over the material's own look. */
const STRIPES = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor *= mix(0.6, 1.0, step(0.5, fract(input.uv.x * 6.0)));
    return s;
}
`;

export default defineSketch(({ scene, materials, geometry, textures, quality }) => {
	quality.set({ shadowFilter: 3, farCascadeInterval: 1, softShadowSamples: 24 });
	scene.setBackground('#9fb4c8');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 8, 9], target: [0, 0, 0.4] }),
	);
	const shadow = { cascades: 2, mapSize: 2048, distance: 40 };
	const sun = scene.createDirectionalLight({
		direction: [0, -0.8, 0.6],
		intensity: 3,
		castShadows: true,
		shadow: LATER > 0 ? shadow : { ...shadow, angularSize: ANGLE },
	});
	scene.createAmbientLight({ color: '#b8cce6', intensity: 0.6 });

	const texels = (at: (x: number, y: number) => readonly [number, number, number]) => {
		const data = new Uint8Array(32 * 32 * 4);
		for (let k = 0; k < 32 * 32; k++) data.set([...at(k % 32, k >> 5), 255], k * 4);
		return data;
	};
	const texture = (data: Uint8Array, colorSpace: 'srgb' | 'linear') =>
		textures.fromData({ width: 32, height: 32, data, colorSpace, wrap: 'repeat' });
	const checks = texture(
		texels((x, y) => (((x >> 3) + (y >> 3)) % 2 ? [200, 190, 170] : [160, 150, 140])),
		'srgb',
	);
	const grooves = texture(
		texels((x) => [128 + Math.round(40 * Math.sin((x * Math.PI) / 4)), 128, 240]),
		'linear',
	);
	const plain = texture(
		texels(() => [255, 220, 0]),
		'linear',
	);
	const black = texture(
		texels(() => [0, 0, 0]),
		'srgb',
	);

	const [length, width] = TILE;
	const slab = geometry.box({ width: length, height: 0.2, depth: width });
	const card = geometry.plane({ width: length, height: width });
	const place = (k: number, y: number): [number, number, number] => [(k - 2) * length, y, 0];
	const receiveShadows = true;
	const color = '#b9b4aa';
	scene.createMesh({
		mesh: slab,
		material: materials.standard({ color, roughness: 0.9 }),
		position: place(0, -0.1),
		receiveShadows,
	});
	scene.createMesh({
		mesh: slab,
		material: materials.standard({
			map: checks,
			normalMap: grooves,
			metalnessRoughnessMap: plain,
			aoMap: plain,
			emissiveMap: black,
			emissive: '#ffffff',
		}),
		position: place(1, -0.1),
		receiveShadows,
	});
	const parts = scene.createInstances(geometry.box({ width: 0.5, height: 0.2, depth: width }), 4, {
		material: materials.standard({ color, roughness: 0.9 }),
		receiveShadows,
	});
	for (let k = 0; k < 4; k++) {
		parts.positions.set([(k - 1.5) * 0.5, -0.1, 0], k * 3);
		parts.rotations.set([0, 0, 0, 1], k * 4);
		parts.scales.set([1, 1, 1], k * 3);
	}
	parts.markDirty();
	scene.createMesh({
		mesh: card,
		material: materials.standard({ color, roughness: 0.9, doubleSided: true }),
		position: place(3, 0),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows,
	});
	scene.createMesh({
		mesh: slab,
		material: materials.shader({ wgsl: STRIPES, color, roughness: 0.9 }),
		position: place(4, -0.1),
		receiveShadows,
	});
	const red = materials.standard({ color: '#c8503c', roughness: 0.7 });
	const rise = Math.atan2(5, 11);
	scene.createMesh({
		mesh: geometry.box({ width: 12.4, height: 0.35, depth: 0.35 }),
		material: red,
		position: [0, 2.7, -3.2],
		rotation: [0, 0, Math.sin(rise / 2), Math.cos(rise / 2)],
		castShadows: true,
	});
	let frames = 0;
	return {
		onUpdate() {
			if (++frames === LATER) sun.setShadow({ angularSize: ANGLE });
		},
	};
});
