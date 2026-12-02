// The scene benchmark's workload: one sketch-shaped scene that exercises every per-frame path the
// analysis note names, built through the engine's real scene API. The motion and camera paths come
// from bench/scenes/spec.ts, so the shapes match the browser benchmark scenes.

import type {
	Group,
	InstanceBatch,
	Object3D,
	PerspectiveCamera,
} from '../../../../packages/engine/src/scene/scene';
import type { SketchContext } from '../../../../packages/engine/src/sketch/define-sketch';
import { createS1, S1_BOB_HEIGHT, type S1Data, s1Camera } from '../../../scenes/spec';

/** One run's scene: the objects that move, the toggle, the batch, the camera and the property target. */
export interface Workload {
	n: number;
	m: number;
	objects: Object3D[];
	batch: InstanceBatch;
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
		n,
		m,
		objects,
		batch,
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
	return (step: number) => {
		workload.elapsed += step;
		const seconds = workload.elapsed;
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
