// The add-on's own page, which the listing check opens. A river runs into a lake, both from one
// material, over a bed that rises through the water at the banks, so the soft shore, the foam, the
// caustics and the reflection all draw. The lake drains over a lip of rock into a gorge: its stream
// and the waterfall share one uneven edge, and the fall draws its spray and mist, so the check's
// gates measure the fall too. The camera swings slowly to and fro before the fall. The view from
// under the water compares the camera's place with the water in every frame, as a scene's does, and
// the allocation gate measures that path.
// The engine rests a still view, and the check's cost gate measures the frames that a running page
// draws. Orbit controls turn the camera, as they allocate nothing in a frame.
import { createOrbitControls } from '@null3d/controls';
import { defineSketch, math, type SketchContext } from '@null3d/engine';
import {
	createUnderwater,
	createWater,
	createWaterfall,
	foamMap,
	type WaterLip,
} from '../src/index.ts';

/** The lake's middle and its two radii, in meters. */
const LAKE = { x: 18, z: 0, rx: 16, rz: 12 } as const;

/** The z of the river's middle at x, and the half width of its water there. */
const middleZ = (x: number) => 1.4 * Math.sin(x * 0.12 + 0.3);
const halfWidth = (x: number) => 2.6 + 0.4 * Math.sin(x * 0.2);

/** The lip where the lake's outlet ends and the fall starts, with a notch in the rock on each side. */
const LIP: WaterLip = {
	lip: [18, -18.3],
	direction: [0, -1],
	lipForm: [
		[-1.6, 0],
		[-0.9, 0.05],
		[-0.7, -0.15],
		[-0.4, -0.12],
		[-0.3, 0.04],
		[0.8, 0],
		[1, -0.12],
		[1.6, 0],
	],
};
/** The outlet's half width and its current at the lip, and how deep the gorge lies under the water. */
const OUTLET = { halfWidth: 1.6, speed: 1.5, drop: 9 } as const;

/**
 * The camera's swing before the fall: how far it moves to each side, as a share of its distance, and
 * its speed in turns a minute.
 */
const SWING = { side: 0.6, speed: 0.7 } as const;

/** How far a point lies from the lake's middle, in radii: 1 at its shore. */
const fromLake = (x: number, z: number) => Math.hypot((x - LAKE.x) / LAKE.rx, z / LAKE.rz);

/** The height of the bed at a point: a river channel that deepens into the lake, and the gorge. */
function bed(x: number, z: number): number {
	if (z < -17) return -OUTLET.drop;
	const across = Math.abs(z - middleZ(x)) / halfWidth(x);
	const river = 1 - math.smoothstep(across, 0.9, 1.4);
	const lake = 1 - math.smoothstep(fromLake(x, z), 0.92, 1.08);
	const outlet = z < 0 ? 1 - math.smoothstep(Math.abs(x - LIP.lip[0]), 1.6, 2.6) : 0;
	return -Math.max(1.3 * river, 1.3 * lake, 0.6 * outlet);
}

/** The river's shape and the lake's, from their descriptions. */
function shapes() {
	const middle: [number, number][] = [];
	for (let x = -60; x <= 6; x += 2) middle.push([x, middleZ(x)]);
	const shore = Array.from({ length: 48 }, (_, i) => {
		const angle = (i / 48) * Math.PI * 2;
		return [LAKE.x + Math.cos(angle) * LAKE.rx, Math.sin(angle) * LAKE.rz] as [number, number];
	});
	return [
		{
			kind: 'river' as const,
			middle,
			halfWidth: middle.map(([x]) => halfWidth(x)),
			depth: 1.3,
			speed: 0.5,
		},
		{ kind: 'lake' as const, shore, depth: 1.3, shoreWidth: 3 },
		{
			kind: 'river' as const,
			middle: [[LIP.lip[0], -10], [LIP.lip[0], -14], LIP.lip] as [number, number][],
			halfWidth: OUTLET.halfWidth,
			depth: 0.4,
			speed: OUTLET.speed,
			lips: { end: LIP },
		},
	];
}

export default defineSketch(async (ctx: SketchContext) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground({ sky: { sunPosition: [0.5, 0.55, -0.7], cloudCoverage: 0.3 } });
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		near: 0.05,
		far: 600,
		position: [24, 3, -38],
		target: [18, -2.5, -17],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-0.5, -0.55, 0.7], intensity: 3, castShadows: true });
	scene.createAmbientLight({ intensity: 0.4 });
	// A bed under the water that rises through it at the banks, which the shore reads.
	const height = 90;
	const cols = 64;
	const rows = 64;
	const positions = new Float32Array((cols + 1) * (rows + 1) * 3);
	const uvs = new Float32Array((cols + 1) * (rows + 1) * 2);
	const colors = new Float32Array((cols + 1) * (rows + 1) * 4);
	for (let j = 0; j <= rows; j++)
		for (let i = 0; i <= cols; i++) {
			const x = (i / cols - 0.5) * height;
			const z = (j / rows - 0.5) * height;
			const v = j * (cols + 1) + i;
			positions.set([x, bed(x, z), z], v * 3);
			uvs.set([x / 8, z / 8], v * 2);
			// The spray keeps the ground dark and wet round the fall's foot.
			const away = Math.hypot(x - LIP.lip[0], z - LIP.lip[1] + 2);
			const dry = z < -17 ? 0.3 + 0.7 * math.smoothstep(away, 2, 8) : 1;
			colors.set([dry, dry, dry, 1], v * 4);
		}
	const indices = new Uint32Array(cols * rows * 6);
	for (let j = 0, k = 0; j < rows; j++)
		for (let i = 0; i < cols; i++) {
			const a = j * (cols + 1) + i;
			indices.set([a, a + cols + 1, a + 1, a + 1, a + cols + 1, a + cols + 2], k);
			k += 6;
		}
	scene.createMesh({
		mesh: geometry.fromArrays({ positions, uvs, colors, indices, computeNormals: true }),
		material: materials.standard({ color: '#6d675a', roughness: 1, vertexColors: true }),
		receiveShadows: true,
	});
	// A few stones where the river breaks the water, which the foam map marks.
	const stones = [-40, -22, -8, 2].map((x, i) => ({
		x,
		z: middleZ(x) + (i % 2 ? 1.2 : -1.2),
		r: 0.6,
	}));
	for (const stone of stones)
		scene.createMesh({
			mesh: geometry.sphere({ radius: stone.r, widthSegments: 8, heightSegments: 6 }),
			material: materials.standard({ color: '#7a746a', roughness: 0.9 }),
			position: [stone.x, -stone.r * 0.3, stone.z],
		});
	const water = createWater(ctx, {
		shapes: shapes(),
		foam: foamMap(ctx, stones, { origin: [-60, -8], size: [80, 16], width: 1024, height: 192 }),
	});
	const caustics: [number, number, number] = [0.5, 0.45, 0.35];
	water.setCaustics(caustics);
	const underwater = createUnderwater(ctx, camera, water);
	const air: [number, number, number] = [0.6, 0.65, 0.7];
	// The rock at the gorge's edge: a shelf under the outlet, and a bank on each side of it.
	const rock = materials.standard({ color: '#4a463f', roughness: 0.95 });
	for (const [width, top, x, edge] of [
		[7, -0.4, 0, 0.12],
		[2, 0.35, -2.55, -0.15],
		[2, 0.25, 2.55, -0.12],
	] as const)
		scene.createMesh({
			mesh: geometry.box({ width, height: OUTLET.drop + top, depth: 4 }),
			material: rock,
			position: [LIP.lip[0] + x, (top - OUTLET.drop) / 2, LIP.lip[1] + edge + 2],
			castShadows: true,
			receiveShadows: true,
		});
	// Rocks where the fall lands.
	for (const [x, z, r] of [
		[-1.5, -1.9, 0.75],
		[0.3, -2.7, 0.55],
		[1.7, -2.1, 0.85],
		[-2.6, -3, 0.45],
		[2.9, -3.3, 0.5],
	] as const)
		scene.createMesh({
			mesh: geometry.sphere({ radius: r, widthSegments: 8, heightSegments: 6 }),
			material: rock,
			position: [LIP.lip[0] + x, r * 0.2 - OUTLET.drop, LIP.lip[1] + z],
			castShadows: true,
			receiveShadows: true,
		});
	const controls = createOrbitControls(ctx, camera, {
		target: [18, -2.5, -17],
		autoRotate: true,
		autoRotateSpeed: SWING.speed,
	});
	const fall = await createWaterfall(ctx, {
		...LIP,
		...OUTLET,
	});
	return {
		onUpdate(dt: number) {
			// A slow swing before the fall, so every frame submits a draw.
			const side = Math.sin(controls.getAzimuthalAngle());
			if (Math.abs(side) > SWING.side) controls.autoRotateSpeed = -Math.sign(side) * SWING.speed;
			controls.update(dt);
			water.update();
			underwater.update(air, caustics);
		},
		onLateUpdate() {
			fall.update();
		},
	};
});
