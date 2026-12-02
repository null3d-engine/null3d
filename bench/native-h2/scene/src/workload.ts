// The scene benchmark's workload: one sketch-shaped scene that exercises every per-frame path the
// analysis note names, built through the engine's real scene API. The motion and camera paths come
// from bench/scenes/spec.ts, so the shapes match the browser benchmark scenes.

import type {
	Group,
	InstanceBatch,
	Material,
	Object3D,
	PerspectiveCamera,
	Scene,
} from '../../../../packages/engine/src/scene/scene';
import type { SketchContext } from '../../../../packages/engine/src/sketch/define-sketch';
import { createS1, S1_BOB_HEIGHT, type S1Data, s1Camera } from '../../../scenes/spec';

/** Which frame shape a run measures: the moving stress, or Creek's steady frame. */
export type WorkloadShape = 'move' | 'creek';

/** One run's scene: the objects that move, the toggle, the batch, the camera and the property target. */
export interface Workload {
	shape: WorkloadShape;
	n: number;
	m: number;
	objects: Object3D[];
	batch: InstanceBatch;
	batches: InstanceBatch[];
	toggle: Group;
	propertyTarget: Group;
	camera: PerspectiveCamera;
	batchData: S1Data;
	objectData: S1Data;
	positions: Float32Array;
	rotations: Float32Array;
	scales: Float32Array;
	cameraPosition: Float32Array;
	cameraTarget: Float32Array;
	/** The scene, for the background write of a Creek-sized frame. */
	scene: Scene;
	/** The materials whose uniforms a Creek-sized frame writes. */
	uniformMaterials: Material[];
	/** The absolute sketch time, in seconds, accumulated from the frame steps. */
	elapsed: number;
	frames: number;
	visible: boolean;
}

/**
 * Builds the workload through the context's own scene. The meshes and materials are shared, the
 * objects are dynamic so their setters mark rows, the batch is dynamic so its rows upload whole,
 * and one extra group takes the structural toggle and the property track.
 */
export function buildWorkload(context: SketchContext, n: number, m: number): Workload {
	const mesh = context.geometry.box({ levels: false });
	const material = context.materials.standard({ color: '#4a8cff' });
	const objects: Object3D[] = [];
	for (let i = 0; i < n; i++)
		objects.push(context.scene.createMesh({ mesh, material, dynamic: true, name: `object-${i}` }));
	const toggle = context.scene.createGroup({ name: 'toggle' });
	const propertyTarget = context.scene.createGroup({ name: 'animated' });
	const batch = context.scene.createInstances(mesh, m, { material, dynamic: true });
	const camera = context.scene.createPerspectiveCamera({ fov: 60, near: 0.1, far: 1000 });
	context.scene.setActiveCamera(camera);
	context.scene.animateProperty(propertyTarget, 'position', {
		times: [0, 5, 10],
		values: [0, 0, 0, 0, 6, 0, 0, 0, 0],
		loop: true,
	});
	return {
		shape: 'move',
		n,
		m,
		objects,
		batch,
		batches: [batch],
		toggle,
		propertyTarget,
		camera,
		batchData: createS1(m, 11),
		objectData: createS1(n, 12),
		positions: batch.positions,
		rotations: batch.rotations,
		scales: batch.scales,
		cameraPosition: new Float32Array(3),
		cameraTarget: new Float32Array(3),
		scene: context.scene,
		uniformMaterials: [],
		elapsed: 0,
		frames: 0,
		visible: true,
	};
}

/** Creek's scene shape at High with the grown garden, from `notes/h2-creek-profile.md`. */
export const CREEK = {
	/** Scene objects, the 41 instanced batches among them. */
	sceneObjects: 67,
	/** Drawable mesh objects: six scene meshes, three water meshes, twelve particle systems. */
	drawables: 21,
	lights: 4,
	batches: 41,
	/** Rows that culling can see. */
	activeRows: 5990,
	/** Rows that the batches allocate. */
	allocatedRows: 7190,
	/** Scene API writes in a settled fixed mood: 19 sway, six cloud, one water, one background. */
	uniformWrites: 27,
} as const;

/**
 * Every instanced batch of Creek at High: its allocated rows and the active rows that draw. Six
 * pebble batches allocate a thousand rows each and draw eight hundred; every other batch draws all
 * it allocates. The rows are the profile's part counts, in its own order.
 */
export const CREEK_BATCHES: readonly { allocated: number; active: number }[] = [
	...Array.from({ length: 6 }, () => ({ allocated: 1000, active: 800 })),
	// Broken creek rock, two shapes.
	{ allocated: 52, active: 52 },
	{ allocated: 52, active: 52 },
	// Bank stones, three boulder models.
	{ allocated: 31, active: 31 },
	{ allocated: 31, active: 31 },
	{ allocated: 30, active: 30 },
	// Rim fringe.
	{ allocated: 108, active: 108 },
	// Step side walls.
	{ allocated: 148, active: 148 },
	// Terrace wall stones, two shapes.
	{ allocated: 59, active: 59 },
	{ allocated: 59, active: 59 },
	// Garden rocks and the ledge ring.
	{ allocated: 31, active: 31 },
	{ allocated: 31, active: 31 },
	// Garden parts: slab, statue, gate, dragon, lantern.
	{ allocated: 2, active: 2 },
	{ allocated: 2, active: 2 },
	{ allocated: 2, active: 2 },
	{ allocated: 2, active: 2 },
	{ allocated: 1, active: 1 },
	// Plants: eight tree-part batches then eleven ground-plant batches.
	{ allocated: 3, active: 3 },
	{ allocated: 3, active: 3 },
	{ allocated: 2, active: 2 },
	{ allocated: 2, active: 2 },
	{ allocated: 5, active: 5 },
	{ allocated: 5, active: 5 },
	{ allocated: 19, active: 19 },
	{ allocated: 17, active: 17 },
	{ allocated: 16, active: 16 },
	{ allocated: 16, active: 16 },
	{ allocated: 11, active: 11 },
	{ allocated: 11, active: 11 },
	{ allocated: 22, active: 22 },
	{ allocated: 22, active: 22 },
	{ allocated: 40, active: 40 },
	{ allocated: 40, active: 40 },
	{ allocated: 21, active: 21 },
	{ allocated: 102, active: 102 },
	{ allocated: 192, active: 192 },
];

/** The background a Creek-sized frame writes, as one tuple that the update reuses. */
const CREEK_BACKGROUND = [0.05, 0.08, 0.15] as const;

/** The rows of one batch, placed once in a deterministic ring around the valley floor. */
function placeRows(batch: InstanceBatch, index: number): void {
	const positions = batch.positions;
	const rotations = batch.rotations;
	const scales = batch.scales;
	for (let r = 0; r < batch.count; r++) {
		const angle = (r * 2.399963 + index * 1.7) % (Math.PI * 2);
		const radius = 4 + ((r * 37 + index * 11) % 90);
		const b = r * 3;
		positions[b] = Math.cos(angle) * radius;
		positions[b + 1] = ((r * 13 + index) % 7) * 0.25;
		positions[b + 2] = Math.sin(angle) * radius;
		const half = angle * 0.5;
		rotations[r * 4] = 0;
		rotations[r * 4 + 1] = Math.sin(half);
		rotations[r * 4 + 2] = 0;
		rotations[r * 4 + 3] = Math.cos(half);
		const scale = 0.7 + ((r * 7 + index) % 5) * 0.1;
		scales[b] = scale;
		scales[b + 1] = scale;
		scales[b + 2] = scale;
	}
	// Creek places every row once and marks the batch once; no row moves in a steady frame.
	batch.markDirty();
}

/**
 * Builds Creek's shape through the context's own scene: 26 drawable objects and lights, 41 static
 * instance batches and one camera. The particle systems are static meshes here, because this
 * harness measures the scene layer and not the particle API. Every row is placed once, as Creek
 * places it, so only the camera and the uniform writes run in a steady frame.
 */
export function buildCreekWorkload(context: SketchContext): Workload {
	const mesh = context.geometry.box({ levels: false });
	const material = context.materials.standard({ color: '#4a8cff' });
	const objects: Object3D[] = [];
	for (let i = 0; i < CREEK.drawables; i++) {
		const angle = (i * 2.399963) % (Math.PI * 2);
		const radius = 12 + i * 3.5;
		objects.push(
			context.scene.createMesh({
				mesh,
				material,
				name: `drawable-${i}`,
				position: [Math.cos(angle) * radius, i % 5, Math.sin(angle) * radius],
			}),
		);
	}
	context.scene.createDirectionalLight({
		direction: [-0.4, -1, -0.25],
		intensity: 2,
		castShadows: true,
		shadow: { cascades: 2 },
	});
	for (let i = 0; i < 3; i++) context.scene.createHemisphereLight({ intensity: 1 });
	const batches: InstanceBatch[] = [];
	for (const [index, rows] of CREEK_BATCHES.entries()) {
		const batch = context.scene.createInstances(mesh, rows.allocated, { material });
		batch.setActiveCount(rows.active);
		placeRows(batch, index);
		batches.push(batch);
	}
	// One material for each of the 19 swaying plants, the two clouds and the water.
	const uniformMaterials: Material[] = [];
	for (let i = 0; i < 22; i++)
		uniformMaterials.push(context.materials.standard({ color: '#6a9a4a' }));
	const camera = context.scene.createPerspectiveCamera({ fov: 45, near: 0.05, far: 2000 });
	context.scene.setActiveCamera(camera);
	const first = batches[0] as InstanceBatch;
	return {
		shape: 'creek',
		n: CREEK.sceneObjects,
		m: CREEK.activeRows,
		objects,
		batch: first,
		batches,
		toggle: context.scene.createGroup({ name: 'toggle' }),
		propertyTarget: context.scene.createGroup({ name: 'animated' }),
		camera,
		batchData: createS1(1, 11),
		objectData: createS1(1, 12),
		positions: first.positions,
		rotations: first.rotations,
		scales: first.scales,
		cameraPosition: new Float32Array(3),
		cameraTarget: new Float32Array(3),
		scene: context.scene,
		uniformMaterials,
		elapsed: 0,
		frames: 0,
		visible: true,
	};
}

/** Whether a frame writes the structural command, and how many records it writes. */
export interface UpdateOptions {
	toggle: boolean;
	/** The setVisible records written per frame; the main workload writes one. */
	toggleRecords?: number;
}

/**
 * Writes each frame's motion: every object's transform, every batch row, the structural toggle and
 * the camera. The callback receives the frame's step in seconds, which it adds to the absolute
 * sketch time, because the S1 motion and camera paths take absolute time. It allocates nothing, so
 * the measured phase holds only the engine's own work.
 */
export function makeUpdate(workload: Workload, options: UpdateOptions): (step: number) => void {
	const {
		n,
		m,
		objects,
		batch,
		toggle,
		camera,
		objectData,
		batchData,
		positions,
		rotations,
		scales,
		cameraPosition,
		cameraTarget,
	} = workload;
	const { base, phase, speed, spin } = objectData;
	const baseRows = batchData.base;
	const phaseRows = batchData.phase;
	const speedRows = batchData.speed;
	const spinRows = batchData.spin;
	const creek = workload.shape === 'creek';
	return (step: number) => {
		workload.elapsed += step;
		const seconds = workload.elapsed;
		if (creek) {
			// Creek's steady frame moves nothing and writes uniforms, the background and the camera.
			const materials = workload.uniformMaterials;
			const sway = 0.5 + 0.2 * Math.sin(seconds * 0.7);
			for (let i = 0; i < 19; i++) materials[i]?.setUniform('opacity', sway);
			for (let i = 19; i < 21; i++) {
				const cloud = materials[i];
				cloud?.setUniform('opacity', 0.8 + 0.05 * Math.sin(seconds + i));
				cloud?.setUniform('roughness', 0.5 + 0.1 * Math.sin(seconds + i));
				cloud?.setUniform('metalness', 0.1);
			}
			materials[21]?.setUniform('opacity', 0.8);
			workload.scene.setBackground(CREEK_BACKGROUND);
			s1Camera(seconds, cameraPosition, cameraTarget);
			camera.setPosition(
				cameraPosition[0] as number,
				cameraPosition[1] as number,
				cameraPosition[2] as number,
			);
			camera.lookAt(
				cameraTarget[0] as number,
				cameraTarget[1] as number,
				cameraTarget[2] as number,
			);
			workload.frames++;
			return;
		}
		for (let i = 0; i < n; i++) {
			const b = i * 3;
			const speedHere = speed[i] as number;
			const position =
				(base[b + 1] as number) +
				S1_BOB_HEIGHT * Math.sin(speedHere * seconds + (phase[i] as number));
			objects[i]?.setPosition(base[b] as number, position, base[b + 2] as number);
			objects[i]?.setRotationEuler(0, (spin[i] as number) * seconds, 0);
			const scale = 1 + 0.15 * Math.sin(speedHere * seconds * 0.5);
			objects[i]?.setScale(scale, 1, 1);
		}
		for (let r = 0; r < m; r++) {
			const b = r * 3;
			positions[b] = baseRows[b] as number;
			positions[b + 1] =
				(baseRows[b + 1] as number) +
				S1_BOB_HEIGHT * Math.sin((speedRows[r] as number) * seconds + (phaseRows[r] as number));
			positions[b + 2] = baseRows[b + 2] as number;
			const half = 0.5 * (spinRows[r] as number) * seconds;
			rotations[r * 4] = 0;
			rotations[r * 4 + 1] = Math.sin(half);
			rotations[r * 4 + 2] = 0;
			rotations[r * 4 + 3] = Math.cos(half);
			const scale = 1 + 0.15 * Math.sin((speedRows[r] as number) * seconds * 0.5);
			scales[b] = scale;
			scales[b + 1] = 1;
			scales[b + 2] = 1;
		}
		batch.markDirty();
		if (options.toggle) {
			const records = options.toggleRecords ?? 1;
			for (let k = 0; k < records; k++) {
				workload.visible = !workload.visible;
				toggle.setVisible(workload.visible);
			}
		}
		s1Camera(seconds, cameraPosition, cameraTarget);
		camera.setPosition(
			cameraPosition[0] as number,
			cameraPosition[1] as number,
			cameraPosition[2] as number,
		);
		camera.lookAt(cameraTarget[0] as number, cameraTarget[1] as number, cameraTarget[2] as number);
		workload.frames++;
	};
}

/**
 * A checksum of every component of the object arrays, the batch rows, and, where the caller gives
 * one, the composed world matrices. `withTime` folds in the absolute sketch time, for the recorded
 * determinism check; the motion check leaves it out, so a frozen scene cannot pass by time alone.
 */
export function checksum(
	workload: Workload,
	views: { positions: Float32Array; rotations: Float32Array; scales: Float32Array },
	worldHash = 0,
	withTime = false,
): number {
	let hash = 2166136261;
	const bits = new Uint32Array(1);
	const floats = new Float32Array(bits.buffer);
	const mix = (value: number) => {
		floats[0] = value;
		hash ^= bits[0] as number;
		hash = Math.imul(hash, 16777619);
	};
	const every = (array: Float32Array) => {
		for (let i = 0; i < array.length; i++) mix(array[i] as number);
	};
	every(views.positions);
	every(views.rotations);
	every(views.scales);
	every(workload.positions);
	every(workload.rotations);
	every(workload.scales);
	mix(worldHash >>> 0);
	if (withTime) mix(workload.elapsed);
	return hash >>> 0;
}

/** A checksum of the camera pose that the update wrote, for the still frame's motion check. */
export function cameraStamp(workload: Workload): number {
	let hash = 2166136261;
	const bits = new Uint32Array(1);
	const floats = new Float32Array(bits.buffer);
	for (const array of [workload.cameraPosition, workload.cameraTarget])
		for (let i = 0; i < array.length; i++) {
			floats[0] = array[i] as number;
			hash ^= bits[0] as number;
			hash = Math.imul(hash, 16777619);
		}
	return hash >>> 0;
}
