// Calls every function of the core in an order that its own rules allow, so that the comparison of
// the two bindings covers the calls that the recorded sketches do not make. Each part starts an
// engine of its own, and ends it, so one process also restarts engines of different kinds.

import * as C from '../../packages/engine/src/generated/core';
import {
	FORMAT_RG11B10_UFLOAT,
	FORMAT_RGBA16_FLOAT,
} from '../../packages/engine/src/generated/gpu';
import { lightImageHalves } from '../../packages/engine/src/scene/light-images';
import type { CoreGlue } from '../../packages/engine/src/shared/core';
import type { GpuPath } from '../../packages/engine/src/shared/tier';
import type { Recorder } from './recorder';

type Numbers = readonly number[];

const CANVAS = [1280, 720] as const;
const STEP_US = 16_667;
/** The command that creates a visible object. */
const CREATE = C.COMMAND_CREATE | (C.FLAG_VISIBLE << 8);
const SLOT_MASK = (1 << C.HANDLE_SLOT_BITS) - 1;

/** How a part's engine starts, as the places of `initEngine` that differ between parts. */
interface Start {
	webgl2: boolean;
	directDraws?: boolean;
	largeWorld?: boolean;
	objects?: number;
	antialias?: number;
}

/** One engine of a recording, with the few helpers that the parts share. */
class Stage {
	readonly glue: CoreGlue;
	private frame = 0;

	constructor(
		readonly recorder: Recorder,
		readonly start: Start,
	) {
		this.glue = recorder.glue;
		const { webgl2, directDraws = false, largeWorld = false, objects = 0, antialias = 1 } = start;
		const code = this.glue.initEngine(
			0,
			objects,
			64,
			4096,
			webgl2 ? 0 : 256 << 20,
			webgl2,
			webgl2 ? C.CAPABILITY_MULTI_DRAW | C.CAPABILITY_FLOAT16_TARGETS : 0,
			4096,
			webgl2 ? FORMAT_RG11B10_UFLOAT : FORMAT_RGBA16_FLOAT,
			webgl2,
			antialias,
			false,
			true,
			!webgl2,
			0,
			1,
			false,
			largeWorld,
			!webgl2 && !directDraws,
			directDraws,
			webgl2 ? 16 : 32,
		);
		if (code !== 0) throw new Error(`the engine did not start: ${code}`);
		this.glue.allowMotion(true, true);
	}

	/** Writes 64-bit floats where a call takes its values. */
	values(...numbers: Numbers): void {
		this.put(this.glue.callValues(), new Float64Array(numbers));
	}

	/** Writes `data` at an address of the core. */
	put(address: number, data: Float32Array | Float64Array | Uint32Array | Uint16Array): void {
		if (address === 0) throw new Error(`no address: error ${this.glue.lastErrorCode()}`);
		this.recorder
			.bytes(address, data.byteLength)
			.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
	}

	/** Stages words for the next call, floats and whole numbers in one list. */
	stage(...lists: (Float32Array | Uint32Array)[]): void {
		const words = new Uint32Array(lists.reduce((sum, list) => sum + list.length, 0));
		let at = 0;
		for (const list of lists) {
			words.set(new Uint32Array(list.buffer, list.byteOffset, list.length), at);
			at += list.length;
		}
		this.put(this.glue.animationStaging(words.length), words);
	}

	/** Gives the core changes for its next frame, four words each. */
	commands(...records: Numbers[]): void {
		const { glue } = this;
		const write = glue.commandRing(C.RING_FIELD_WRITE_INDEX);
		const at = new Uint32Array(this.recorder.bytes(write, 4).slice().buffer)[0] as number;
		const ring = this.recorder.bytes(glue.commandRing(C.RING_FIELD_RECORDS), 4096 * 16);
		for (const [k, record] of records.entries())
			ring.set(new Uint8Array(new Uint32Array(record).buffer), ((at + k) % 4096) * 16);
		this.put(write, new Uint32Array([at + records.length]));
	}

	/** Creates an object with a mesh and a material, at a place. */
	object(mesh: number, material: number, x: number, y: number, z: number): number {
		const { glue } = this;
		const handle = glue.reserveObject();
		const slot = handle & SLOT_MASK;
		this.place(slot, x, y, z);
		this.commands([CREATE, handle, 0, mesh], [C.COMMAND_SET_MATERIAL, handle, material, 0]);
		glue.moveMaterialUser(0, material);
		return handle;
	}

	/** Writes the place, rotation and size of the object in a slot. */
	place(slot: number, x: number, y: number, z: number, scale = 1): void {
		const { glue, recorder } = this;
		const write = (field: number, values: number[], Type: typeof Float32Array) =>
			recorder
				.bytes(glue.sceneArrays(field), (slot + 1) * values.length * Type.BYTES_PER_ELEMENT)
				.set(
					new Uint8Array(new Type(values).buffer),
					slot * values.length * Type.BYTES_PER_ELEMENT,
				);
		write(C.SCENE_FIELD_POSITIONS, [x, y, z], Float32Array);
		write(C.SCENE_FIELD_ROTATIONS, [0, 0, 0, 1], Float32Array);
		write(C.SCENE_FIELD_SCALES, [scale, scale, scale], Float32Array);
		write(C.SCENE_FIELD_LOCAL_RADII, [1.5], Float32Array);
	}

	/** A camera at `z` that looks along the negative z axis. */
	camera(x: number, y: number, z: number): number {
		const { glue } = this;
		const handle = glue.reserveObject();
		this.place(handle & SLOT_MASK, x, y, z);
		this.commands([CREATE, handle, 0, 0]);
		this.values(60, 0.1, 500, 0, 0);
		glue.setPerspectiveCamera(handle, 1, 0);
		return handle;
	}

	/** Runs one frame, as the sketch's runner does, and returns its number. */
	draw(): number {
		const { glue } = this;
		const frame = ++this.frame;
		const last = frame - 1;
		const [width, height] = CANVAS;
		glue.prepareJobs();
		glue.beginFrame(frame, (last * STEP_US) / 1000, last === 0 ? 0 : STEP_US, true);
		glue.updateTransforms();
		glue.updateAnimations(STEP_US);
		glue.updateLateTransforms();
		glue.updateBatches(frame);
		glue.cellsRefused();
		glue.syncTextures(1000, last);
		glue.cullFrame(frame, width, height, 1000, last, last);
		const code = glue.recordFrame(frame, width, height, 1000, last, last);
		if (code !== 0) throw new Error(`frame ${frame} failed: ${code}, ${glue.lastErrorDetail(0)}`);
		glue.visibleEntries(frame);
		glue.occludedEntries(frame);
		glue.patchRanges(frame);
		glue.drawTablesRebuilt();
		glue.drawListAddress(frame & 1);
		glue.drawListWords(frame);
		glue.frameRests();
		return frame;
	}

	end(): void {
		this.glue.destroyEngine();
	}
}

const floats = (...values: Numbers) => new Float32Array(values);
const words = (...values: Numbers) => new Uint32Array(values);

/** Stops the recording where a call gave nothing, so that each call is seen to do its work. */
function expect(what: string, value: number | boolean | string): void {
	if (!value) throw new Error(`${what} gave ${JSON.stringify(value)}`);
}

/** A box, and a material of the standard shading with one color. */
function boxAndMaterial({ glue }: Stage): [number, number] {
	const mesh = glue.createShapeMesh(C.SHAPE_BOX, 1, 1.5, 2, 2, 2, 2, 0, 0);
	const material = glue.createMaterial(0, 0, 0.25, 0.5, 0.75, 1, 0, 0, 0, 0);
	return [mesh, material];
}

/** A grid of `n` by `n` quads with normals, made from arrays, so that it has patches and levels. */
function gridMesh(stage: Stage, n: number, cards = false): { mesh: number; indices: Uint32Array } {
	const { glue } = stage;
	const side = n + 1;
	const positions = new Float32Array(side * side * 3);
	const normals = new Float32Array(side * side * 3);
	for (let k = 0; k < side * side; k++) {
		const [x, y] = [k % side, Math.floor(k / side)];
		positions.set([x / n - 0.5, y / n - 0.5, Math.sin(x * 0.7) * 0.05], k * 3);
		normals.set([0, 0, 1], k * 3);
	}
	const indices = new Uint32Array(n * n * 6);
	for (let q = 0; q < n * n; q++) {
		const a = Math.floor(q / n) * side + (q % n);
		indices.set([a, a + 1, a + side, a + 1, a + side + 1, a + side], q * 6);
	}
	// A card's vertices each name the middle that the card turns and grows around.
	const targets = new Float32Array(cards ? side * side * 4 : 0).map((_, k) => (k % 4) / 8);
	const data = new Uint32Array(positions.length * 2 + targets.length + indices.length);
	let at = 0;
	for (const array of [positions, normals, targets, indices]) {
		data.set(new Uint32Array(array.buffer), at);
		at += array.length;
	}
	stage.put(glue.meshArrays(data.length), data);
	const layout =
		C.MESH_ARRAYS_NORMALS |
		C.MESH_ARRAYS_INDICES |
		(cards ? C.MESH_ARRAYS_TARGETS | C.MESH_ARRAYS_CARDS : 0);
	const mesh = glue.createMeshFromArrays(side * side, indices.length, layout, 0, 0, 0);
	return { mesh, indices };
}

/** Calls that work while the last error is clear, and the page's shader-list switch. */
function basics(stage: Stage): void {
	const { glue } = stage;
	expect('engineVersion', glue.engineVersion());
	glue.isThreadedBuild();
	glue.lastErrorDetail(0);
	glue.renderGraphMessage();
	glue.setListsFades(true);
	glue.setListsFades(false);
}

/** Meshes: their parts, levels, patches, trees, changes and end. */
function meshes(stage: Stage): void {
	const { glue } = stage;
	const [box, material] = boxAndMaterial(stage);
	const { mesh, indices } = gridMesh(stage, 8);
	stage.camera(0, 0, 6);
	stage.object(box, material, -1, 0, 0);
	stage.object(mesh, material, 1, 0.5, 0);
	glue.meshFormat(mesh);
	expect('meshPlanningPart', glue.meshPlanningPart(mesh, 0));
	glue.pairLight(mesh, material);
	glue.lastErrorCode();

	stage.stage(indices.slice(0, 96));
	const level = glue.createLevelMesh(mesh, 96);
	stage.stage(words(level), floats(0.2), words(0), words(0));
	glue.setMeshLevels(mesh, 1, 0);
	expect('hasLevels', glue.hasLevels());
	glue.watchStageLevels(mesh);
	stage.draw();
	expect('meshMemoryBytes', glue.meshMemoryBytes());
	glue.stageLevelPicks(mesh);
	glue.stageBandPicks(mesh);
	glue.stageFrames(mesh);
	glue.unwatchStageLevels(mesh);

	const half = indices.length / 2;
	const piece = (triangles: number, y: number) => [
		words(triangles),
		floats(0, y, 0, 0.8),
		floats(0, 0, 1, 1),
	];
	const other = gridMesh(stage, 8);
	stage.stage(...piece(half / 3, -0.25), ...piece(half / 3, 0.25));
	expect('setMeshPieces', glue.setMeshPieces(other.mesh, 2, 0));
	stage.stage(...piece(half / 3, -0.25), ...piece(half / 3, 0.25), indices);
	glue.setMeshPieceList(other.mesh, 2, 0, indices.length);
	stage.stage(...piece(half / 3, -0.25), ...piece(half / 3, 0.25), indices);
	expect('createSplitLevel', glue.createSplitLevel(other.mesh, 2, 0, indices.length));

	stage.stage(indices.slice().reverse());
	glue.replaceMeshIndices(mesh, indices.length);
	const corners = new Float32Array(81 * 3).map((_, k) => ((k * 37) % 81) / 81 - 0.5);
	stage.stage(corners.subarray(0, 30));
	glue.updateVertices(mesh, 0, 3, 5, 10);
	stage.stage(
		floats(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1),
		words(0, 1, 2, 0, 3, 1, 1, 3, 2, 2, 3, 0),
	);
	expect('setMeshBlocker', glue.setMeshBlocker(box, 4, 12));
	stage.stage(words(1, 2, 3, 4));
	glue.setMeshBvh(mesh, 16);

	const patched = gridMesh(stage, 8);
	const patch = (first: number, count: number, parent: number, error: number) => [
		floats(0, 0, 0, 1),
		words(first, count, parent),
		floats(error),
	];
	stage.stage(...patch(0, half, 0, 0), ...patch(half, half, 0, 0), indices);
	glue.setMeshPatches(patched.mesh, 2, indices.length, 0);
	stage.stage(...patch(0, half, 1, 0), indices.slice(0, half));
	glue.appendMeshPatches(patched.mesh, 1, half);

	const cards = gridMesh(stage, 4, true).mesh;
	stage.values(2, 0.5);
	glue.setMeshCards(cards);
	stage.draw();
	stage.stage(words(patched.mesh));
	glue.destroyMeshes(1);
	stage.draw();
}

/** Batches of instances, sprites and lines, with their own arrays, and chunks of splats. */
function batches(stage: Stage): void {
	const { glue, recorder } = stage;
	const [mesh, material] = boxAndMaterial(stage);
	stage.camera(0, 2, 12);
	const rows = 20;
	const fill = (batch: number, field: number, per: number, value: (k: number) => number) =>
		stage.put(
			glue.batchArrays(batch, field),
			new Float32Array(rows * per).map((_, k) => value(k)),
		);
	const positions = (batch: number) =>
		fill(batch, C.BATCH_FIELD_POSITIONS, 3, (k) => ((k * 7) % 19) * 0.3 - 2.5);
	const batch = glue.createBatch(rows, true, true, mesh, material);
	positions(batch);
	fill(batch, C.BATCH_FIELD_SCALES, 3, (k) => 0.5 + (k % 5) * 0.1);
	fill(batch, C.BATCH_FIELD_COLORS, 4, (k) => (k % 4) / 4);
	glue.setBatchActiveCount(batch, rows);
	const part = floats(1, 0, 0, 0.5, 0, 1, 0, 0.25, 0, 0, 1, 0);
	const second = glue.createBatchPart(batch, 0, true, true, mesh, material, part);
	glue.setBatchUnculled(second, true);
	glue.setBatchLayers(batch, 3);
	glue.setBatchShadows(batch, 3);
	glue.setDecalLayers(5);
	stage.values(3.5);
	glue.setBatchBounds(batch);
	stage.values(1, 2, 3);
	glue.setBatchOrigin(batch);
	stage.values(6, 30);
	glue.setBatchDrawRange(batch);
	const ranges = glue.reserveBatchRanges(batch);
	stage.put(
		ranges,
		new Float32Array(rows * 2).map((_, k) => (k % 2 ? 36 : 0)),
	);

	const quad = glue.createShapeMesh(C.SHAPE_PLANE, 1, 1, 1, 1, 0, 0, 0, 0);
	const flat = glue.createMaterial(1, 0, 1, 0.5, 0.25, 0.5, 0, 0, 0, 0);
	const sprites = glue.createSpriteBatch(rows, true, quad, flat, 4, 2, false, false);
	positions(sprites);
	fill(sprites, C.BATCH_FIELD_SIZES, 2, (k) => 1 + (k % 3));
	fill(sprites, C.BATCH_FIELD_FRAMES, 1, (k) => k % 8);
	glue.setBatchActiveCount(sprites, rows);
	const points = glue.createSpriteBatch(rows, true, quad, flat, 1, 1, true, true);
	positions(points);
	glue.setBatchActiveCount(points, 11);
	const line = glue.createLineBatch(rows, true, quad, flat, C.LINE_MODE_STRIP, 2.5, false, true);
	positions(line);
	glue.setBatchActiveCount(line, rows - 1);
	glue.markBatchDirty(line, 3, 8);
	stage.values(4.25);
	glue.setLineWidth(line);
	const epoch = glue.memoryEpoch();
	stage.draw();

	const cloud = glue.createBatch(rows, true, true, mesh, material);
	glue.splatChunksReserve(2, 3);
	for (const [slot, count] of [8, 6].entries()) {
		glue.splatChunkPrepare(2, slot, count);
		// The last array holds the share that each shorter start of the chunk covers.
		const shares = Math.floor(2 * Math.log2(count)) + 1;
		for (const [field, length] of [count * 3, count * 4, count * 3, count * 4, shares].entries())
			stage.put(
				glue.splatChunkField(2, slot, field),
				new Float32Array(length).map((_, k) => (k + slot + field) / 8),
			);
	}
	stage.put(glue.splatPackPlan(2), floats(5, 6));
	glue.splatPack(cloud, 2, 2);
	expect('splatPackedCount', glue.splatPackedCount());
	glue.splatChunkDestroy(2, 1);
	glue.splatChunksDrop(2);
	stage.draw();
	for (const gone of [second, points]) glue.destroyBatch(gone, 2);
	recorder.bytes(epoch, 4);
	for (let k = 0; k < 4; k++) stage.draw();
}

/** Textures: regions, whole images, groups, reloads and the textures of passes. */
function textures(stage: Stage): void {
	const { glue } = stage;
	const [mesh, material] = boxAndMaterial(stage);
	stage.camera(0, 0, 6);
	stage.object(mesh, material, 0, 0, 0);
	const texture = (size: number) =>
		glue.createTexture(size, size, 1, C.TEXTURE_FORMAT_SRGB, true, 1, 0, 0, 1, 1, 1, 4);
	const texels = (count: number) => new Uint32Array(count).map((_, k) => k * 2654435761);
	const painted = texture(32);
	stage.put(glue.setTextureData(painted, 32, 32), texels(32 * 32));
	glue.setMaterialMap(material, 0, painted, 0);
	stage.draw();
	stage.draw();
	const region = glue.setTextureRegion(painted, 4, 8, 16, 8);
	stage.put(region, texels(16 * 8));
	glue.turnRows(region, 64, 8);
	stage.draw();
	expect('textureLayer', glue.textureLayer(painted) + 1);

	const image = texture(64);
	glue.setTextureGroup(image, 3);
	glue.setTexturePriority(image, -5);
	expect('setTextureImage', glue.setTextureImage(image, 64, 64, 0));
	glue.setTextureProgressive(image, 1);
	glue.setTextureReloadable(image);
	const cube = glue.createCubeTexture(64, 1, C.TEXTURE_FORMAT_SRGB);
	expect('setCubeImages', glue.setCubeImages(cube, 0));
	const volume = glue.createVolumeTexture(8, 4, 2, C.TEXTURE_FORMAT_HALF_FLOAT);
	stage.put(
		glue.setTextureData(volume, 8, 4),
		new Uint16Array(8 * 4 * 2 * 4).map((_, k) => 15360 + k),
	);
	stage.draw();
	for (const [place, value] of [8, 4, 2].entries())
		stage.recorder
			.bytes(glue.lightProbeValues(), C.LIGHT_PROBE_VALUE_COUNT * 4)
			.set(new Uint8Array(floats(value).buffer), (C.LIGHT_PROBE_VALUE_COUNTS + place) * 4);
	glue.setLightProbeGrid(volume);
	glue.setLut(volume);
	glue.setGrade(painted);
	stage.draw();
	glue.takeTextureReload();
	glue.failTextureReload(image);
	glue.setGrade(0);
	glue.destroyTexture(painted, 5);
	stage.draw();
}

/** Post effects, passes, views and the reads of their pixels. */
function passes(stage: Stage): void {
	const { glue, recorder, start } = stage;
	const [mesh, material] = boxAndMaterial(stage);
	const camera = stage.camera(0, 1, 6);
	stage.object(mesh, material, 0, 0, 0);
	stage.put(
		glue.postValues(),
		new Float32Array(C.POST_VALUE_COUNT).map((_, k) => 0.1 + k / 64),
	);
	stage.put(
		glue.effectValues(),
		new Float32Array(C.EFFECT_FLOATS).map((_, k) => k / 32),
	);
	stage.put(glue.effectTextures(), new Uint32Array(C.EFFECT_TEXTURES));
	glue.setEffect(0, 700, C.EFFECT_DEPTH);
	glue.setEffect(1, 701, 0);
	glue.setEffectGroup(0, 2, 702);
	glue.setEffectFold(0, 703);
	glue.setToneCurve(704);
	glue.setDof(true);
	glue.setAutoExposure(true);
	glue.setTaa(900, true, false, 1, true);
	glue.setSsr(true);
	glue.setSharpen(true);
	glue.setOutline(true);
	stage.draw();
	glue.holdsFrameBefore();
	expect('renderGraphDot', glue.renderGraphDot());

	const scene = glue.addPass(
		C.PASS_KIND_SCENE,
		'miroir é',
		'mirror-target',
		'',
		256,
		128,
		true,
		0.1,
		0.2,
		0.3,
		1,
		0,
		1,
		-1,
		0,
		1,
		0,
		0,
		0,
		0,
	);
	glue.addPass(
		C.PASS_KIND_REFLECTION,
		'reflection',
		'floor',
		'',
		0,
		0,
		false,
		0,
		0,
		0,
		0,
		0.5,
		2,
		7,
		0,
		1,
		0,
		0,
		-1.5,
		0,
	);
	const full = glue.addFullscreenPass(
		'noise',
		'noise-target',
		64,
		64,
		1,
		1,
		710,
		0,
		C.PASS_SOURCE_NONE,
		1,
		0,
		2,
		1,
		0,
	);
	glue.setPassValues(full);
	expect('createPassTexture', glue.createPassTexture(full, 64, 64));
	const compute = start.webgl2
		? 0
		: glue.addComputePass(
				'swarm',
				'swarm-target',
				32,
				32,
				1,
				1,
				711,
				0,
				0x010808,
				0,
				0,
				0,
				0,
				0,
				1,
				1,
				2,
			);
	if (compute) {
		glue.setComputeValues(compute);
		glue.setComputeSteps(compute, 3);
		glue.resetComputeState(compute);
	}
	stage.values(0.5, 0, 0.5, 0.5);
	const view = glue.addSceneView();
	expect('addSceneView', view);
	stage.values(0.25, 0.25, 0.5, 0.75);
	glue.setSceneViewRect(view);
	stage.values(8, 0, 0.5, -0.5, 0.1, 100, 0, 0);
	glue.setOrthographicCamera(camera, 1, view);
	stage.draw();
	expect('passReadAddress', glue.passReadAddress());
	expect('passReadStride', glue.passReadStride());
	expect('requestPassRead', glue.requestPassRead(full, 0, 0, 8, 4, 1, 2, 0));
	stage.draw();
	glue.setScenePassEnabled(scene, false);
	glue.setScenePassEvery(scene, 3);
	stage.draw();
	glue.removeSceneView(view);
	glue.removeScenePass(scene);
	glue.setCanvasOutput(FORMAT_RGBA16_FLOAT, C.ANTIALIAS_NONE, false);
	glue.setStillEnabled(false);
	glue.gpuFrameTime(2, 8123);
	glue.holdOcclusionCheck(true);
	glue.setOcclusionBuffer(512 * 256);
	stage.draw();

	glue.pickResultAddress();
	glue.requestPick(640, 360, 1, 0);
	glue.pickWaiting();
	stage.draw();
	glue.pickCoversScene();
	glue.pickFrame();
	glue.pickTargetId(1);
	glue.pickTargetRow(1);
	recorder.bytes(glue.pickResultAddress(), 16);

	for (const name of ['setDof', 'setAutoExposure', 'setSsr', 'setSharpen', 'setOutline'] as const)
		glue[name](false);
	for (const debug of [C.DEBUG_VIEW_NORMALS, C.DEBUG_VIEW_OVERDRAW, C.DEBUG_VIEW_LIT]) {
		glue.setDebugView(debug);
		stage.draw();
	}
	glue.setDebugRows(C.DEBUG_ROWS_NO_LIGHT_MAPS);
	glue.setOverrideMaterial(material);
	glue.setDebugTwoStep(true);
	stage.draw();
	glue.debugTwoStep();
	glue.setOverrideMaterial(0);
	glue.resetGpu();
	stage.draw();
}

/** Lights with images, reflection probes, the sky, and materials. */
function lights(stage: Stage): void {
	const { glue } = stage;
	const [mesh, material] = boxAndMaterial(stage);
	stage.camera(0, 2, 8);
	const object = stage.object(mesh, material, 0, 0, 0);
	const place = (kind: number, x: number) => {
		const light = glue.createLight(stage.object(mesh, material, x, 3, 1), kind);
		stage.values(1, 0.9, 0.8);
		glue.setLightColor(light, 0);
		stage.values(25);
		glue.setLightValue(light, C.LIGHT_VALUE_RANGE);
		return light;
	};
	const spot = place(C.LIGHT_KIND_SPOT, 1);
	const rect = place(C.LIGHT_KIND_RECT, -1);
	const copy = glue.copyLight(spot, glue.reserveObject());
	expect('copyLight', copy);
	const halves = new Uint16Array(lightImageHalves(128)).map((_, k) => 14336 + (k % 512));
	stage.put(glue.lightImage(spot, 128), halves);
	glue.finishLightImage(spot);
	glue.copyLightImage(spot, copy);
	glue.lightImagesWaiting();
	const map = glue.createTexture(64, 64, 1, C.TEXTURE_FORMAT_LINEAR, false, 1, 0, 0, 1, 1, 0, 1);
	stage.put(
		glue.setTextureData(map, 64, 64),
		new Uint32Array(4096).map((_, k) => k * 65537),
	);
	glue.setLightMapTexture(rect, map, 128);
	stage.put(
		glue.areaLightTables(),
		new Uint16Array(1024).map((_, k) => 15360 + k),
	);
	glue.finishAreaLightTables();
	glue.setLightHero(spot, object);
	stage.draw();
	glue.shadowCasters();
	expect('lightReaches', glue.lightReaches(spot, object));
	expect('worldRadius', glue.worldRadius(object));
	glue.removeLightImage(copy);
	glue.destroyLight(copy);

	glue.setReflectionProbe(2, -5, -4, -3, 5, 4, 3, 0.5, 1, 0.25, 0.5, 0.75, 1, 3, 2);
	glue.captureReflectionProbe(2);
	expect('probeGenerator', glue.probeGenerator());
	expect('probesReach', glue.probesReach(object));
	stage.draw();
	glue.removeReflectionProbe(2);
	glue.setSkyLayer(720, 0, 0.5, 0.9, 0.1, 1);
	glue.setCloudReference(true);
	glue.clearShadowCamera();

	const shiny = glue.createMaterial(0, 0, 0.5, 0.5, 0.5, 1, 1.5, 2.5, 0, 0);
	stage.values(0.1, 0.2, 0.3, 0.4);
	glue.setMaterialValues(shiny, 0, 4);
	glue.setMaterialFlag(shiny, 1, 1);
	glue.setMaterialDisplacement(shiny, 0.25, -0.125);
	glue.destroyMaterial(shiny);
	stage.draw();
}

/** Particles, vertex draws, feature instances and debug lines. */
function features(stage: Stage): void {
	const { glue } = stage;
	const [mesh, material] = boxAndMaterial(stage);
	stage.camera(0, 0, 10);
	stage.object(mesh, material, 0, 0, 0);
	// The direct path takes these draws only before its first frame.
	const draw = glue.createVertexDraw(1, 300, 2);
	expect('createVertexDraw', draw + 1);
	glue.setVertexDrawCounts(draw, 120, 3);
	const instances = glue.createFeatureInstances(2, 16);
	glue.setFeatureInstanceRows(
		instances,
		2,
		3,
		new Float32Array(3 * 16).map((_, k) => k / 3),
	);
	glue.setFeatureInstanceCount(instances, 5);
	glue.setFeatureInstanceReady(instances, true);
	expect('featureInstanceBuffer', glue.featureInstanceBuffer(instances));
	expect('featureInstanceCountBuffer', glue.featureInstanceCountBuffer(instances));

	const capacity = 64;
	const system = glue.createParticles(0, capacity);
	stage.put(
		glue.particleValues(system),
		new Float32Array(C.PARTICLE_PARAM_FLOATS).map((_, k) => 1 / (k + 1)),
	);
	glue.markParticleValues(system);
	stage.put(
		glue.particleRecordBlock(9),
		new Float32Array(9 * C.PARTICLE_BIRTH_FLOATS).map((_, k) => Math.sin(k)),
	);
	glue.writeParticleRecords(system, 9, 3);
	glue.particleRecords(system);
	glue.markParticleRecords(system, 3, 9);
	glue.shiftParticleRecords(system, 3, 12, floatBits(0.5));

	const header = C.PARTICLE_EMITTER_HEADER_FLOATS;
	const bursts = 1;
	const subs = 1;
	const block = new Float64Array(
		header + (bursts + subs) * C.PARTICLE_EMITTER_ROW_FLOATS + C.PARTICLE_EMITTER_FIXED_FLOATS,
	);
	// The births of a frame, the frame's span, one burst, one sub-emitter, and the matrices of a
	// system at rest.
	block.set([120, 1, 0.5, 0.75, 0.75], 0);
	block[14] = bursts;
	block[15] = subs;
	for (const at of [16, 32, 48, 64]) for (const k of [0, 5, 10, 15]) block[at + k] = 1;
	block.set([0.6, 5, 1, 0], header);
	block.set(
		new Float64Array(C.PARTICLE_EMITTER_FIXED_FLOATS).map((_, k) => (k % 7) * 0.25 + 0.5),
		header + (bursts + subs) * C.PARTICLE_EMITTER_ROW_FLOATS,
	);
	stage.put(glue.particleEmitterBlock(system, block.length), block);
	glue.configureParticleEmitter(system);
	const subMatrices = glue.particleSubMatrices(system);
	expect('particleSubMatrices', subMatrices);
	stage.put(
		subMatrices,
		new Float64Array(C.PARTICLE_EMITTER_SUB_MATRIX_FLOATS).map((_, k) => k / 8),
	);
	glue.emitParticleFrame(system);
	glue.burstParticles(system, 7);
	stage.recorder.bytes(glue.particleRecords(system), capacity * C.PARTICLE_RECORD_BYTES);
	stage.draw();

	glue.reserveDebugLines(8);
	stage.put(
		glue.debugLineArrays(C.DEBUG_LINE_FIELD_POSITIONS),
		new Float64Array(8 * 3).map((_, k) => (k % 5) / 4),
	);
	stage.put(
		glue.debugLineArrays(C.DEBUG_LINE_FIELD_COLORS),
		new Uint32Array(8).map((_, k) => 0xff336699 + k),
	);
	glue.drawDebugLines(6);
	stage.draw();
	glue.destroyFeatureInstances(instances);
	glue.destroyVertexDraw(draw);
	glue.destroyParticles(system);
	stage.draw();
}

const floatBits = (value: number) => new Uint32Array(floats(value).buffer)[0] as number;

/** Skeletons, clips, instances, blends and masks. */
function animations(stage: Stage): void {
	const { glue, recorder } = stage;
	const [mesh, material] = boxAndMaterial(stage);
	stage.camera(0, 0, 10);
	const object = stage.object(mesh, material, 0, 0, 0);
	const joints = 64;
	glue.initAnimations(4, joints);
	const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
	const rest = [0, 0.5, 0, 0, 0, 0, 1, 1, 1, 1];
	stage.stage(
		words(0xffffffff, 0, 1),
		floats(...rest, ...rest, ...rest),
		floats(...identity, ...identity, ...identity),
	);
	const skeleton = glue.createSkeleton(3);
	expect('createSkeleton', skeleton);
	const tracks = (turn: number) => {
		const times = [0, 0.5, 1];
		const half = Math.SQRT1_2;
		return [
			words(1, 1, 0, 3, 0, 0, 0, 3),
			floats(...times, 0, 0, 0, 1, 0, turn * half, 0, half, 0, 0, 0, 1),
			floats(...times, 0, 0, 0, 1, 2, 3, 0, 1, 0),
		];
	};
	stage.stage(...tracks(1));
	const clip = glue.createClip(skeleton, 2, 30);
	expect('createClip', clip);
	stage.stage(...tracks(-1));
	const ticket = glue.createClipLater(skeleton, 2, 24);
	const later = glue.clipReady(ticket);
	expect('clipReady', later);
	const instance = glue.createAnimatedInstance(skeleton, object & SLOT_MASK);
	expect('createAnimatedInstance', instance);
	const spare = glue.createAnimatedInstance(skeleton, 0xffffffff);
	const objects = glue.animationCapacity();
	expect('animationCapacity', objects);
	expect('resampledClips', glue.resampledClips());
	expect('animatedInstanceJoints', glue.animatedInstanceJoints(instance));
	glue.enableJointOverrides();
	stage.stage(floats(0.25, 0.75), words(7, 9));
	glue.setClipEvents(clip, 2);
	const play = (...values: Numbers) =>
		stage.put(glue.animationArrays(C.ANIMATION_FIELD_PLAY_ARGS), floats(...values));
	play(0.2, 1.5, 0.1, 0.8);
	glue.animatorPlay(instance, clip, 0, C.ANIMATION_PLAY_LOOP | C.ANIMATION_PLAY_WEIGHT);
	for (let k = 0; k < 6; k++) stage.draw();
	const slots = objects * C.ANIMATION_MAX_BLEND;
	const layers = objects * C.ANIMATION_MAX_LAYERS;
	const animationFields: readonly (readonly [number, number, string])[] = [
		[C.ANIMATION_FIELD_SLOT_CLIPS, slots * 4, 'slot clips'],
		[C.ANIMATION_FIELD_SLOT_TIMES, slots * 4, 'slot times'],
		[C.ANIMATION_FIELD_SLOT_WEIGHTS, slots * 4, 'slot weights'],
		[C.ANIMATION_FIELD_MATRICES, joints * 12 * 4, 'matrices'],
		[C.ANIMATION_FIELD_TIME_SCALES, objects * 4, 'time scales'],
		[C.ANIMATION_FIELD_LAYER_WEIGHTS, layers * 4, 'layer weights'],
		[C.ANIMATION_FIELD_EVENTS, C.ANIMATION_EVENT_CAPACITY * C.ANIMATION_EVENT_WORDS * 4, 'events'],
		[C.ANIMATION_FIELD_EVENT_TOTALS, 2 * 4, 'event totals'],
		[C.ANIMATION_FIELD_SLOT_SOURCES, slots * 4, 'slot sources'],
		[C.ANIMATION_FIELD_BLEND_VALUES, layers * 4, 'blend values'],
		[C.ANIMATION_FIELD_PLAY_ARGS, C.ANIMATION_ARGS * 4, 'play args'],
		[C.ANIMATION_FIELD_JOINT_OVERRIDES, objects * C.JOINT_OVERRIDE_BLOCK * 4, 'joint overrides'],
		[C.ANIMATION_FIELD_LOOK_TARGETS, objects * 3 * 8, 'look targets'],
		[C.ANIMATION_FIELD_UPDATE_INTERVALS, objects * 4, 'update intervals'],
	];
	for (const [field, length, name] of animationFields) {
		const address = glue.animationArrays(field);
		expect(`animationArrays ${name}`, address);
		recorder.bytes(address, length);
	}
	stage.stage(floats(1, 0.5, 0));
	const mask = glue.createJointMask(skeleton);
	expect('createJointMask', mask);
	glue.setLayerMask(instance, 1, mask);
	stage.stage(words(clip, later), floats(0, 1));
	play(0.1, 1, 0.3, 1, 0.4, 0.4);
	glue.animatorPlayBlend(instance, 2, 1, C.ANIMATION_PLAY_LOOP | C.ANIMATION_PLAY_VALUE);
	for (let k = 0; k < 3; k++) stage.draw();
	play(0.1);
	glue.animatorStop(instance, clip);
	stage.draw();
	recorder.bytes(glue.animationArrays(C.ANIMATION_FIELD_MATRICES), 3 * 12 * 4);

	// The table counts its blocks from 0, and the call that makes one gives 0 for a failure.
	const weights = glue.createMorphWeights(4) - 1;
	stage.put(glue.morphWeightsAddress(), floats(0.1, 0.2, 0.3, 0.4));
	glue.linkMorphWeights(weights, instance, 1);
	stage.draw();
	glue.destroyMorphWeights(weights);
	glue.removeAnimatedInstance(spare);
	glue.removeAnimatedInstance(instance);
	glue.destroySkeleton(skeleton);
}

/** Rays and shapes against a scene. */
function queries(stage: Stage): void {
	const { glue, recorder } = stage;
	const [mesh, material] = boxAndMaterial(stage);
	stage.camera(0, 0, 10);
	for (let k = 0; k < 12; k++)
		stage.object(mesh, material, (k % 4) * 3 - 4, Math.floor(k / 4) * 3 - 3, 0);
	stage.draw();
	glue.reserveRays(64);
	const input = new Float64Array(C.QUERY_INPUT_FLOATS);
	input.set([-4, -3, 20, 0.01, 0.02, -1, 1000, -1, -1]);
	const hits = (count: number) =>
		recorder.bytes(glue.queryArrays(C.QUERY_HITS), count * C.QUERY_HIT_FLOATS * 8);
	expect('queryArrays', glue.queryArrays(C.QUERY_HIT_CAPACITY));
	for (const kind of [C.QUERY_CLOSEST, C.QUERY_ANY, C.QUERY_ALL]) {
		stage.put(glue.queryArrays(C.QUERY_INPUT), input);
		expect('raycast', glue.raycast(kind, 0xffffffff));
		hits(1);
	}
	const rays = new Float64Array(64 * C.QUERY_RAY_FLOATS);
	for (let k = 0; k < 64; k++)
		rays.set([(k % 8) * 1.3 - 5, Math.floor(k / 8) - 3.5, 15, 0.001 * k, 0, -1], k * 6);
	stage.put(glue.queryArrays(C.QUERY_RAYS), rays);
	expect('raycastBatch', glue.raycastBatch(64, 1));
	hits(64);
	input.set([0, 0, 0, 3, 3, 3, 4]);
	for (const kind of [C.QUERY_SPHERE, C.QUERY_BOX]) {
		stage.put(glue.queryArrays(C.QUERY_INPUT), input);
		expect('overlap', glue.overlap(kind, 1));
		hits(2);
	}
}

/** The scene's growth past its first capacity, and past the memory that an engine starts with. */
function growth(stage: Stage): void {
	const { glue } = stage;
	const [mesh, material] = boxAndMaterial(stage);
	stage.camera(0, 0, 60);
	const first = glue.sceneCapacity();
	const handles = [glue.reserveObjects(1500), 1500] as const;
	const list = new Uint32Array(stage.recorder.bytes(handles[0], handles[1] * 4).slice().buffer);
	if (glue.sceneCapacity() <= first) throw new Error('the scene did not grow');
	for (const [k, handle] of list.entries()) {
		if (k % 250 !== 0) continue;
		stage.place(handle & SLOT_MASK, (k % 50) - 25, k / 50 - 15, 0);
		stage.commands([CREATE, handle, 0, mesh], [C.COMMAND_SET_MATERIAL, handle, material, 0]);
		glue.moveMaterialUser(0, material);
	}
	stage.draw();
	// Arrays large enough that the memory must grow, with a word at each end to read back.
	const size = 48 << 20;
	const address = glue.meshArrays(size / 4);
	stage.put(address + size - 4, words(0x9e3779b9));
	stage.draw();
	glue.updateMemoryRegister();
	expect('memoryAreas', glue.memoryAreas());
	glue.heapRoom();
}

/** A crowd large enough that the frame's loops go to the job workers, with the workers' time taken. */
function crowd(stage: Stage): void {
	const { glue } = stage;
	const [mesh, material] = boxAndMaterial(stage);
	stage.camera(0, 0, 200);
	const rows = 200_000;
	const batch = glue.createBatch(rows, true, false, mesh, material);
	const positions = new Float32Array(rows * 3);
	for (let k = 0; k < rows; k++)
		positions.set([(k % 500) * 1.5 - 375, Math.floor(k / 500) - 200, -(k % 97)], k * 3);
	stage.put(glue.batchArrays(batch, C.BATCH_FIELD_POSITIONS), positions);
	glue.setBatchActiveCount(batch, rows);
	glue.timeHandedLoops(true);
	for (let k = 0; k < 3; k++) stage.draw();
	glue.takeHandedWork();
	glue.takeHandedUs();
	for (let worker = 0; worker < 4; worker++) glue.takeJobBusyUs(worker);
	glue.timeHandedLoops(false);
}

/** The calls of a job worker, on the one thread that the recording has. */
export function workerTour(recorder: Recorder): void {
	const { glue } = recorder;
	recorder.strict = true;
	recorder.part('job worker calls');
	const code = glue.initEngine(
		1,
		0,
		64,
		1024,
		0,
		true,
		0,
		4096,
		FORMAT_RG11B10_UFLOAT,
		true,
		1,
		false,
		true,
		false,
		0,
		1,
		false,
		false,
		false,
		false,
		16,
	);
	if (code !== 0) throw new Error(`the engine did not start: ${code}`);
	for (const address of [glue.jobsWakeAddress(), glue.jobsStopAddress(), glue.jobsYieldAddress()])
		expect('a job address', address);
	glue.callJobWorker(0);
	expect('jobWorkerCalls', glue.jobWorkerCalls(0));
	expect('jobWorkerLoop', glue.jobWorkerLoop(0));
	glue.jobWorkerCallDone(0);
	if (glue.jobWorkerCalls(0) !== 0) throw new Error('the call did not end');
	glue.jobWorkerFailed(0);
	glue.destroyEngine();
}

/** Calls with no engine, with things that do not exist, and with numbers that no type holds. */
function refusals(recorder: Recorder): void {
	const { glue } = recorder;
	recorder.part('calls before an engine');
	glue.reserveObject();
	glue.raycast(0, 1);
	glue.meshRadius(1);
	glue.initAnimations(4, 64);
	glue.recordFrame(1, 64, 64, 1000, 0, 0);

	recorder.part('things that do not exist');
	const stage = new Stage(recorder, { webgl2: true });
	const [mesh, material] = boxAndMaterial(stage);
	const second: Parameters<typeof glue.initEngine> = [
		0,
		0,
		64,
		1024,
		0,
		true,
		0,
		4096,
		FORMAT_RG11B10_UFLOAT,
		true,
		1,
		false,
		true,
		false,
		0,
		1,
		false,
		false,
		false,
		false,
		16,
	];
	glue.initEngine(...second);
	glue.worldMatrix(12345);
	glue.createBatch(0, true, false, mesh, material);
	glue.setBatchActiveCount(99, 1);
	glue.setLineWidth(0);
	glue.destroyBatch(0xffffffff, 1);
	glue.createMeshFromArrays(3, 3, 1, 0, 0, 0);
	stage.put(glue.meshArrays(12), words(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3));
	glue.createMeshFromArrays(3, 3, C.MESH_ARRAYS_INDICES, 0, 0, 0);
	glue.createLevelMesh(0, 0);
	glue.meshCenter(77, 0);
	glue.setMeshLevels(mesh, 9, 0);
	glue.destroyMaterial(50);
	glue.setMaterialMap(material, 0, 4242, 0);
	glue.createTexture(0, 4, 1, C.TEXTURE_FORMAT_SRGB, true, 1, 0, 0, 1, 1, 1, 1);
	glue.setTexturePriority(1, 4000);
	glue.setTexturePriority(1, -4000);
	glue.destroyLight(9);
	glue.lightImage(1, 63);
	glue.setLut(31);
	glue.clipReady(1);
	glue.createSkeleton(2);
	glue.initAnimations(4, 1 << 30);
	glue.initAnimations(4, 64);
	glue.animatorPlay(3, 4, 0, 0);
	glue.destroySkeleton(2);
	glue.reserveDebugLines(0xffffffff);
	glue.drawDebugLines(1000);
	glue.reserveRays(0xffffffff);
	glue.createParticles(0, 0xffffffff);
	for (let k = 0; k < 40; k++) {
		stage.values(0, 0, 0.5, 0.5);
		glue.addSceneView();
	}
	expect('a graph of refused views', glue.renderGraphDot());

	recorder.part('a graph with a fault, and its text');
	for (const name of ['', 'a\0b', 'naïve 日本 🎈', '\ud800 lone'])
		glue.addPass(
			C.PASS_KIND_SCENE,
			name,
			'target',
			'nothing-writes-this',
			64,
			64,
			true,
			0,
			0,
			0,
			1,
			0,
			1,
			-1,
			0,
			1,
			0,
			0,
			0,
			0,
		);
	glue.renderGraphMessage();
	glue.engineVersion();
	glue.isThreadedBuild();
	for (let k = 0; k < 200; k++) glue.renderGraphDot();

	recorder.part('numbers that no type holds');
	const odd = [-1, 0.5, 2 ** 31, 2 ** 32 - 1, 2 ** 32 + 1, -(2 ** 31) - 1, 1e300];
	for (const value of [...odd, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
		glue.materialFeatures(value);
		glue.meshVertexCount(value);
		glue.textureStat(0, value);
		glue.textureStat(value, 0);
		glue.setTexturePriority(0, value);
		glue.lastErrorDetail(value);
		glue.setMaterialDisplacement(material, value, value);
		glue.createShapeMesh(C.SHAPE_SPHERE, value, 8, 6, 0, 0, 0, 0, 0);
		glue.requestPick(value, value, 9, 0);
		recorder.call('setAo', [value]);
	}
	stage.end();
	glue.destroyEngine();
	glue.sceneCapacity();
}

/** The maximum of the memory for `limitTour`, which the WebAssembly memory must declare too. */
export const LIMIT_MIB = 96;

/** The declared maximum of engine memory: a full heap refuses, and works again once it has room. */
export function limitTour(recorder: Recorder): void {
	const { glue } = recorder;
	recorder.part('the memory maximum');
	glue.setMemoryMaximum(LIMIT_MIB);
	const stage = new Stage(recorder, { webgl2: true });
	expect('fillHeapForTest', glue.fillHeapForTest(true));
	glue.createParticles(0, 4_000_000);
	glue.reserveDebugLines(4_000_000);
	glue.reserveRays(4_000_000);
	glue.meshArrays(16 << 20);
	glue.fillHeapForTest(false);
	stage.end();
}

/** Every part of the tour that runs on one GPU path, in one recording. */
export function tour(recorder: Recorder, path: GpuPath): void {
	const parts = {
		basics,
		meshes,
		batches,
		textures,
		passes,
		lights,
		features,
		animations,
		queries,
	};
	const starts: Record<string, Start> =
		path === 'webgl2'
			? { webgl2: { webgl2: true } }
			: {
					webgpu: { webgl2: false, antialias: 2 },
					'webgpu direct': { webgl2: false, directDraws: true, largeWorld: true, objects: 2000 },
				};
	recorder.strict = true;
	const run = (name: string, start: Start, part: (stage: Stage) => void) => {
		recorder.part(name);
		const stage = new Stage(recorder, start);
		part(stage);
		stage.end();
	};
	for (const [device, start] of Object.entries(starts))
		for (const [name, part] of Object.entries(parts)) run(`${name} on ${device}`, start, part);
	if (path === 'webgl2') run('growth', { webgl2: true }, growth);
	else run('crowd', { webgl2: false }, crowd);
	recorder.strict = false;
	if (path === 'webgl2') refusals(recorder);
}
