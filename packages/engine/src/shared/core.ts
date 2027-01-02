// Loads the engine's WebAssembly core into the current thread. The core is built twice: the
// threaded build imports shared memory, and the single-threaded build defines its own memory.
// The generated wasm-bindgen module is loaded by URL, and `CoreGlue` describes the functions the
// TypeScript side calls, so type checking does not depend on a Rust build.

import { DEV } from '../errors/checks';
import type { CoreErrors } from '../errors/core-failure';
import { EngineError } from '../errors/engine-error';
import { CORE_SOURCES } from './core-sources';
import type { GpuPath } from './tier';

export type Build = 'threaded' | 'single';

export interface InitOptions {
	module: WebAssembly.Module;
	memory?: WebAssembly.Memory;
	/** Stack size for this thread in bytes, a multiple of 64 KB. */
	thread_stack_size?: number;
}

/**
 * The functions of the generated module that the engine calls. Functions that can fail return an
 * error code (0 for success), or 0 in place of a handle, id or address; `lastErrorCode` and
 * `lastErrorDetail` then describe the failure.
 */
export interface CoreGlue extends CoreErrors {
	/** Instantiates the core; returns the instance's exports, which include its memory. */
	initSync(options: InitOptions): { memory?: WebAssembly.Memory };
	engineVersion(): string;
	isThreadedBuild(): boolean;
	initEngine(
		jobWorkers: number,
		expectedObjects: number,
		maxBatches: number,
		commands: number,
		storageBindingBytes: number,
		webgl2: boolean,
		capabilities: number,
		maxTextureSize: number,
		sceneColor: number,
		sceneColorTruncates: boolean,
		antialias: number,
		transparent: boolean,
		cellCulling: boolean,
		depthPrepass: boolean,
		prepassColor: number,
		mirrorPrepass: boolean,
		skinning: number,
		indexInstances: boolean,
		largeWorld: boolean,
		gpuOcclusion: boolean,
		directDraws: boolean,
		shadowDepthBits: number,
		leaveOutUnseen: boolean,
		brightest: number,
	): number;
	/**
	 * Counts the frame chunk that job worker `index` held when its loop failed as done and as
	 * failed, so the sketch thread's wait for it ends. The worker's own thread calls it.
	 */
	jobWorkerFailed(index: number): void;
	/**
	 * Serves the job system on a job worker until it returns: `JOB_LOOP_STOPPED` at stop,
	 * `JOB_LOOP_CALLED` for a task call, `JOB_LOOP_YIELDED` to let the thread run its own tasks.
	 */
	jobWorkerLoop(index: number): number;
	/** Asks a job worker to leave the job loop for one more task. */
	callJobWorker(index: number): void;
	/** Ends one task call of a job worker. */
	jobWorkerCallDone(index: number): void;
	/** The task calls of a job worker that it has not finished. */
	jobWorkerCalls(index: number): number;
	/** Whole microseconds a job worker spent on work since the last call for it; resets its total. */
	takeJobBusyUs(index: number): number;
	/** The work, in base units such as rows, of the parallel loops that the sketch thread handed out since the last call; reads no clock. */
	takeHandedWork(): number;
	/** Whole microseconds the sketch thread spent in parallel loops it handed out since the last call. */
	takeHandedUs(): number;
	/** Starts or stops the timing of the parallel loops that the sketch thread hands out. */
	timeHandedLoops(on: boolean): void;
	/** The address of the job system's wake word, or 0 before it exists. */
	jobsWakeAddress(): number;
	/** The address of the job system's stop flag, a byte, or 0 before it exists. */
	jobsStopAddress(): number;
	/** The address of the job system's yield word, or 0 before it exists. */
	jobsYieldAddress(): number;
	/** Drops the engine, so this instance can create another; the page's own instance needs it. */
	destroyEngine(): void;
	/**
	 * Drops the instance that the glue keeps for this thread, so the browser can free its memory,
	 * and the next start makes a new instance.
	 */
	releaseInstance(): void;
	/**
	 * Forgets the views of the memory that the glue keeps for passing strings and arrays, which it
	 * makes again at its next use. Without it, a view made before a shared memory grew keeps the
	 * old buffer object.
	 */
	dropMemoryViews?(): void;
	sceneCapacity(): number;
	/**
	 * The address of a 32-bit count that grows each time arrays that views read move without the
	 * memory growing, as when the scene grows. Views made at another count are stale.
	 */
	arraysMovedAddress(): number;
	sceneArrays(field: number): number;
	reserveObject(): number;
	/**
	 * Reserves `count` object slots at once, or none, and returns the address of their handles:
	 * `count` 32-bit words, valid until the next call that reserves staging words.
	 */
	reserveObjects(count: number): number;
	/**
	 * Copies a world matrix into the 12 numbers at `worldMatrixAddress`, with the translation from
	 * the origin in 64 bits.
	 */
	worldMatrix(handle: number): number;
	/** The address of the 64-bit floats that `worldMatrix` writes. */
	worldMatrixAddress(): number;
	/**
	 * The address of the call values (`CALL_VALUE_COUNT` 64-bit floats): the numbers that
	 * TypeScript writes, from the first on, before it calls a setter that takes numbers.
	 */
	callValues(): number;
	commandRing(field: number): number;
	/**
	 * Wakes the job workers at the start of a frame when the previous frame gave them work, so they
	 * are ready when this frame's parallel work comes.
	 */
	prepareJobs(): void;
	/**
	 * Starts a frame, with the sketch time in whole milliseconds and the step since the frame
	 * before in whole microseconds, and applies every pending command. With `records` true, a
	 * `recordFrame` follows, and material places that come free until its end wait for it.
	 */
	beginFrame(frame: number, timeMs: number, stepUs: number, records: boolean): number;
	updateTransforms(): number;
	/**
	 * Updates the objects that the sketch moved after `updateTransforms`, and the objects below
	 * them, so culling and drawing see the moves in the same frame.
	 */
	updateLateTransforms(): number;
	updateBatches(frame: number): number;
	/**
	 * The times that an object or an instance row entered a new grid cell while every cell was in
	 * use, so that it went into the origin's cell instead.
	 */
	cellsRefused(): number;
	/**
	 * Finds the frame's visible objects on the job workers, where the path culls on the CPU. `scale`
	 * is the frame's render scale in thousandths, which picks levels of detail, and `built` the
	 * newest frame that the thread that draws drew with every pipeline built, as for `recordFrame`.
	 * `draws` is 1 for a frame that draws and 0 for one that only loads, as for `recordFrame`.
	 */
	cullFrame(
		frame: number,
		width: number,
		height: number,
		scale: number,
		built: number,
		draws: number,
	): number;
	/**
	 * Records the frame's draw list. `built` is the newest frame that the thread that draws drew
	 * with every pipeline built, and `joinsBuilt` the same frame for the joined effects' pipelines,
	 * whose build fails when a file that joins them never arrives. The two differ only in the
	 * frames after a restart, which count every pipeline as built while joined effects wait for
	 * their real builds. `draws` is 1 for a frame that draws and 0 for one that only loads, whose
	 * draws and dispatches the thread that draws drops: work that lasts across frames then waits
	 * for the next frame that draws.
	 */
	recordFrame(
		frame: number,
		width: number,
		height: number,
		scale: number,
		built: number,
		joinsBuilt: number,
		draws: number,
	): number;
	/**
	 * Records a frame that only uploads textures, before the scene has a frame to draw. `apart` is 1
	 * where the frames around it never draw, which then leave the textures alone until the frame that
	 * uploads everything.
	 */
	recordLoads(frame: number, apart: number): number;
	/**
	 * The index list entries that a recorded frame draws, where the path culls on the CPU, or
	 * `CORE_NOT_COUNTED` where the GPU culls.
	 */
	visibleEntries(frame: number): number;
	/**
	 * The sources inside the camera's frustum that occlusion culling hid: in a recorded frame, where
	 * the path culls on the CPU, or in the newest frame whose counts the GPU sent back, where GPU
	 * occlusion culling runs. `CORE_NOT_COUNTED` where neither runs.
	 */
	occludedEntries(frame: number): number;
	/**
	 * The ranges of cluster-tree patches that a recorded frame's camera view draws, where the path
	 * walks the trees, or `CORE_NOT_COUNTED` where the GPU picks the patches itself. Zero where
	 * the view draws the trees' whole levels.
	 */
	patchRanges(frame: number): number;
	/** True when the last recorded frame rebuilt its draw tables after a structure change. */
	drawTablesRebuilt(): boolean;
	/** True when the last recorded frame's still view has accumulated enough frames to rest. */
	frameRests(): boolean;
	/**
	 * Says whether a still view may accumulate its frames and rest. The image tests and hold mode
	 * turn the accumulation off, so a captured frame is the frame the sketch drew once.
	 */
	setStillEnabled(enabled: boolean): void;
	/**
	 * Says that a new version of a pipeline has taken over from the old one on the thread that draws.
	 * The next recorded frame then starts the accumulation of a still view again.
	 */
	pipelinesReplaced(): void;
	/**
	 * Says whether the frames also ask for the pipelines that measured levels of detail fade with
	 * once the governor raises their threshold, and draw nothing with them: while the page records
	 * its shader list, or before a raise needs them. A raise that would start those fades asks for
	 * them itself too, and keeps the old levels until they are built.
	 */
	setListsFades(lists: boolean): void;
	/**
	 * Draws the sky's volumetric clouds with the reference march while `on`, which a development
	 * build's page switch asks for to measure the clouds against.
	 */
	setCloudReference(on: boolean): void;
	resetGpu(): number;
	drawListAddress(parity: number): number;
	drawListWords(frame: number): number;
	/**
	 * Fills the memory register with what each table and allocator holds, and returns the address
	 * of three numbers per area: the bytes that it reserves, uses and has used at most. A
	 * development build asks for a report while the stats overlay shows its card.
	 */
	updateMemoryRegister(): number;
	/** The number of memory areas that `updateMemoryRegister` reports. */
	/** Notes the shared memory's declared maximum in MiB, ahead of `initEngine`. */
	setMemoryMaximum(mib: number): void;
	/**
	 * The bytes that a large request can still take under the memory's declared maximum: the
	 * maximum less the static part, the heap's reserve for small requests and what the allocations
	 * hold now. -1 for a memory without a maximum.
	 */
	heapRoom(): number;
	/**
	 * For a test: with `fill`, fills the heap until a small request spends its reserve. Without it,
	 * frees what the fills took, as a page frees memory. Returns whether the reserve is spent.
	 */
	fillHeapForTest(fill: boolean): boolean;
	memoryAreas(): number;
	/**
	 * Makes room for `points` points of debug lines, keeping those written since the last recorded
	 * frame. The arrays can move, so their addresses must be read again.
	 */
	reserveDebugLines(points: number): number;
	/** The address of a debug line array: `DEBUG_LINE_FIELD_POSITIONS` or `..._COLORS`. */
	debugLineArrays(field: number): number;
	/** Draws the first `points` points of the debug line arrays in the next recorded frame. */
	drawDebugLines(points: number): number;
	/**
	 * Makes room for `capsules` capsules of capsule shadows, keeping those written. The array can
	 * move, so its address must be read again.
	 */
	reserveCapsules(capsules: number): number;
	/** The address of the capsules' array, seven 64-bit floats for each capsule. */
	capsuleRecords(): number;
	/** Sets how many capsules the scene gives, from the next recorded frame on. */
	setCapsules(capsules: number): number;
	/** Sets capsule shadows' strength from the call values block, from the next frame on. */
	setCapsuleStrength(): number;
	/**
	 * Creates an instance batch. With `rowValues`, each row has a color and four values of its
	 * own, which shaders read.
	 */
	createBatch(
		capacity: number,
		dynamic: boolean,
		rowValues: boolean,
		mesh: number,
		material: number,
	): number;
	/**
	 * Creates one part of a model as a batch: `part` places the mesh in the space of each row, 12
	 * numbers of a 3 × 4 matrix by rows. With a `source` batch other than 0, it reads that batch's
	 * rows and takes its capacity, dynamic flag and row values.
	 */
	createBatchPart(
		source: number,
		capacity: number,
		dynamic: boolean,
		rowValues: boolean,
		mesh: number,
		material: number,
		part: Float32Array,
	): number;
	/**
	 * Creates a sprite batch of a quad mesh and a sprite material, with an atlas of `columns` by
	 * `rows` frames, sized in CSS pixels of the screen with `screenSize`. `points` marks a batch of
	 * points, which a raycast's point threshold reaches.
	 */
	createSpriteBatch(
		capacity: number,
		dynamic: boolean,
		mesh: number,
		material: number,
		columns: number,
		rows: number,
		screenSize: boolean,
		points: boolean,
	): number;
	/**
	 * Creates a line batch of `points` points of the segment mesh and a line material, joined as
	 * `mode` says (a `LINE_MODE_*` code), `width` CSS pixels wide, or world units with `worldUnits`.
	 */
	createLineBatch(
		points: number,
		dynamic: boolean,
		mesh: number,
		material: number,
		mode: number,
		width: number,
		worldUnits: boolean,
		dashed: boolean,
	): number;
	/**
	 * Sets the width of a line batch's segments to the first call value, which updates every
	 * segment again.
	 */
	setLineWidth(batch: number): number;
	destroyBatch(batch: number, frame: number): number;
	/**
	 * Places a batch's origin, which its rows are relative to, at the first three call values, and
	 * marks every row for update.
	 */
	setBatchOrigin(batch: number): number;
	batchArrays(batch: number, field: number): number;
	setBatchActiveCount(batch: number, count: number): number;
	/** Keeps every row of a batch whatever a view's frustum says, or culls its rows again. */
	setBatchUnculled(batch: number, unculled: boolean): number;
	/** Gives every row of a batch a bounding sphere of `radius` meters around its own origin. */
	/** Sets a batch's own bounding radius, which the next frame reads from the call values. */
	setBatchBounds(batch: number): number;
	/**
	 * Sets the distances between which every row of a batch draws, from the first two call values:
	 * its start distance and its end distance.
	 */
	setBatchDrawRange(batch: number): number;
	/**
	 * Makes a batch's array of row distance ranges, two floats per row, if it has none, and
	 * returns its address. The rows start with the batch's range.
	 */
	reserveBatchRanges(batch: number): number;
	/** Sets the layer mask of every row of a batch, as an unsigned 32-bit number. */
	setBatchLayers(batch: number, mask: number): number;
	/** Sets the render order of every row of a batch, the first call value. */
	setBatchRenderOrder(batch: number): number;
	/** Sets whether every row of a batch casts and receives shadows, from an object's flag bits. */
	setBatchShadows(batch: number, bits: number): number;
	markBatchDirty(batch: number, start: number, count: number): number;
	/** Makes room for `slots` chunk places in a cloud of the chunked row table. */
	splatChunksReserve(cloud: number, slots: number): number;
	/** Stores `count` rows at a chunk of a cloud, replacing what the slot held. */
	splatChunkPrepare(cloud: number, slot: number, count: number): number;
	/** The address of one of a chunk's arrays, or 0 for a slot or field that holds none. */
	splatChunkField(cloud: number, slot: number, field: number): number;
	/** Forgets a chunk, so its slot draws nothing. */
	splatChunkDestroy(cloud: number, slot: number): number;
	/** Forgets every chunk of a cloud. */
	splatChunksDrop(cloud: number): number;
	/** Makes room for `slots` chosen counts of the pack's plan and returns their address. */
	splatPackPlan(slots: number): number;
	/** Packs a cloud's chosen prefixes into a batch's rows, in the core's memory. */
	splatPack(batch: number, cloud: number, slots: number): number;
	/** The number of rows that the last pack wrote. */
	splatPackedCount(): number;
	memoryEpoch(): number;
	/**
	 * The address of a query array (`QUERY_INPUT`, `QUERY_HITS` or `QUERY_RAYS`), or with
	 * `QUERY_HIT_CAPACITY` the hit records the hit array holds. The hit array moves when it grows.
	 */
	queryArrays(field: number): number;
	/** Makes room for a batch of rays and their hit records. */
	reserveRays(count: number): number;
	/**
	 * Casts the ray of the input array: its closest hit, whether it hits anything, or every hit
	 * (`QUERY_CLOSEST`, `QUERY_ANY` or `QUERY_ALL`). Returns the hit count, or `QUERY_FAILED`.
	 */
	raycast(kind: number, layers: number): number;
	/** Casts the first `count` rays of the ray array on the job workers; returns the hit count. */
	raycastBatch(count: number, layers: number): number;
	/**
	 * Finds the objects with a triangle in the input's sphere or box (`QUERY_SPHERE` or
	 * `QUERY_BOX`); returns their count, or `QUERY_FAILED`.
	 */
	overlap(kind: number, layers: number): number;
	/**
	 * Asks the next recorded frame to answer which object draws at a point of the canvas: `x` and
	 * `y` in CSS pixels, `ring` the read of the pick ring, and `slot` the control slot that the
	 * read raises. Returns 0 when the frame will draw the pick, and another number when a pick
	 * already waits.
	 */
	requestPick(x: number, y: number, ring: number, slot: number): number;
	/**
	 * 1 while a pick waits for the next recorded frame to draw it, and 0 otherwise. That frame
	 * must draw: its copy and read still run, so a skipped draw would answer with no hit.
	 */
	pickWaiting(): number;
	/** The address in engine memory of the pick ring's results, four words for each read. */
	pickResultAddress(): number;
	/** True when GPU picking finds every source that the scene draws. */
	pickCoversScene(): number;
	/**
	 * The engine frame that recorded the landed pick, or -1 when no pick has landed. A ray from that
	 * frame's camera finds the texture coordinates of its pixel.
	 */
	pickFrame(): number;
	/**
	 * Asks the next recorded frame to copy a region of the compute pass at view place `place` back
	 * into engine memory: `x` and `y` texels from the texture's stored first row, `width` and
	 * `height` its size, `layer` its array layer, `ring` the read of the readback ring, and `slot`
	 * the control slot that rises once the bytes land. Returns 0 when another read waits, the
	 * target's format code plus one when the frame copies the region, or -1 as a 32-bit number when
	 * the pass or the region cannot be read.
	 */
	requestPassRead(
		place: number,
		x: number,
		y: number,
		width: number,
		height: number,
		layer: number,
		ring: number,
		slot: number,
	): number;
	/** The address in engine memory of the readback ring's regions, one after another. */
	passReadAddress(): number;
	/** The bytes of one readback ring region. */
	passReadStride(): number;
	/** The object or batch id that a pick's source key names, or 0 for a key that names nothing. */
	pickTargetId(key: number): number;
	/** The instance row that a pick's source key names, or 0 for an object of the scene. */
	pickTargetRow(key: number): number;
	/**
	 * A mesh from a geometry generator: `shape` is one of the `SHAPE_*` codes, and the numbers after
	 * it are the arguments of the three.js class's constructor, in their order. Returns the mesh id.
	 */
	createShapeMesh(
		shape: number,
		a: number,
		b: number,
		c: number,
		d: number,
		e: number,
		f: number,
		g: number,
		h: number,
	): number;
	/**
	 * Makes room for a mesh's arrays in engine memory, `words` 32-bit words, and returns their
	 * address; `createMeshFromArrays` reads and frees them.
	 */
	meshArrays(words: number): number;
	/**
	 * A mesh from the arrays at `meshArrays`'s address, as `layout` (the `MESH_ARRAYS_*` bits)
	 * describes them. `types` gives each array's type in its attribute's field of a vertex format.
	 * With `targets` morph targets, the arrays that `morph` (the `MORPH_*` bits) names follow the
	 * indices. Returns the mesh id.
	 */
	createMeshFromArrays(
		vertices: number,
		indices: number,
		layout: number,
		types: number,
		targets: number,
		morph: number,
	): number;
	/**
	 * A mesh that draws the live mesh `base`'s vertices with the `indices` triangles at `meshArrays`'s
	 * address, which the call frees. Returns the mesh id, or 0 when the base cannot share its
	 * vertices: it is split into parts, or joints or morph targets pose them.
	 */
	createLevelMesh(base: number, indices: number): number;
	/**
	 * A level of the live mesh `base`, which is split into parts, that draws the base's own
	 * vertices from triangles at `meshArrays`'s address, which the call frees, and copies only the
	 * vertices of the triangles that span the parts' seams. The words hold the level's `count`
	 * pieces and `groups` groups, as `setMeshPieces` lays them out, then its `indices` indices. A
	 * level with pieces
	 * keeps its triangles' order, which must come part by part as the parts draw them; one whose
	 * triangles do not draws them part by part, without pieces. Returns the mesh id, or 0 on
	 * failure.
	 */
	createSplitLevel(base: number, count: number, groups: number, indices: number): number;
	/**
	 * Writes part `part` of the live mesh `mesh`'s vertices and triangles as the level planner
	 * reads them, and returns their address, or 0 for a mesh or part that does not exist: the
	 * mesh's part count, vertex count, index count and vertex format, the part's vertex and index
	 * counts, the mesh vertex that each of the part's vertices holds, then the floats of the
	 * position, the normal, the first and second texture coordinates, the tangent and the color
	 * where the format has them, attribute after attribute, then the part's indices in the mesh's
	 * numbering. The next call that uses the same words overwrites them.
	 */
	meshPlanningPart(mesh: number, part: number): number;
	/**
	 * Gives the live mesh `mesh` the `indices` triangles at `meshArrays`'s address in place of the
	 * ones it draws, which the call frees. 0 when the mesh takes them. A mesh that is split into
	 * parts, morphed, a level of its own or drawn as lines returns its fault code, and keeps the
	 * triangles it had.
	 */
	replaceMeshIndices(mesh: number, indices: number): number;
	/**
	 * Gives a mesh the tree over its triangles that a model file stores, from the first `bytes`
	 * bytes at `meshArrays`'s address. 1 when the mesh takes it, 0 when the tree does not fit the
	 * mesh, which then gets a tree of its own on the first query.
	 */
	setMeshBvh(mesh: number, bytes: number): number;
	/**
	 * Gives a mesh a blocker of its own for software occlusion culling: `vertices` corners of three
	 * floats, then `indices` indices, at `meshArrays`'s address. 1 when the mesh takes it.
	 */
	setMeshBlocker(mesh: number, vertices: number, indices: number): number;
	/**
	 * Gives a mesh the tree of cluster patches that a model file stores: `patches` records of
	 * eight words each, four floats of a bounding sphere and four integers of a run of indices,
	 * a parent and an error, then `indices` indices, at `meshArrays`'s address. `root` names the
	 * patch that the walk starts at. 1 when the mesh takes the tree, 0 when the tree does not
	 * cover the mesh's vertices.
	 */
	setMeshPatches(mesh: number, patches: number, indices: number, root: number): number;
	/**
	 * Gives a mesh `count` pieces of its triangle list, at `meshArrays`'s address: nine words each,
	 * the piece's triangles, then four floats of its bounding sphere and four of its cone of
	 * facings. The pieces follow the list's order. `groups` groups of the pieces follow them, nine
	 * words each in the same layout, in the list's order, and the groups of each piece hold its
	 * triangles and no other. 1 when the mesh takes them, 0 when they do not fit its list, which
	 * then draws whole. Groups that do not split the pieces leave the pieces without groups.
	 */
	setMeshPieces(mesh: number, count: number, groups: number): number;
	/**
	 * Gives a mesh `count` pieces over a triangle list of their own: the pieces and their `groups`
	 * groups as `setMeshPieces` lays them out, then `indices` indices that hold the mesh's
	 * triangles in piece order, at
	 * `meshArrays`'s address. The mesh keeps its own list. A mesh of several parts takes a list
	 * whose triangles come part by part, as `createSplitLevel` draws them. A list that the mesh held
	 * before goes, with its pieces. 1 when the mesh takes them, 0 when it cannot: a list in another
	 * order.
	 */
	setMeshPieceList(mesh: number, count: number, groups: number, indices: number): number;
	/**
	 * Appends one band to a mesh's tree of cluster patches: `patches` records of eight words each,
	 * four floats of a bounding sphere and four integers of a run of indices, a parent and an
	 * error, then `indices` indices, at `meshArrays`'s address. A run's first index counts from the
	 * band's own indices, and a parent names a patch that the tree already holds. 1 when the mesh
	 * takes the band, 0 when it has no tree, and the code of the rule that refused it otherwise.
	 */
	appendMeshPatches(mesh: number, patches: number, indices: number): number;
	meshRadius(mesh: number): number;
	/** One axis of a mesh's bounding center, 0 for x, 1 for y and 2 for z, or 0 for an unknown mesh. */
	meshCenter(mesh: number, axis: number): number;
	/** A mesh's vertex count, or 0 for an unknown mesh. */
	meshVertexCount(mesh: number): number;
	/** A mesh's vertex format: its attribute bits and type fields, or 0 for an unknown mesh. */
	meshFormat(mesh: number): number;
	/**
	 * Turns a rectangle's rows over in place, so that its last row comes first, at `address` in the
	 * engine's memory: a canvas counts rows from its top, and a texture from the bottom. Each row is
	 * `rowBytes` long and there are `height` of them. The caller writes the rectangle first.
	 */
	turnRows(address: number, rowBytes: number, height: number): void;
	/**
	 * Writes new values of the attribute at vertex shader `location` into vertices `start` to
	 * `start + count` of a mesh, from `meshArrays`'s words: `components` values per vertex in the
	 * attribute's own type. The next frame uploads the bytes that changed. Returns the status.
	 */
	updateVertices(
		mesh: number,
		location: number,
		components: number,
		start: number,
		count: number,
	): number;
	/**
	 * Destroys `count` meshes whose ids `meshArrays`'s words hold: their data goes at once, and the
	 * next frame gives their ids to later meshes once no object or batch names them.
	 */
	destroyMeshes(count: number): number;
	/**
	 * Gives mesh `base` `count` lower levels of detail, whose mesh ids, then whose switch values as
	 * 32-bit floats, then whose switch measures, `meshArrays`'s words hold, from the most detailed
	 * down. The low 16 bits of `flags`, from the base level, mark the levels that hand over in a
	 * fading band, and the high 16 bits the levels whose switch is a measured error. With `count`
	 * 0 the mesh loses its levels. 0 for success.
	 */
	setMeshLevels(base: number, count: number, flags: number): number;
	/**
	 * Makes mesh `base`, whose vertex record holds its leaf cards, thin them with distance. The call
	 * values hold the size of a median card in the mesh's units, then the least share of its card
	 * area that draws, above 0 and at most 1. A size of 0 stops the thinning. The mesh and what
	 * draws it grow their bounds to hold every card wherever thinning puts it. 0 for success.
	 */
	setMeshCards(base: number): number;
	/**
	 * Watches the levels that the views pick for the mesh `base`, from the frame that the renderer
	 * began last on, in place of a watch that the mesh had. The loader of a model with staged levels
	 * waits on the watch before it downloads the next stage.
	 */
	watchStageLevels(base: number): number;
	/**
	 * The levels of the mesh `base` that a view picked since its watch began, one bit each, bit 0
	 * for the mesh itself. 0 for a mesh that no loader watches.
	 */
	stageLevelPicks(base: number): number;
	/**
	 * The bands of the mesh `base`'s tree of cluster patches that a view drew since its watch
	 * began, one bit each, bit 0 for the band that the file holds. 0 for a mesh that no loader
	 * watches.
	 */
	stageBandPicks(base: number): number;
	/** The frames that drew the mesh `base` since its watch began, 0 for a mesh that no watch has. */
	stageFrames(base: number): number;
	/**
	 * Stops watching the levels that the views pick for the mesh `base`, so the frames that follow
	 * pay nothing while no loader waits on it. The loader watches the mesh again when its camera
	 * could want another stage.
	 */
	unwatchStageLevels(base: number): number;
	/** The GPU bytes of every mesh: the mesh pages' buffers and the texture of morph deltas. */
	meshMemoryBytes(): number;
	/**
	 * Sets the GPU memory in KiB that the meshes (`MEMORY_LIMIT_GEOMETRY`) or the shadow maps
	 * (`MEMORY_LIMIT_SHADOWS`) may take, or 0 for no limit, from the next frame on.
	 */
	setMemoryLimit(cost: number, kib: number): number;
	/** A figure of the memory that has a limit: one of the `MEMORY_COST_*` codes. */
	memoryCost(figure: number): number;
	/**
	 * A material with a linear color and opacity. `shading` is one of the `SHADING_*` codes, and
	 * `features` holds `MATERIAL_FEATURE_*` bits, fixed from then on, as is the depth bias: three.js's
	 * polygon offset units and factor. `swayDistance` is the distance from the camera out to which a
	 * custom material's vertex offset moves, in meters, or 0 for every distance. `extras`
	 * holds `SHADING_EXTRA_*` bits: one draws the material's blended surfaces in the camera's
	 * one-sample layer while the scene has more than one sample, in place of the transparent pass.
	 */
	createMaterial(
		shading: number,
		features: number,
		r: number,
		g: number,
		b: number,
		a: number,
		biasConstant: number,
		biasSlope: number,
		swayDistance: number,
		extras: number,
	): number;
	/**
	 * Changes one value of a material, `param` (a `MATERIAL_PARAM_*` code), and keeps the others.
	 * The value takes as many of the first three call values as it has numbers. Colors are linear.
	 */
	setMaterialValue(material: number, param: number): number;
	/** Sets or clears one row flag (`MATERIAL_FLAG_*`) of a material after its creation. */
	setMaterialFlag(material: number, bit: number, on: boolean): number;
	/**
	 * Changes `count` custom values of a material, the first call values, from float `at` of its row
	 * of custom values: a custom material's uniform, as the shader compiler placed it.
	 */
	setMaterialValues(material: number, at: number, count: number): number;
	/**
	 * Gives a material the most that its vertex offset moves a vertex in a second, in meters, from
	 * the first two call values: what every copy moves by, and what each unit of a copy's scale adds.
	 */
	setMaterialSwaySpeed(material: number): number;
	/**
	 * Gives a material a map in `slot` (a `MAP_SLOT_*` code): a texture's handle, or none with 0.
	 * The shader reads it at the second texture coordinates when `secondUv` is 1.
	 */
	setMaterialMap(material: number, slot: number, texture: number, secondUv: number): number;
	/**
	 * Changes how far a standard material's displacement map moves vertices: `scale` for the
	 * map's white, plus `bias` for every vertex, in the mesh's units.
	 */
	setMaterialDisplacement(material: number, scale: number, bias: number): number;
	/**
	 * Destroys a material: objects that still use it draw nothing. Its place goes back at once
	 * when nothing uses it, and otherwise when its last user leaves it.
	 */
	destroyMaterial(material: number): number;
	/**
	 * Moves one object from material `from` to material `to`, both by id or 0 for none, in the
	 * count of each material's users.
	 */
	moveMaterialUser(from: number, to: number): number;
	/**
	 * The places of the material table that materials hold: the live ones, the destroyed ones that
	 * objects, batches, levels or the override material still use, and the ones that the frame
	 * being recorded may still draw.
	 */
	materialsTaken(): number;
	/**
	 * The destroyed materials that still hold their places, because something still uses them or
	 * the frame being recorded may still draw them.
	 */
	materialsWaiting(): number;
	/**
	 * The address of a live material's row, `SIZE_MATERIAL_BYTES` bytes that the `MATERIAL_PARAM_*`
	 * codes place, as the sketch last set them, or 0 for a material that is not live. Read it before
	 * the next call into the engine, which may move the row.
	 */
	materialRow(material: number): number;
	/** A live material's `MATERIAL_FEATURE_*` bits, or 0 for a material that is not live. */
	materialFeatures(material: number): number;
	/**
	 * What the pair of a mesh and a material, by engine ids, takes light from, whatever debug view
	 * draws: the `PAIR_LIGHT_*` bits, or 0 for a pair that no pipeline draws.
	 */
	pairLight(mesh: number, material: number): number;
	/**
	 * 1 when the range of the light in row `light` meets the world bounding sphere of the object
	 * `handle`, as the last transform update placed both, else 0. A light without a range reaches
	 * every object.
	 */
	lightReaches(light: number, handle: number): number;
	/**
	 * The gap in meters from the point or spot light in row `light` to the world bounding sphere of
	 * the object `handle`, as the last transform update placed both, and 0 when the light lies
	 * inside it. Answers -1 when the light is of another kind or the object is gone.
	 */
	shadowGap(light: number, handle: number): number;
	/** The radius in meters of the world bounding sphere of the object `handle`, or 0 when gone. */
	worldRadius(handle: number): number;
	/**
	 * 1 when a reflection probe at an intensity above 0 lights some of the world bounding sphere of
	 * the object `handle`, as the last transform update placed it, else 0.
	 */
	probesReach(handle: number): number;
	/**
	 * A texture with no texels yet, in `depth` layers of a texture array. `format` is a `FORMAT_*` code.
	 * `mipmaps` has the GPU make the mip levels; without it, `levels` is the mip levels that its data
	 * brings. The rest set its sampler with `ADDRESS_*` and `FILTER_*` codes. Returns its handle.
	 */
	createTexture(
		width: number,
		height: number,
		depth: number,
		format: number,
		mipmaps: boolean,
		levels: number,
		wrapU: number,
		wrapV: number,
		magFilter: number,
		minFilter: number,
		mipFilter: number,
		anisotropy: number,
	): number;
	/**
	 * A 3D texture with no texels yet, in a `FORMAT_*` code of linear 8-bit color or half floats,
	 * read with a linear filter and clamped at its edges. Returns its handle.
	 */
	createVolumeTexture(width: number, height: number, depth: number, format: number): number;
	/**
	 * A cube texture with faces of `size` texels a side and `levels` mip levels, in a `FORMAT_*`
	 * code of shared-exponent floats or half floats, whose texels bring every level, each level's
	 * six faces in turn, or of 8-bit sRGB texels and one level, whose faces come from six images.
	 * It has no texels yet. Returns its handle.
	 */
	createCubeTexture(size: number, levels: number, format: number): number;
	/**
	 * Gives a texture an image, uploaded with the `TEXTURE_PREMULTIPLIED_ALPHA` flag or 0, and
	 * returns the image's id for the thread that draws. An image of another size resizes it.
	 */
	setTextureImage(texture: number, width: number, height: number, flags: number): number;
	/**
	 * Gives a cube texture of 8-bit texels six images, one for each face from +X to -Z, uploaded
	 * with the `TEXTURE_PREMULTIPLIED_ALPHA` flag or 0, and returns the first image's id for the
	 * thread that draws. The other five take the ids after it.
	 */
	setCubeImages(texture: number, flags: number): number;
	/**
	 * Gives a cube texture of shared-exponent floats texels that a generator makes on the GPU, all
	 * in the first frame after the generator arrives, and returns the generator's id among the
	 * images' ids, for the thread that draws.
	 */
	generateTexture(texture: number): number;
	/**
	 * Makes a generated cube texture a map of the scene's sky, which fills once its generator ran
	 * and refreshes over the next frames, one of its `stages` stages a frame, whenever the sky
	 * changes. Before the scene's first sky background, the maps show the sky of the background's
	 * values, which TypeScript writes first.
	 */
	addSkyMap(texture: number, stages: number, capture: number): number;
	/**
	 * Sets reflection probe `slot`, adding it when the slot is empty: its box from the low corner to
	 * the high one, the point it captures from, its blend and intensity, its flags
	 * (`REFLECTION_PROBE_*`), the layers its captures draw and its priority. The first probe adds
	 * the six capture views, and fails when the view list has no room for them.
	 */
	setReflectionProbe(
		slot: number,
		lowX: number,
		lowY: number,
		lowZ: number,
		highX: number,
		highY: number,
		highZ: number,
		captureX: number,
		captureY: number,
		captureZ: number,
		blend: number,
		intensity: number,
		flags: number,
		layers: number,
		priority: number,
	): number;
	/** Removes reflection probe `slot`. The last probe takes the capture views with it. */
	removeReflectionProbe(slot: number): number;
	/** Makes reflection probe `slot` capture the scene again, in a frame soon. */
	captureReflectionProbe(slot: number): number;
	/** Sets the texels across each reflection probe map's largest level, 128, 256 or 512. */
	setProbeSize(size: number): number;
	/**
	 * Lets the clouds shade the scene from the next frame on, as the background's block says. With
	 * `own`, the cloud layers in the block cast the shadows, in the place of the sky's.
	 */
	setCloudShadows(own: boolean): number;
	/**
	 * Sets the terrain height map that casts the far sun shadow past the last cascade: `size`
	 * meters along each side centered on the origin, `resolution` samples along each side, the
	 * share `intensity` of the shadow that the sun draws, and `heights` row by row from the ground's
	 * low z corner. Returns 0 when it takes the map.
	 */
	setHeightMap(size: number, resolution: number, intensity: number, heights: Float32Array): number;
	/** Clears the terrain height map that casts the far sun shadow. */
	clearHeightMap(): number;
	/**
	 * 1 while a reflection probe waits for its first capture or for one that a recapture asked
	 * for, and 0 otherwise.
	 */
	probesWaiting(): number;
	/** 1 while a light's picture waits for its texture's texels to be copied, and 0 otherwise. */
	lightImagesWaiting(): number;
	/**
	 * Returns the image id under which TypeScript sends the generator that runs reflection probes'
	 * filters, once.
	 */
	probeGenerator(): number;
	/**
	 * Gives a texture texels of `width` x `height` in each layer, and returns the address that
	 * TypeScript writes them at: tightly packed rows, of blocks in a compressed format, layer after
	 * layer, and level after level for a texture whose data brings its mip levels.
	 */
	setTextureData(texture: number, width: number, height: number): number;
	/**
	 * Gives a rectangle of a texture new texels: `width` x `height` at (`x`, `y`) in its first
	 * layer's level 0, and returns the address that TypeScript writes them at: tightly packed rows,
	 * the rectangle's bottom row first. Returns 0 while the texture still waits for all its texels,
	 * because a rectangle cannot fill the rest. The rectangle uploads within the frame's budget and
	 * makes its mip levels again.
	 */
	setTextureRegion(texture: number, x: number, y: number, width: number, height: number): number;
	destroyTexture(texture: number, frame: number): number;
	/**
	 * Tells the texture store what the thread that draws has: images received, and frames taken.
	 * Then the store fits the textures to their memory budget.
	 */
	syncTextures(imagesArrived: number, framesTaken: number): void;
	/**
	 * Puts a texture into a residency group: 0 for the first view, or a later group, whose uploads
	 * wait behind every earlier group's. A texture whose texels wait moves to its group's place.
	 */
	setTextureGroup(texture: number, group: number): number;
	/** Sets a texture's order among its residency group's own: a higher number uploads earlier. */
	setTexturePriority(texture: number, priority: number): number;
	/** Makes a texture's first upload progressive; `holdBack` is the levels it may leave out. */
	setTextureProgressive(texture: number, holdBack: number): number;
	/** Holds every hidden full chain while `held` is true, so the first frame draws reduced maps. */
	setTextureFullChains(held: boolean): number;
	/** Notes that the page can load a texture's texels again from its file, at any mip level. */
	setTextureReloadable(texture: number, whole: boolean): number;
	/**
	 * The next texture whose texels the page should load again, or 0 for none. `textureStat` gives
	 * the levels to leave out and the hidden texture that takes the texels.
	 */
	takeTextureReload(): number;
	/** Stops a texture's load again for good: it keeps the levels it holds and drops no more. */
	failTextureReload(texture: number): void;
	/** One of the texture store's numbers, by `TEXTURE_STAT_*` code; `texture` names one texture. */
	textureStat(field: number, texture: number): number;
	/** The array layer that a map of the texture samples now. */
	textureLayer(texture: number): number;
	/** Changes one of the texture store's settings, by `TEXTURE_OPTION_*` code. */
	setTextureOption(option: number, value: number): number;
	/**
	 * Sets up the shadow atlas of point and spot lights: its most tiles, the texels on each side of
	 * each, and whether point lights cast shadows.
	 */
	setShadowTiles(tiles: number, size: number, pointShadows: boolean): number;
	/**
	 * Draws from a camera object with a perspective lens and the objects on `layers`. The call
	 * values give the vertical field of view in degrees, the near distance and the far distance.
	 * With `target` set to `CAMERA_TARGET_SHADOWS`, the camera fits the main directional light's
	 * shadow cascades instead.
	 */
	setPerspectiveCamera(camera: number, layers: number, target: number): number;
	/**
	 * Draws from a camera object with an orthographic lens and the objects on `layers`. The call
	 * values give the view's height and width, where a width of 0 follows the canvas's aspect
	 * ratio, how far right of and above the camera's axis it is centered, and the near and far
	 * distances. `target` acts as in `setPerspectiveCamera`.
	 */
	setOrthographicCamera(camera: number, layers: number, target: number): number;
	/** Fits the main directional light's shadow cascades to the drawing camera's view again. */
	clearShadowCamera(): number;
	/**
	 * Adds a pass of `kind` (`PASS_KIND_SCENE` or `PASS_KIND_REFLECTION`) named `pass`, which draws
	 * into a target named `target` and reads the targets named in `reads`, one per line. With
	 * `clears`, the target clears to the exposed linear color `r`, `g`, `b`, `a`. A scene pass has
	 * a `width` x `height` target, or with a width of 0, one of `scale` of the render size each
	 * way. A reflection pass mirrors across the plane through the point (`px`, `py`, `pz`) with
	 * normal (`nx`, `ny`, `nz`), its target takes `scale` of the render size each way, or the share
	 * that `setReflectionScale` sets for 0, and it draws the objects on `layers`, or the camera's
	 * for -1. Either draws in one frame of every `every`. Returns the view's place from 1, or 0 on
	 * failure: the render graph's errors (1502 to 1505), whose message `renderGraphMessage` gives.
	 */
	addPass(
		kind: number,
		pass: string,
		target: string,
		reads: string,
		width: number,
		height: number,
		clears: boolean,
		r: number,
		g: number,
		b: number,
		a: number,
		scale: number,
		every: number,
		layers: number,
		nx: number,
		ny: number,
		nz: number,
		px: number,
		py: number,
		pz: number,
	): number;
	/**
	 * Adds a full-screen pass named `pass`, which draws the compiled WGSL of render pipeline
	 * template `template` over the whole of a target named `target`: of `width` x `height`
	 * texels, or with a width of 0, of `scale` of the render size each way. It reads the input
	 * image `source` (`PASS_SOURCE_*`), the scene's depth with the flag `EFFECT_DEPTH`, the
	 * uniforms at `effectValues` and the textures at `effectTextures`, in one frame of every
	 * `every`. A fragment form of a compute pass draws a target of `format`, a draw list format
	 * code, or of the scene's views' format with 0. Returns the view's place from 1, or 0 on
	 * failure, as `addPass` does.
	 */
	addFullscreenPass(
		pass: string,
		target: string,
		width: number,
		height: number,
		scale: number,
		every: number,
		template: number,
		flags: number,
		source: number,
		fallback: number,
		history: number,
		layers: number,
		steps: number,
		format: number,
	): number;
	/**
	 * Adds a compute pass named `pass`, which runs the compiled WGSL of compute pipeline template
	 * `template` over the whole of a target named `target`: of `width` x `height` texels, or with
	 * a width of 0, of `scale` of the render size each way. It writes the target as a storage
	 * texture of `format`, a draw list format code, over a workgroup of `workgroup` invocations
	 * packed one axis to a byte, and dispatches `counts` workgroups along each axis packed the same
	 * way, or covers the target when every count is 0. It reads its uniforms at `effectValues` and
	 * its textures at `effectTextures`, in one frame of every `every`. Returns the view's place
	 * from 1, or 0 on failure, as `addPass` does.
	 */
	addComputePass(
		pass: string,
		target: string,
		width: number,
		height: number,
		scale: number,
		every: number,
		template: number,
		format: number,
		workgroup: number,
		counts: number,
		afterScene: number,
		countsBuffer: number,
		instancesBuffer: number,
		instancesBytes: number,
		history: number,
		layers: number,
		steps: number,
	): number;
	/**
	 * Gives the compute pass of view place `place` the uniforms at `effectValues` and the textures
	 * at `effectTextures`, from the next frame on. Returns 0, or the render graph's code for a
	 * texture that closes a loop of passes.
	 */
	setComputeValues(place: number): number;
	/** Gives the compute pass of view place `place` the runs that a frame records. */
	setComputeSteps(place: number, steps: number): number;
	/** Asks the compute pass of view place `place` to clear both states before its next run. */
	resetComputeState(place: number): number;
	/**
	 * Adds a view that draws the scene into a rectangle of the canvas, which the first four call
	 * values name: its left and top, then its width and height, as fractions of the canvas. The
	 * view's lens goes to it through `setPerspectiveCamera` or `setOrthographicCamera` with
	 * `CAMERA_TARGET_PASS_VIEWS` plus its place. Returns the view's place from 1, or 0 when the
	 * frame draws the most views already.
	 */
	addSceneView(): number;
	/**
	 * Sets the rectangle of the view at `place` from the first four call values, as `addSceneView`
	 * gives them.
	 */
	setSceneViewRect(place: number): number;
	/** Removes the view at `place`, from the next frame on. */
	removeSceneView(place: number): number;
	/**
	 * Makes an overlay of the objects on `layers`, which measures in CSS pixels until a camera call
	 * with `CAMERA_TARGET_OVERLAYS` plus its place gives it a lens. Returns its place from 1, or 0
	 * when the scene has the most overlays already.
	 */
	createOverlay(layers: number): number;
	/** Shows or hides the overlay at `place`, from the next frame on. */
	setOverlayEnabled(place: number, enabled: boolean): number;
	/** Makes the overlay at `place` measure in CSS pixels again. */
	clearOverlayCamera(place: number): number;
	/** Removes the overlay at `place`, whose objects draw in the scene again. */
	destroyOverlay(place: number): number;
	/**
	 * True when an overlay draws the mesh with the material, both by id, for the object in scene
	 * slot `slot`, or for a batch with 0.
	 */
	drawsOnOverlay(mesh: number, material: number, slot: number): boolean;
	/**
	 * Gives the full-screen pass of a view place the uniforms at `effectValues` and the textures at
	 * `effectTextures`, from the next frame on, or fails with the render graph's error.
	 */
	setPassValues(place: number): number;
	/**
	 * Sets the share of the render size each way that the targets of reflection passes without a
	 * scale of their own take: the first call value.
	 */
	setReflectionScale(): number;
	/** Sets the most area lights that one frame shades. */
	setAreaLightCap(cap: number): number;
	/** Fits the light clusters' depth slices to the depth that the frame before measured, or not. */
	setLightFit(enabled: number): number;
	/** Makes room for the area lights' tables; the address of their half floats, or 0. */
	areaLightTables(): number;
	/** Marks the area lights' tables as written, so frames light with area lights. */
	finishAreaLightTables(): number;
	/**
	 * Makes room for a light's image of `size` texels a side; the address of its half floats, or 0.
	 */
	lightImage(light: number, size: number): number;
	/** Marks a light's image as written, so frames show it. */
	finishLightImage(light: number): number;
	/**
	 * Gives a light an image of `size` texels a side whose texels come from a texture, which a
	 * frame copies into the image once the texture's texels are on the GPU.
	 */
	setLightMapTexture(light: number, texture: number, size: number): number;
	/**
	 * Lets light `to` show light `from`'s picture from the same place; 1, or 0 when `from` has none.
	 */
	shareLightImage(from: number, to: number): number;
	/** Takes a light's image away. */
	removeLightImage(light: number): number;
	/** Draws the physical sky from its tables while `on`, else the analytic sky in its place. */
	setPhysicalSky(on: boolean): number;
	/** Sets the steps of each ray of the sky's volumetric cloud tier: 0 draws the flat layer. */
	setCloudSteps(steps: number): number;
	/**
	 * Keeps the physical sky's tables and the cloud noise field on the GPU while `keep`, in frames
	 * that draw neither; else the first such frame frees them.
	 */
	setKeepSkyTiers(keep: boolean): number;
	/**
	 * Says whether the next frame builds another preset's pipelines ahead, and whether such builds
	 * stall the frames, so that the core knows which pipelines the thread that draws may hold.
	 */
	setBuildsAhead(ahead: boolean, stalled: boolean): number;
	/** Removes the scene pass of a view place, or fails with the render graph's error. */
	removeScenePass(place: number): number;
	/** Switches the scene pass of a view place on or off. */
	setScenePassEnabled(place: number, enabled: boolean): number;
	/** Gives the scene pass of a view place a cadence of one frame in `every`, without a compile. */
	setScenePassEvery(place: number, every: number): number;
	/**
	 * Makes room for `words` 32-bit words of the boxes that `setPassSurfaces` reads or the heights
	 * that `setGroundCover` reads, and returns their address.
	 */
	coverStaging(words: number): number;
	/**
	 * Names the surfaces that show a reflection pass, as `count` boxes in the staging words: the
	 * least x, y and z of each as floats, then the greatest. The pass then draws only in frames
	 * whose cameras may see one of them. Below 0, it draws whatever the cameras see.
	 */
	setPassSurfaces(place: number, count: number): number;
	/**
	 * Sets the ground that hides what is behind it: a square about the origin with `side` cells
	 * along each side, whose lowest heights are in the staging words. The call values hold its width
	 * in meters. A `side` of 0 takes it away.
	 */
	setGroundCover(side: number): number;
	/**
	 * Sets how the ground of `setGroundCover` draws, from the call values: the x, y and z of the
	 * place that picked its cells, the width of the finest cells in meters, and the widest cell for
	 * each meter of its distance from that place. While `drawn` is false, the ground hides nothing.
	 */
	setGroundCells(drawn: boolean): number;
	/** Creates a texture that shows the target of a scene pass's view place; 0 on failure. */
	createPassTexture(place: number, width: number, height: number): number;
	/** The message of the last render graph error, with the passes and resources by name. */
	renderGraphMessage(): string;
	/** The render graph of the passes as they are now, as Graphviz DOT text. */
	renderGraphDot(): string;
	/**
	 * Turns the development probe of the two-step pass on. Its answers stay zero until it is on, so
	 * nothing reads them unless the page asked.
	 */
	setDebugTwoStep(on: boolean): void;
	/**
	 * The two-step answers of the last recorded frame, as the address of five 32-bit words: whether
	 * the frame wanted the two-step pass, declared it, had its second step built and drew it, then
	 * the render scale in thousandths. Zero until `setDebugTwoStep(true)`.
	 */
	debugTwoStep(): number;
	/**
	 * Adds a row to the light table for the object `handle`; `kind` is one of the `LIGHT_KIND_*`
	 * codes. Returns the light's id.
	 */
	createLight(handle: number, kind: number): number;
	/** Adds a light for object `handle` with the kind, colors and numbers of `light`. */
	copyLight(light: number, handle: number): number;
	destroyLight(light: number): number;
	/**
	 * Sets one of a light's linear colors to the first three call values: `which` is one of the
	 * `LIGHT_COLOR_*` codes.
	 */
	setLightColor(light: number, which: number): number;
	/**
	 * Sets one of a light's numbers to the first call value: `which` is one of the `LIGHT_VALUE_*`
	 * codes.
	 */
	setLightValue(light: number, which: number): number;
	/**
	 * Sets the object whose shadow a directional light draws into a tile of its own to `object`, or
	 * stops with 0.
	 */
	setLightHero(light: number, object: number): number;
	/**
	 * Sets the number that each light created from now on starts with to the first call value:
	 * `which` is one of the `LIGHT_VALUE_*` codes.
	 */
	setLightDefault(which: number): number;
	/** Sets the linear background color to the first three call values. */
	setBackground(): number;
	/**
	 * The address of the block of post-processing values (`POST_VALUE_*`), 32-bit floats that
	 * TypeScript writes before it calls `setOutput`, `setBloom`, `setAo`, `setLut`, `setVignette`,
	 * `setSharpen` or `setOutline`.
	 */
	postValues(): number;
	/** The tone mapping, by code, and the exposure from the post-processing values, from the next frame on. */
	setOutput(toneMapping: number): number;
	/** Turns bloom on with the post-processing values' intensity, threshold, blend and weights, or off. */
	setBloom(on: boolean): number;
	/** The texels on the short side of bloom's base, and the governor's halvings of it, from the next frame on. */
	setBloomChain(size: number, halvings: number): number;
	/** Turns ambient occlusion on with the post-processing values' settings, or off. */
	setAo(on: boolean): number;
	/**
	 * The size of ambient occlusion's targets, in thousandths of the render size each way, from
	 * the next frame on: 0 draws none.
	 */
	setAoScale(thousandths: number): number;
	/**
	 * The steps of each march of the main directional light's contact shadows, from the next frame
	 * on: 0 draws none.
	 */
	setContactSteps(steps: number): number;
	/** Turns depth of field on with the post-processing values' lens, blur and focus, or off. */
	setDof(on: boolean): number;
	/** Turns motion blur on with the post-processing values' shutter and longest streak, or off. */
	setMotionBlur(on: boolean): number;
	/** Draws no motion blur in the next frame, and starts temporal anti-aliasing's history again. */
	cutPost(): number;
	/** Turns screen-space reflections on with the post-processing values' settings, or off. */
	setSsr(on: boolean): number;
	/**
	 * 1 when the frame recorded last draws with what the frame before it drew, as screen-space
	 * reflections or bounce light read it, or when temporal anti-aliasing is on for the next
	 * frame, whose record advances its history before its passes build, else 0.
	 */
	readsLastFrame(): number;
	/**
	 * The size of screen-space reflections' grid in thousandths of the render size, and the most
	 * steps of their march, from the next frame on: a size of 0 draws none.
	 */
	setSsrQuality(thousandths: number, steps: number): number;
	/**
	 * The rays that each texel of screen-space bounce light casts, from the next frame on: 0 draws
	 * none.
	 */
	setBounceRays(rays: number): number;
	/** The taps of depth of field's gather, from the next frame on: 0 draws none. */
	setDofTaps(taps: number): number;
	/** The taps of motion blur's gather, from the next frame on: 0 draws none. */
	setMotionBlurSamples(samples: number): number;
	/**
	 * The generation of the plan's texture list, which changes when a pass change makes the frame
	 * make some targets again. A frame's list recorded under an older generation names textures
	 * that a later plan replaced, so the thread that draws skips it.
	 */
	planEpoch(): number;
	/** The taps of each step of the subsurface blur, from the next frame on: 0 draws no blur and lets the lookup draw. */
	setSubsurfaceTaps(taps: number): number;
	/**
	 * Temporal anti-aliasing, a prototype: the history's share in thousandths, 0 for off, whether
	 * the camera takes its sub-pixel offsets, whether the cheaper path draws, the bits of the
	 * transparency signals that lower the history, whether the history follows the exposure, and
	 * the bits of the temporal upscale, a trial that takes the resolve's place, or 0 without it.
	 */
	setTaa(
		feedback: number,
		jitter: boolean,
		phone: boolean,
		reactive: number,
		exposure: boolean,
		upscale: number,
	): number;
	/** Turns automatic exposure on with the post-processing values' settings, or off. */
	setAutoExposure(on: boolean): number;
	/** Turns local exposure on with the post-processing values' settings, or off. */
	setLocalExposure(on: boolean): number;
	/** The meter of automatic exposure, from the next frame on: 0 the downsample, 1 the histogram. */
	setExposureMeter(meter: number): number;
	/**
	 * Makes a particle system of `capacity` records for the object in scene slot `slot`, and
	 * returns its id, or 0 when the scene holds the most systems already.
	 */
	createParticles(slot: number, capacity: number): number;
	/** Forgets a particle system and frees its records. */
	destroyParticles(id: number): number;
	/** The address of a particle system's records in engine memory, or 0 for no such system. */
	particleRecords(id: number): number;
	/** The address of a particle system's values, then its frame's values, or 0 for none. */
	particleValues(id: number): number;
	/** Marks `count` records of a particle system from `start` on for the next frame's upload. */
	markParticleRecords(id: number, start: number, count: number): number;
	/** Marks a particle system's values for the next frame's upload. */
	markParticleValues(id: number): number;
	/**
	 * Makes room for `count` births' parameters in the core's block, nine numbers per birth, and
	 * returns the address of its first number, or 0 when the memory cannot grow.
	 */
	particleRecordBlock(count: number): number;
	/**
	 * Writes the records of `count` births from the core's block, from record `first` on, and
	 * marks them for the next frame's upload.
	 */
	writeParticleRecords(id: number, count: number, first: number): number;
	/**
	 * Takes whole `seconds` off the birth times of records `from` to `to`, which moves the time
	 * that they count from, and marks them.
	 */
	shiftParticleRecords(id: number, from: number, to: number, seconds: number): number;
	/**
	 * Makes room for a particle system's emitter block of `floats` numbers and returns its
	 * address, or 0 for no such system or when the memory cannot grow.
	 */
	particleEmitterBlock(id: number, floats: number): number;
	/** Reads an emitter's settings from its block and starts its births and its time base again. */
	configureParticleEmitter(id: number): number;
	/** The address of a system's sub-emitter inverse world matrices, 16 numbers each, or 0. */
	particleSubMatrices(id: number): number;
	/** Emits a particle system's frame, fires its due sub-emitters, and moves its time base. */
	emitParticleFrame(id: number): number;
	/** Starts the list of the lights that a system's particles carry again, with room for `count`. */
	clearParticleLights(id: number, count: number): number;
	/** Adds light `light`, whose object is `object`, to those that a system's particles carry. */
	addParticleLight(id: number, light: number, object: number): number;
	/** Emits `count` particles of a system at once, at the place and velocity in its block. */
	burstParticles(id: number, count: number): number;
	/**
	 * Turns each camera view's depth prepass on or off from the next frame on. Ambient occlusion,
	 * contact shadows, the bounce light and screen-space reflections still draw it while they run.
	 */
	setDepthPrepass(on: boolean): number;
	/** Lets soft particles fade near the surfaces behind them, or draws them with hard edges. */
	setSoftParticles(on: boolean): number;
	/**
	 * Makes a draw of `vertices` vertices for each of `instances` copies for the object in scene
	 * slot `slot`, and returns its id, or 0 when the scene holds the most draws already.
	 */
	createVertexDraw(slot: number, vertices: number, instances: number): number;
	/** Forgets a draw that makes its own vertices. */
	destroyVertexDraw(id: number): number;
	/** Sets the vertices of one shape and the number of its copies of such a draw. */
	setVertexDrawCounts(id: number, vertices: number, instances: number): number;
	/**
	 * Makes a draw of at most `capacity` instances for the object in scene slot `slot`, whose
	 * instance count the GPU writes, and returns its id, or 0 when the scene holds the most such
	 * draws already.
	 */
	createFeatureInstances(slot: number, capacity: number): number;
	/** Forgets a draw whose instance count the GPU writes. */
	destroyFeatureInstances(id: number): number;
	/** The id of the per-instance buffer that such a draw reads. */
	featureInstanceBuffer(id: number): number;
	/** The id of the count word that such a draw takes. */
	featureInstanceCountBuffer(id: number): number;
	/**
	 * Sets the count that a shadow view draws and that a page without compute sets for a draw
	 * whose instance count the GPU writes.
	 */
	setFeatureInstanceCount(id: number, count: number): number;
	/**
	 * Tells the engine whether the add-on's feature draws now. A draw that is not ready records no
	 * draw, no conversion and no count copy. Returns 1 for a draw that does not exist.
	 */
	setFeatureInstanceReady(id: number, ready: boolean): number;
	/**
	 * Writes `count` per-instance rows from `values` at row `start`, as the engine's instance
	 * buffers hold them: three world-matrix rows, then the ids. Returns 0, or 1 for values that a
	 * draw does not take.
	 */
	setFeatureInstanceRows(id: number, start: number, count: number, values: Float32Array): number;
	/** Turns software occlusion culling on or off from the next frame on, where the path culls on the CPU. */
	setSoftwareOcclusion(on: boolean): number;
	/**
	 * Notes the GPU's time for a frame that it finished, from the frame's submit to its completion,
	 * in microseconds, which GPU occlusion culling's check compares with its passes on and off.
	 */
	gpuFrameTime(frame: number, micros: number): number;
	/** Notes that the thread that draws can never build a render pipeline of the draw lists. */
	pipelineLost(id: number): number;
	/** Sets the control slot that GPU occlusion culling's reads of its counts raise. */
	setOcclusionReadSlot(slot: number): number;
	/** Lets materials with parallax draw it, or draws them with their displacement alone. */
	setParallax(on: boolean): number;
	/**
	 * Draws the blended surfaces in the camera's moment transparency layer from the next frame on,
	 * as the quality preset's `momentTransparency` says.
	 */
	setMomentTransparency(on: boolean): number;
	/**
	 * Sets the pixels that software occlusion culling's buffer holds about from the next frame
	 * on, or 0 for the core's default, where the path culls on the CPU.
	 */
	setOcclusionBuffer(pixels: number): number;
	/**
	 * Holds GPU occlusion culling's passes on in every frame from the next one on, without its
	 * check's trials, or lets the check judge them again. The WebGL2 path ignores it.
	 */
	holdOcclusionCheck(held: boolean): number;
	/**
	 * Notes that the page draws fixed frames, as hold mode and a replay do: their
	 * first frame creates every pipeline that a later frame draws with, where a live start builds
	 * some behind its first frame. The WebGL2 path ignores it.
	 */
	setFixedFrames(fixed: boolean): number;
	/**
	 * 1 while a pipeline that a live start builds behind its first frame is not yet built or not
	 * yet asked for, so frames still draw without it; 0 once every such pipeline is built.
	 */
	latePipelinesPending(): number;
	/**
	 * Readies the bounce light's measure while control slot `slot` is not 0, and has it count in
	 * run `run`, from 1, each count raising the slot once it is in engine memory. A run of 0 counts
	 * nothing, and a slot of 0 forgets the measure. The highest run, `0xffffffff`, has the light
	 * rest while it shows nowhere, and the page then only takes each count.
	 */
	measureBounce(run: number, slot: number): number;
	/**
	 * Takes the count of the bounce light's measure that came back, once the page saw its slot rise:
	 * the texels that the light changes plus 1, or 0 when no count of the current run came back.
	 * The texels that the count read go in the call values' first word.
	 */
	takeBounceMeasure(): number;
	/**
	 * 1 while a count of the bounce light's measure is on its way back: a recorded frame counted,
	 * and the page has not taken the count yet; else 0.
	 */
	bounceMeasurePending(): number;
	/**
	 * 1 when the camera's drawn objects changed as a whole since the bounce light's verdict marked
	 * them, which then moves the mark; else 0. A `mark` of 1 moves the mark to the view as it
	 * stands either way. 0 before the first recorded frame.
	 */
	bounceViewChanged(mark: number): number;
	/**
	 * A key of where the lights that give light stand and which way they point, in coarse steps,
	 * from the frame that last ran, for the bounce light's verdict.
	 */
	bounceLightPlaces(): number;
	/**
	 * Grades the canvas color with the color grading table in a 3D texture, or with none for 0,
	 * from the next frame on, with the post-processing values' intensity and domain.
	 */
	setLut(texture: number): number;
	/**
	 * Grades the canvas color with the built-in grading table in a 3D texture, or with none for 0,
	 * from the next frame on: a job worker baked the sketch's grading values into it.
	 */
	setGrade(texture: number): number;
	/**
	 * Turns the vignette on with the post-processing values' intensity, size, falloff and roundness,
	 * or off.
	 */
	setVignette(on: boolean): number;
	/** Turns the sharpening on with the post-processing values' strength, or off. */
	setSharpen(on: boolean): number;
	/** Turns outlines on with the post-processing values' line colors and width, or off. */
	setOutline(on: boolean): number;
	/**
	 * The address of a custom effect's uniforms (`EFFECT_FLOATS` 32-bit floats), which TypeScript
	 * writes before it calls `setEffect`.
	 */
	effectValues(): number;
	/**
	 * The address of a custom effect's or full-screen pass's texture handles (`EFFECT_TEXTURES`
	 * 32-bit words), which TypeScript writes with its uniforms.
	 */
	effectTextures(): number;
	/**
	 * Sets the custom effect at a place in the order effects run, from the next frame on: its render
	 * pipeline template, its flags (`EFFECT_DEPTH`), the uniforms at `effectValues` and the textures
	 * at `effectTextures`. Template 0 removes the effect at the place and every one after it.
	 */
	setEffect(index: number, template: number, flags: number): number;
	/**
	 * Draws the `length` custom effects from a place on as one group, with the joined shader of
	 * render pipeline template `template`, from the next frame on, once its pipeline is built.
	 * Template 0 ends the group that starts at the place.
	 */
	setEffectGroup(index: number, length: number, template: number): number;
	/**
	 * Folds the custom effects from a place on into the final pass, with the final pass's build of
	 * render pipeline template `template`, from the next frame on, while nothing reads the image
	 * between them. Template 0 folds none.
	 */
	setEffectFold(index: number, template: number): number;
	/**
	 * Maps HDR color with the custom tone curve whose builds take the render pipeline templates from
	 * `template` on, or with the curve that `setOutput` sets for 0, from the next frame on.
	 */
	setToneCurve(template: number): number;
	/**
	 * The address of the block of the environment's values (`ENVIRONMENT_VALUE_*`), 32-bit floats
	 * that TypeScript writes before it calls `setEnvironment`.
	 */
	environmentValues(): number;
	/**
	 * Lights the scene with the environment whose prefiltered light is a cube texture, or with none
	 * for 0, from the next frame on, with the environment's values.
	 */
	setEnvironment(texture: number): number;
	/**
	 * The address of the block of the light probe grid's values (`LIGHT_PROBE_VALUE_*`), 32-bit
	 * floats that TypeScript writes before it calls `setLightProbeGrid`.
	 */
	lightProbeValues(): number;
	/**
	 * Lights the scene with the light probe grid whose coefficients are 3D texture `texture`, or
	 * with none when `texture` is 0, from the next frame on.
	 */
	setLightProbeGrid(texture: number): number;
	/**
	 * Draws the scene into a target of another format, by code, with another anti-aliasing mode, by
	 * code, from the next frame on.
	 */
	setCanvasOutput(sceneColor: number, antialias: number, truncates: boolean): number;
	/**
	 * Says whether the device draws the motion target with one sample, and with MSAA's samples, as
	 * the page's device check found.
	 */
	allowMotion(oneSample: boolean, multisampled: boolean): number;
	/**
	 * 1 when the frame's passes read the motion since the frame before, as the motion debug view
	 * does, so a held frame needs the frame before it drawn first, else 0.
	 */
	holdsFrameBefore(): number;
	/** Whether the render scale can drop below the whole canvas, from the next frame on. */
	setRenderScaling(scaling: boolean): number;
	/**
	 * The device pixels per CSS pixel of the canvas, the first call value, which size sprites given
	 * in screen pixels.
	 */
	setPixelRatio(): number;
	/**
	 * The shadow filter's texels on each side, 3 or 5, the frames between two draws of a far
	 * shadow cascade, from 1 to 8, whether a far cascade draws out of turn to follow a moving
	 * caster, the taps of the disc that blends the soft edges of a light with an angular size, or
	 * 0 for none, whether the cascades keep their still casters in a map of their own, and the
	 * trace steps of each height-map far shadow ray, from the next frame on. The call values give
	 * the share of each cascade's length over which it blends into the next, from 0 to 0.5, and the
	 * MiB that the shadow maps may take together before the cascades keep no still casters, or
	 * `Infinity` for no limit.
	 */
	setShadowQuality(
		filter: number,
		farInterval: number,
		followMovers: boolean,
		softTaps: number,
		keepStill: boolean,
		landSteps: number,
	): number;
	/**
	 * How objects and batches pick their meshes' levels of detail, from the next frame on. The call
	 * values give the error in pixels under which a coarser level draws, 0 for none, the error in
	 * texels under which a shadow caster's coarser level draws, 0 for none, and the size in pixels
	 * of a median leaf card at which leaf cards start to thin, 0 for none. `fades` says whether two levels hand over in a fading band,
	 * and `governed` whether the frame-time governor raised the thresholds above the settings' own.
	 */
	setLevelQuality(fades: boolean, governed: boolean): number;
	/**
	 * What casts shadows in the last recorded frame: the main directional light's cascades in the
	 * bits of `SHADOW_CASTERS_CASCADE_MASK`, and `SHADOW_CASTERS_TILES` when point or spot lights
	 * cast shadows.
	 */
	shadowCasters(): number;
	/** 1 while some mesh has levels of detail, which the governor's detail steps need, else 0. */
	hasLevels(): number;
	/**
	 * The address of the block of the background's values (`BACKGROUND_VALUE_*`), 32-bit floats
	 * that TypeScript writes before it calls `setBackgroundSource`.
	 */
	backgroundValues(): number;
	/**
	 * Draws a source (`BACKGROUND_KIND_*`) behind every object in the camera's view, with the
	 * background's values: texture or cube texture `texture`, or none for the sky. `NONE` leaves
	 * the background color alone.
	 */
	setBackgroundSource(kind: number, texture: number): number;
	/**
	 * Draws the sky layer of render pipeline template `template` over the background, with the share
	 * `sun` of the sun that it hides, its `opacity`, and `refresh` seconds between the sky map's
	 * captures of it. `map` is the same WGSL built into the shader that fills the sky map's cube
	 * faces, and `slot` the control slot that a map's light capture raises once its coefficients
	 * are in engine memory. Removes the layer for template 0.
	 */
	setSkyLayer(
		template: number,
		map: number,
		sun: number,
		opacity: number,
		refresh: number,
		slot: number,
	): number;
	/**
	 * The scene's fog: its curve (`FOG_CURVE_*`), or none. The call values give its linear color,
	 * the density of exponential and exponential squared fog, the near and far distances of linear
	 * fog, the height where the fog has that density, its height falloff, its sun glow and the
	 * glow's exponent.
	 */
	setFog(curve: number): number;
	/**
	 * Turns the volumetric fog on, or off: the light of the sun and the point and spot lights that
	 * the scene's fog scatters toward the camera, through their shadows. The call values give how
	 * much light the fog scatters, the anisotropy, the distance that its grid reaches and the fog's
	 * density.
	 */
	setFogVolume(on: boolean): number;
	/** The address of the local fog volumes' block, which a sketch's `setFog` writes. */
	fogVolumeValues(): number;
	/** Sets the scene's first `count` local fog volumes from that block, from the next frame on. */
	setFogVolumes(count: number): number;
	/** The slices of the volumetric fog's grid, from the next frame on: 0 draws none. */
	setFogSlices(slices: number): number;
	/** The governor's halvings of the slices that each frame draws of the volumetric fog's grid. */
	setFogHalvings(halvings: number): number;
	/**
	 * Draws the scene with a debug view (`DEBUG_VIEW_*`), or with its materials with
	 * `DEBUG_VIEW_LIT`, from the next frame on.
	 */
	setDebugView(view: number): number;
	/**
	 * Forces the values of every material row that the GPU reads, from the next frame on, by the
	 * bits of `DEBUG_ROWS_*` in `switches`: light-map intensity 0, no light-map direction, and every
	 * metal's environment strength 0 or at least 1. 0 gives the GPU the materials' own values. The
	 * core's rows keep the sketch's values.
	 */
	setDebugRows(switches: number): number;
	/**
	 * Draws every mesh of the main pass with the material whose id is `material` in place of its
	 * own, or with its own materials with 0, from the next frame on.
	 */
	setOverrideMaterial(material: number): number;
	/**
	 * The layers whose objects decals mark, as a 32-bit mask. An object that is also on another
	 * layer draws again after the decals.
	 */
	setDecalLayers(mask: number): number;
	// The animation table. Ids that its create calls return, and that its other calls take, are the
	// table's ids plus one; a create call returns 0 on failure.
	/** Creates the animation table for `instances` animated objects with `joints` joints in all. */
	initAnimations(instances: number, joints: number): number;
	/** Makes room for `words` staging words of animation data and returns their address. */
	animationStaging(words: number): number;
	/**
	 * Creates a skeleton from the staging words: each joint's parent, then its rest pose
	 * (`ANIMATION_REST_FLOATS` floats), then its inverse bind matrix (12 floats, row-major 3 × 4).
	 */
	createSkeleton(joints: number): number;
	/**
	 * Destroys a skeleton with its clips and joint masks. Fails with 1111 while an animated
	 * instance uses it.
	 */
	destroySkeleton(skeleton: number): number;
	/**
	 * Creates a clip from the staging words: `tracks` headers of `ANIMATION_TRACK_WORDS` words
	 * (joint, channel, interpolation, key count), then each track's key times and values, resampled
	 * at `rate` keys per second.
	 */
	createClip(skeleton: number, tracks: number, rate: number): number;
	/**
	 * Starts resampling a clip of the staging words, as `createClip` reads them, on a job worker
	 * between frames. Returns a ticket for `clipReady`, plus one, or 0 on failure.
	 */
	createClipLater(skeleton: number, tracks: number, rate: number): number;
	/**
	 * The clip of a `createClipLater` ticket: its id plus one once it is resampled,
	 * `ANIMATION_CLIP_PENDING` before that, or 0 on failure. Without job workers it resamples the
	 * clip itself.
	 */
	clipReady(ticket: number): number;
	/**
	 * The clips so far that the core resampled at each frame, plus one. The others held keys on
	 * their frames already, as the asset tool writes them, and were copied.
	 */
	resampledClips(): number;
	/**
	 * Adds an animated instance of a skeleton, which moves the object of handle `object`: a
	 * look-at aims from that object's place. The handle 0 names no object.
	 */
	createAnimatedInstance(skeleton: number, object: number): number;
	/**
	 * The most animated instances that the animation table holds now. A new instance that does not
	 * fit grows the table, which moves its arrays.
	 */
	animationCapacity(): number;
	/**
	 * Makes the table of joint overrides and look-at targets (`ANIMATION_FIELD_JOINT_OVERRIDES`
	 * and `ANIMATION_FIELD_LOOK_TARGETS`), once. Until then, the frame step does no override work.
	 */
	enableJointOverrides(): number;
	/** Removes an animated instance; later instances take its id and joints. */
	removeAnimatedInstance(instance: number): number;
	/** Makes a block of `count` morph weights, all 0, and returns its id plus one. */
	createMorphWeights(count: number): number;
	/** Frees a block of morph weights. */
	destroyMorphWeights(id: number): number;
	/**
	 * Links a block of morph weights to an animated instance (its id plus one, or 0 to unlink),
	 * whose skeleton's joints from `joint` on animate them.
	 */
	linkMorphWeights(id: number, instance: number, joint: number): number;
	/** The address of the morph weight table, or 0 before its first block. */
	morphWeightsAddress(): number;
	/** The first weight of a block of morph weights in the table. */
	morphWeightsFirst(id: number): number;
	/** The most morph weights of each object that vertex shaders that morph keep, the largest. */
	setMorphTargets(cap: number): number;
	/** The address of an animation table array (`ANIMATION_FIELD_*`). */
	animationArrays(field: number): number;
	/**
	 * The first joint of an animated instance in the skinning matrices, plus one, or 0 when no live
	 * instance has the id.
	 */
	animatedInstanceJoints(instance: number): number;
	/**
	 * Plays a clip on an instance's layer with `ANIMATION_PLAY_*` flags, and the fade, speed, time
	 * and weight written into the play numbers (`ANIMATION_FIELD_PLAY_ARGS`).
	 */
	animatorPlay(instance: number, clip: number, layer: number, flags: number): number;
	/**
	 * Plays a 1D blend on an instance's layer, of `count` clips staged as their ids plus one, then
	 * their points as floats, with the fade, speed and phase written into the play numbers.
	 */
	animatorPlayBlend(instance: number, count: number, layer: number, flags: number): number;
	/**
	 * Stops a clip on an instance, or every clip when `clip` is 0, fading over the seconds of the
	 * fade written into the play numbers.
	 */
	animatorStop(instance: number, clip: number): number;
	/** Creates a joint mask of a skeleton from the staging words: one weight from 0 to 1 per joint. */
	createJointMask(skeleton: number): number;
	/** Gives an instance's layer a joint mask, or every joint when `mask` is 0. */
	setLayerMask(instance: number, layer: number, mask: number): number;
	/** Sets a clip's events from the staging words: `count` times as floats, then `count` ids. */
	setClipEvents(clip: number, count: number): number;
	/**
	 * Advances every played clip by `stepUs` whole microseconds, then writes every animated
	 * instance's skinning matrices, on the job workers.
	 */
	updateAnimations(stepUs: number): number;
}

/** The core's functions, which a development build looks for as the core loads. */
export const REQUIRED_FUNCTIONS: readonly (keyof CoreGlue)[] = [
	'initSync',
	'engineVersion',
	'isThreadedBuild',
	'lastErrorCode',
	'lastErrorDetail',
	'initEngine',
	'jobWorkerLoop',
	'jobWorkerFailed',
	'callJobWorker',
	'jobWorkerCallDone',
	'jobWorkerCalls',
	'takeJobBusyUs',
	'takeHandedWork',
	'takeHandedUs',
	'timeHandedLoops',
	'jobsWakeAddress',
	'jobsStopAddress',
	'jobsYieldAddress',
	'destroyEngine',
	'sceneCapacity',
	'arraysMovedAddress',
	'sceneArrays',
	'reserveObject',
	'reserveObjects',
	'worldMatrix',
	'worldMatrixAddress',
	'callValues',
	'commandRing',
	'prepareJobs',
	'beginFrame',
	'updateTransforms',
	'updateLateTransforms',
	'updateBatches',
	'cullFrame',
	'recordFrame',
	'recordLoads',
	'visibleEntries',
	'occludedEntries',
	'patchRanges',
	'drawTablesRebuilt',
	'resetGpu',
	'drawListAddress',
	'drawListWords',
	'updateMemoryRegister',
	'setMemoryMaximum',
	'heapRoom',
	'fillHeapForTest',
	'memoryAreas',
	'reserveDebugLines',
	'debugLineArrays',
	'drawDebugLines',
	'reserveCapsules',
	'capsuleRecords',
	'setCapsules',
	'setCapsuleStrength',
	'createBatch',
	'createBatchPart',
	'createSpriteBatch',
	'createLineBatch',
	'setLineWidth',
	'destroyBatch',
	'batchArrays',
	'setBatchActiveCount',
	'setBatchUnculled',
	'setBatchBounds',
	'setBatchDrawRange',
	'reserveBatchRanges',
	'setBatchLayers',
	'setBatchRenderOrder',
	'setBatchShadows',
	'markBatchDirty',
	'splatChunksReserve',
	'splatChunkPrepare',
	'splatChunkField',
	'splatChunkDestroy',
	'splatChunksDrop',
	'splatPackPlan',
	'splatPack',
	'splatPackedCount',
	'memoryEpoch',
	'queryArrays',
	'reserveRays',
	'raycast',
	'raycastBatch',
	'overlap',
	'requestPick',
	'pickWaiting',
	'pickResultAddress',
	'pickCoversScene',
	'pickFrame',
	'pickTargetId',
	'pickTargetRow',
	'requestPassRead',
	'passReadAddress',
	'passReadStride',
	'createShapeMesh',
	'meshArrays',
	'createMeshFromArrays',
	'createLevelMesh',
	'createSplitLevel',
	'meshPlanningPart',
	'replaceMeshIndices',
	'setMeshBvh',
	'setMeshBlocker',
	'setMeshPatches',
	'setMeshPieces',
	'setMeshPieceList',
	'appendMeshPatches',
	'meshRadius',
	'meshCenter',
	'meshVertexCount',
	'meshFormat',
	'turnRows',
	'updateVertices',
	'destroyMeshes',
	'setMeshLevels',
	'setMeshCards',
	'watchStageLevels',
	'stageLevelPicks',
	'stageBandPicks',
	'stageFrames',
	'unwatchStageLevels',
	'meshMemoryBytes',
	'setMemoryLimit',
	'memoryCost',
	'createMaterial',
	'setMaterialValue',
	'setMaterialValues',
	'setMaterialSwaySpeed',
	'setMaterialMap',
	'setMaterialDisplacement',
	'destroyMaterial',
	'moveMaterialUser',
	'materialsTaken',
	'materialsWaiting',
	'materialRow',
	'materialFeatures',
	'pairLight',
	'lightReaches',
	'shadowGap',
	'worldRadius',
	'probesReach',
	'createTexture',
	'createVolumeTexture',
	'createCubeTexture',
	'setTextureImage',
	'setCubeImages',
	'generateTexture',
	'addSkyMap',
	'setReflectionProbe',
	'removeReflectionProbe',
	'captureReflectionProbe',
	'setProbeSize',
	'setCloudShadows',
	'setHeightMap',
	'clearHeightMap',
	'probesWaiting',
	'lightImagesWaiting',
	'probeGenerator',
	'setTextureData',
	'setTextureRegion',
	'destroyTexture',
	'syncTextures',
	'setTextureGroup',
	'setTexturePriority',
	'setTextureProgressive',
	'setTextureFullChains',
	'setTextureReloadable',
	'takeTextureReload',
	'failTextureReload',
	'textureStat',
	'textureLayer',
	'setTextureOption',
	'setShadowTiles',
	'setPerspectiveCamera',
	'setOrthographicCamera',
	'clearShadowCamera',
	'addPass',
	'addFullscreenPass',
	'addComputePass',
	'setComputeValues',
	'setComputeSteps',
	'resetComputeState',
	'addSceneView',
	'setSceneViewRect',
	'removeSceneView',
	'createOverlay',
	'setOverlayEnabled',
	'clearOverlayCamera',
	'destroyOverlay',
	'drawsOnOverlay',
	'setPassValues',
	'setReflectionScale',
	'setAreaLightCap',
	'setLightFit',
	'areaLightTables',
	'finishAreaLightTables',
	'lightImage',
	'finishLightImage',
	'setLightMapTexture',
	'shareLightImage',
	'removeLightImage',
	'setPhysicalSky',
	'setCloudSteps',
	'setKeepSkyTiers',
	'setBuildsAhead',
	'removeScenePass',
	'setScenePassEnabled',
	'setScenePassEvery',
	'coverStaging',
	'setPassSurfaces',
	'setGroundCover',
	'setGroundCells',
	'createPassTexture',
	'renderGraphMessage',
	'renderGraphDot',
	'setDebugTwoStep',
	'debugTwoStep',
	'createLight',
	'copyLight',
	'destroyLight',
	'setLightColor',
	'setLightValue',
	'setLightHero',
	'setLightDefault',
	'setBackground',
	'postValues',
	'setOutput',
	'setBloom',
	'setBloomChain',
	'setAo',
	'setAoScale',
	'allowMotion',
	'holdsFrameBefore',
	'setContactSteps',
	'setDof',
	'setDofTaps',
	'setMotionBlur',
	'setMotionBlurSamples',
	'cutPost',
	'planEpoch',
	'setSubsurfaceTaps',
	'setTaa',
	'setSsr',
	'readsLastFrame',
	'setSsrQuality',
	'setBounceRays',
	'setAutoExposure',
	'setLocalExposure',
	'setExposureMeter',
	'createParticles',
	'destroyParticles',
	'particleRecords',
	'particleValues',
	'markParticleRecords',
	'markParticleValues',
	'particleRecordBlock',
	'writeParticleRecords',
	'shiftParticleRecords',
	'particleEmitterBlock',
	'configureParticleEmitter',
	'particleSubMatrices',
	'emitParticleFrame',
	'clearParticleLights',
	'addParticleLight',
	'burstParticles',
	'setDepthPrepass',
	'setSoftParticles',
	'createVertexDraw',
	'destroyVertexDraw',
	'setVertexDrawCounts',
	'createFeatureInstances',
	'destroyFeatureInstances',
	'featureInstanceBuffer',
	'featureInstanceCountBuffer',
	'setFeatureInstanceCount',
	'setFeatureInstanceRows',
	'setFeatureInstanceReady',
	'setSoftwareOcclusion',
	'gpuFrameTime',
	'pipelineLost',
	'setOcclusionReadSlot',
	'setParallax',
	'setMomentTransparency',
	'setOcclusionBuffer',
	'holdOcclusionCheck',
	'setFixedFrames',
	'latePipelinesPending',
	'measureBounce',
	'takeBounceMeasure',
	'bounceMeasurePending',
	'bounceViewChanged',
	'bounceLightPlaces',
	'setLut',
	'setGrade',
	'setVignette',
	'setSharpen',
	'environmentValues',
	'setEnvironment',
	'lightProbeValues',
	'setLightProbeGrid',
	'setOutline',
	'effectValues',
	'effectTextures',
	'setEffect',
	'setEffectGroup',
	'setEffectFold',
	'setToneCurve',
	'setCanvasOutput',
	'setRenderScaling',
	'setPixelRatio',
	'setShadowQuality',
	'setLevelQuality',
	'shadowCasters',
	'hasLevels',
	'backgroundValues',
	'setBackgroundSource',
	'setSkyLayer',
	'setFog',
	'setFogVolume',
	'fogVolumeValues',
	'setFogVolumes',
	'setFogSlices',
	'setFogHalvings',
	'setDebugView',
	'setDebugRows',
	'setOverrideMaterial',
	'setDecalLayers',
	'initAnimations',
	'animationStaging',
	'createSkeleton',
	'destroySkeleton',
	'createClip',
	'createClipLater',
	'clipReady',
	'resampledClips',
	'animatedInstanceJoints',
	'createAnimatedInstance',
	'animationCapacity',
	'removeAnimatedInstance',
	'enableJointOverrides',
	'createMorphWeights',
	'destroyMorphWeights',
	'linkMorphWeights',
	'morphWeightsAddress',
	'morphWeightsFirst',
	'setMorphTargets',
	'animationArrays',
	'animatorPlay',
	'animatorPlayBlend',
	'animatorStop',
	'createJointMask',
	'setLayerMask',
	'setClipEvents',
	'updateAnimations',
	'cellsRefused',
	'frameRests',
	'setStillEnabled',
	'pipelinesReplaced',
	'setListsFades',
	'setCloudReference',
	'setBatchOrigin',
	'setMaterialFlag',
];

/** Stack size for each engine thread. */
export const THREAD_STACK_BYTES = 1024 * 1024;

/** What `jobWorkerLoop` returns after the job system stopped. */
export const JOB_LOOP_STOPPED = 0;
/** What `jobWorkerLoop` returns when a task call took the worker out of the job system. */
export const JOB_LOOP_CALLED = 1;
/** What `jobWorkerLoop` returns while the page asks idle job workers to run their own tasks. */
export const JOB_LOOP_YIELDED = 2;

export interface CoreFiles {
	/** The generated JavaScript that binds the core. */
	glue: URL;
	/** The compiled core of each GPU path, which holds the frame builder of that path alone. */
	wasm: Readonly<Record<GpuPath, URL>>;
}

/**
 * Each build's files. The cores of both GPU paths share the build's glue. Every path is written out in full in the standard form, `new URL('<file>',
 * import.meta.url)`, so a bundler finds the files, ships them with the app and rewrites the
 * addresses to the shipped copies. The null3D Vite plugin keeps Vite from turning an engine file
 * into a data: address: a Content-Security-Policy that allows only the page's origin blocks the
 * import or the download of one.
 */
export function coreUrls(build: Build): CoreFiles {
	return build === 'threaded'
		? {
				glue: new URL('../../dist/wasm/threaded/null3d.js', import.meta.url),
				wasm: {
					webgpu: new URL('../../dist/wasm/threaded/null3d_bg-webgpu.wasm', import.meta.url),
					webgl2: new URL('../../dist/wasm/threaded/null3d_bg-webgl2.wasm', import.meta.url),
				},
			}
		: {
				glue: new URL('../../dist/wasm/single/null3d.js', import.meta.url),
				wasm: {
					webgpu: new URL('../../dist/wasm/single/null3d_bg-webgpu.wasm', import.meta.url),
					webgl2: new URL('../../dist/wasm/single/null3d_bg-webgl2.wasm', import.meta.url),
				},
			};
}

/** A generated module as it loads, before the checks: the build writes in its sources' stamp. */
export type LoadedGlue = Partial<CoreGlue> & { readonly coreSources?: string };

/**
 * E1402 when a generated module does not belong with this code: when `sources`, the stamps of the
 * Rust sources that a dev server gives, holds none of the module's stamp, or when the module lacks
 * a function that the engine calls.
 */
export function glueMismatch(
	build: Build,
	glue: LoadedGlue,
	sources: readonly string[] | undefined,
): EngineError | undefined {
	if (
		sources !== undefined &&
		(glue.coreSources === undefined || !sources.includes(glue.coreSources))
	)
		return new EngineError(
			'E1402',
			`the ${build} engine core was built from other Rust sources than this checkout holds.`,
		);
	const missing = REQUIRED_FUNCTIONS.filter((name) => typeof glue[name] !== 'function');
	if (missing.length > 0)
		return new EngineError('E1402', `the ${build} engine core lacks ${missing.join(', ')}.`);
	return undefined;
}

/**
 * Imports the generated module for a build. Development builds also check that it comes from the
 * Rust sources of the checkout that the dev server serves, and that it has every function the
 * engine calls. A release build bundles this code and the core from one install, so only a
 * development setup can pair a core with code from another build, and release builds drop the
 * check and its list of names.
 */
export async function loadGlue(build: Build): Promise<CoreGlue> {
	const glue = (await import(/* @vite-ignore */ coreUrls(build).glue.href)) as LoadedGlue;
	if (DEV) {
		const mismatch = glueMismatch(build, glue, CORE_SOURCES);
		if (mismatch) throw mismatch;
	}
	return glue as CoreGlue;
}

export interface StartedCore {
	glue: CoreGlue;
	/** The memory the core runs in: the shared memory, or the single-threaded build's own. */
	memory: WebAssembly.Memory | undefined;
}

/** The GPU path of the single-threaded instance that the glue keeps in this thread. */
let keptPath: GpuPath | undefined;

/**
 * Instantiates the core in this thread with an already compiled module. `step` hears each step as
 * it finishes: the glue loaded, then the core started. `path` is the GPU path of a single-threaded
 * core. The glue gives such an instance to each later engine of the page, so its memory serves
 * them all. An engine on the other path needs the other core, so the kept instance goes first.
 */
export async function startCore(
	build: Build,
	module: WebAssembly.Module,
	memory?: WebAssembly.Memory,
	step?: (name: string) => void,
	path?: GpuPath,
): Promise<StartedCore> {
	const glue = await loadGlue(build);
	step?.('glue loaded');
	if (build === 'single') {
		if (keptPath !== path) glue.releaseInstance();
		keptPath = path;
	}
	const exports = glue.initSync(
		build === 'threaded' ? { module, memory, thread_stack_size: THREAD_STACK_BYTES } : { module },
	);
	step?.('core started');
	return { glue, memory: memory ?? exports.memory };
}
