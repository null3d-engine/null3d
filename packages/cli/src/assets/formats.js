// The formats that the asset tool writes into model files and the engine reads, from the engine's
// own Rust core built to WebAssembly (the null3d-assets-wasm crate), so the tool and the engine
// share one source for each. `bun run build` builds the module into this package's dist folder.
//
// The module takes a request in its memory, runs an export, and gives a response: the format's
// bytes, or a message when the input is not one it can store.
import { readFileSync } from 'node:fs';

/** Where `bun run build` writes the module. */
export const ASSET_FORMATS_URL = new URL('../../dist/assets.wasm', import.meta.url);

/**
 * @typedef {object} FormatsModule
 * @property {WebAssembly.Memory} memory
 * @property {(length: number) => number} request
 * @property {() => number} mesh_bvh
 * @property {() => number} environment
 * @property {() => number} blocker
 * @property {() => number} clip
 * @property {() => number} lightmap_encode
 * @property {() => number} lightmap_direction
 * @property {() => number} response
 * @property {() => number} response_length
 */

/** @type {FormatsModule | undefined} */
let formats;

/** The module, loaded on the first call. */
function module() {
	if (!formats) {
		let bytes;
		try {
			bytes = readFileSync(ASSET_FORMATS_URL);
		} catch {
			throw new Error(
				"the asset tool's formats module is missing. In a copy of the engine's source, run bun run build first",
			);
		}
		formats = /** @type {FormatsModule} */ (
			/** @type {unknown} */ (new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports)
		);
	}
	return formats;
}

/**
 * Runs an export on a request, and returns its status and the response's bytes.
 *
 * @param {(m: FormatsModule) => number} call
 * @param {Uint8Array} request
 */
function call(call, request) {
	const m = module();
	const at = m.request(request.byteLength);
	new Uint8Array(m.memory.buffer, at, request.byteLength).set(request);
	const status = call(m);
	return {
		status,
		bytes: new Uint8Array(m.memory.buffer, m.response(), m.response_length()).slice(),
	};
}

/**
 * Runs an export on a request, and returns the response's bytes, or throws its message.
 *
 * @param {(m: FormatsModule) => number} run
 * @param {Uint8Array} request
 */
function respond(run, request) {
	const { status, bytes } = call(run, request);
	if (status) throw new Error(new TextDecoder().decode(bytes));
	return bytes;
}

/**
 * A request that starts with whole numbers, then a mesh's positions and indices.
 *
 * @param {number[]} head
 * @param {Float32Array} positions Three floats per vertex.
 * @param {Uint32Array} indices Three per triangle.
 */
function meshRequest(head, positions, indices) {
	const start = head.length * 4;
	const request = new Uint8Array(start + positions.byteLength + indices.byteLength);
	const view = new DataView(request.buffer);
	head.forEach((value, k) => {
		view.setUint32(k * 4, value, true);
	});
	for (let i = 0; i < positions.length; i++)
		view.setFloat32(start + i * 4, /** @type {number} */ (positions[i]), true);
	const base = start + positions.byteLength;
	for (let i = 0; i < indices.length; i++)
		view.setUint32(base + i * 4, /** @type {number} */ (indices[i]), true);
	return request;
}

/**
 * The stored tree of a mesh's triangles, which the engine's raycasts load instead of building one
 * (`MeshBvh::to_bytes` of the engine's core). Its bytes are the same on every machine.
 *
 * @param {Float32Array} positions Three floats per vertex.
 * @param {Uint32Array} indices Three per triangle.
 * @returns {Uint8Array}
 */
export function meshBvh(positions, indices) {
	return respond(
		(m) => m.mesh_bvh(),
		meshRequest([positions.length / 3, indices.length], positions, indices),
	);
}

/**
 * A mesh as the light map's two tools take it: each vertex's position, normal and light map
 * coordinates, and three vertex indices for each triangle.
 *
 * @typedef {object} LightMapMesh
 * @property {Float32Array} positions Three floats for each vertex.
 * @property {Float32Array} normals Three floats for each vertex, or all zeros for a mesh that
 *   holds none.
 * @property {Float32Array} uvs Two floats for each vertex.
 * @property {Uint32Array} indices Three vertices for each triangle.
 */

/**
 * @typedef {object} LightMapEncodeSettings
 * @property {'rgb8' | 'rgba16float'} encoding
 * @property {number} percentile The percentile of the atlas's brightest channel that the target maps to.
 * @property {number} target The normalised value that the percentile maps to, from 0 to 1.
 * @property {number} [scale] The factor that a decoded value multiplies by to give the EXR's value,
 *   which takes the place of the percentile's normalisation when it is given.
 * @property {'y-up' | 'z-up'} [directionAxis] The frame of a direction EXR.
 * @property {{ width: number, height: number }} [rawDirection] The size of the direction tool's
 *   raw bytes, instead of an EXR.
 * @property {boolean} [clampDirection] False to leave a direction unclamped; true by default.
 * @property {number} [minRadiance] The least light that a covered texel decodes to, in linear
 *   light after the file's scale. The encoder's own near-black floor applies too, and the greater
 *   one wins.
 */

/**
 * @typedef {object} LightMapEncodeResult
 * @property {number} width The radiance's texels across.
 * @property {number} height The radiance's texels down.
 * @property {number} directionWidth The direction's texels across, or 0 without a direction.
 * @property {number} directionHeight The direction's texels down, or 0 without a direction.
 * @property {number} scale The factor that a decoded value multiplies by to give the EXR's value.
 * @property {number} percentile The atlas's value at the chosen percentile, in linear light.
 * @property {number} floor The least light that a covered texel decodes to, in linear light after
 *   the file's scale: the effective floor that the encoder applied.
 * @property {number} peak The greatest channel value over the covered texels, in linear light: 0
 *   for an atlas with no lit texel.
 * @property {Uint8Array} radiance The radiance payload, three or eight bytes for each texel.
 * @property {Uint8Array} direction The direction payload, three signed bytes for each texel.
 */

/**
 * Encodes a light map's payloads from a linear radiance EXR and an optional direction, through the
 * engine core. See `crates/null3d-assets-wasm/src/lightmap.rs` for the request and the rules.
 *
 * @param {Uint8Array} radiance The radiance EXR.
 * @param {Uint8Array | undefined} direction A direction EXR or the direction tool's raw bytes.
 * @param {LightMapMesh} mesh
 * @param {LightMapEncodeSettings} settings
 * @returns {LightMapEncodeResult}
 */
export function lightmapEncode(radiance, direction, mesh, settings) {
	const vertices = mesh.positions.length / 3;
	const triangles = mesh.indices.length / 3;
	const directionBytes = direction ?? new Uint8Array(0);
	const raw = settings.rawDirection;
	const flags =
		(raw ? 1 : 0) |
		(settings.directionAxis === 'z-up' ? 2 : 0) |
		(settings.clampDirection === false ? 4 : 0) |
		(settings.scale !== undefined ? 8 : 0);
	const at = 48;
	const request = new Uint8Array(
		at + radiance.byteLength + directionBytes.byteLength + vertices * 32 + triangles * 12,
	);
	const view = new DataView(request.buffer);
	view.setUint32(0, radiance.byteLength, true);
	view.setUint32(4, directionBytes.byteLength, true);
	view.setUint32(8, vertices, true);
	view.setUint32(12, triangles, true);
	view.setUint32(16, settings.encoding === 'rgb8' ? 0 : 1, true);
	view.setUint32(20, flags, true);
	view.setUint32(24, raw?.width ?? 0, true);
	view.setUint32(28, raw?.height ?? 0, true);
	view.setFloat32(32, settings.percentile, true);
	view.setFloat32(36, settings.target, true);
	view.setFloat32(40, settings.minRadiance ?? 0, true);
	view.setFloat32(44, settings.scale ?? 0, true);
	request.set(radiance, at);
	request.set(directionBytes, at + radiance.byteLength);
	let offset = at + radiance.byteLength + directionBytes.byteLength;
	for (let vertex = 0; vertex < vertices; vertex++) {
		for (let axis = 0; axis < 3; axis++)
			view.setFloat32(
				offset + axis * 4,
				/** @type {number} */ (mesh.positions[vertex * 3 + axis]),
				true,
			);
		for (let axis = 0; axis < 3; axis++)
			view.setFloat32(
				offset + 12 + axis * 4,
				/** @type {number} */ (mesh.normals[vertex * 3 + axis] ?? 0),
				true,
			);
		for (let axis = 0; axis < 2; axis++)
			view.setFloat32(
				offset + 24 + axis * 4,
				/** @type {number} */ (mesh.uvs[vertex * 2 + axis]),
				true,
			);
		offset += 32;
	}
	for (let index = 0; index < mesh.indices.length; index++) {
		view.setUint32(offset + index * 4, /** @type {number} */ (mesh.indices[index]), true);
	}
	const bytes = respond((m) => m.lightmap_encode(), request);
	const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const width = header.getUint32(0, true);
	const height = header.getUint32(4, true);
	const directionWidth = header.getUint32(8, true);
	const directionHeight = header.getUint32(12, true);
	const radianceLength = width * height * (settings.encoding === 'rgb8' ? 3 : 8);
	return {
		width,
		height,
		directionWidth,
		directionHeight,
		scale: header.getFloat32(16, true),
		percentile: header.getFloat32(20, true),
		floor: header.getFloat32(24, true),
		peak: header.getFloat32(28, true),
		radiance: bytes.subarray(32, 32 + radianceLength),
		direction: bytes.subarray(32 + radianceLength),
	};
}

/**
 * A light of the direction tool.
 *
 * @typedef {object} LightMapLight
 * @property {'directional' | 'point' | 'spot' | 'area'} type
 * @property {[number, number, number]} position
 * @property {[number, number, number]} direction The direction that the light points.
 * @property {[number, number, number]} color
 * @property {number} intensity
 * @property {number} [range] The distance where the light ends, or 0 for none.
 * @property {number} [innerConeAngle] For a spot light, in radians.
 * @property {number} [outerConeAngle] For a spot light, in radians.
 * @property {number} [width] For an area light.
 * @property {number} [height] For an area light.
 * @property {number} [samples] The samples along each side of an area light; 2 by default.
 */

/**
 * Traces each covered texel's main light direction, through the engine core.
 *
 * @param {LightMapMesh} mesh
 * @param {readonly LightMapLight[]} lights
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array} Three signed bytes for each texel.
 */
export function lightmapDirection(mesh, lights, width, height) {
	const vertices = mesh.positions.length / 3;
	const triangles = mesh.indices.length / 3;
	const request = new Uint8Array(24 + vertices * 32 + triangles * 12 + lights.length * 80);
	const view = new DataView(request.buffer);
	view.setUint32(0, vertices, true);
	view.setUint32(4, triangles, true);
	view.setUint32(8, lights.length, true);
	view.setUint32(12, width, true);
	view.setUint32(16, height, true);
	let offset = 24;
	for (let vertex = 0; vertex < vertices; vertex++) {
		for (let axis = 0; axis < 3; axis++)
			view.setFloat32(
				offset + axis * 4,
				/** @type {number} */ (mesh.positions[vertex * 3 + axis]),
				true,
			);
		for (let axis = 0; axis < 3; axis++)
			view.setFloat32(
				offset + 12 + axis * 4,
				/** @type {number} */ (mesh.normals[vertex * 3 + axis] ?? 0),
				true,
			);
		for (let axis = 0; axis < 2; axis++)
			view.setFloat32(
				offset + 24 + axis * 4,
				/** @type {number} */ (mesh.uvs[vertex * 2 + axis]),
				true,
			);
		offset += 32;
	}
	for (let index = 0; index < mesh.indices.length; index++)
		view.setUint32(offset + index * 4, /** @type {number} */ (mesh.indices[index]), true);
	offset += mesh.indices.length * 4;
	const kinds = ['directional', 'point', 'spot', 'area'];
	for (const light of lights) {
		const kind = kinds.indexOf(light.type);
		if (kind < 0) throw new Error(`the light has the unknown type "${light.type}"`);
		view.setUint32(offset, kind, true);
		const floats = [
			...light.position,
			...light.direction,
			...light.color,
			light.intensity,
			light.range ?? 0,
			light.innerConeAngle ?? 0,
			light.outerConeAngle ?? 0,
			light.width ?? 0,
			light.height ?? 0,
		];
		floats.forEach((value, k) => {
			view.setFloat32(offset + 4 + k * 4, value, true);
		});
		view.setUint32(offset + 64, light.samples ?? 2, true);
		offset += 80;
	}
	return respond((m) => m.lightmap_direction(), request);
}

/**
 * @typedef {object} BlockerSettings
 * @property {boolean} ground True when the ground hides the model from below its lowest point.
 * @property {number} [resolution] The grid's cells along the longest side of the mesh's box; the
 *   module's default when left out.
 * @property {number} [maxBoxes] The most boxes in a blocker; the module's default when left out.
 */

/**
 * @typedef {object} BlockerMesh
 * @property {Float32Array} positions Three floats per corner, in the mesh's space.
 * @property {Uint32Array} indices Three per triangle, counterclockwise from outside.
 * @property {number} boxes The boxes that it joins.
 * @property {number} fill The share of the mesh's box that it fills.
 */

/**
 * A mesh's blocker for software occlusion culling: a few boxes inside the mesh, joined into one
 * closed surface, which the engine draws in place of the mesh. The module checks that the blocker
 * lies inside the mesh, since one that bulged out would hide objects that show. Its bytes are the
 * same on every machine.
 *
 * @param {Float32Array} positions Three floats per vertex.
 * @param {Uint32Array} indices Three per triangle, counterclockwise from outside.
 * @param {BlockerSettings} settings
 * @returns {BlockerMesh | { dropped: string }} The blocker, or why the mesh gets none.
 */
export function blockerMesh(positions, indices, { ground, resolution = 0, maxBoxes = 0 }) {
	const head = [positions.length / 3, indices.length, ground ? 1 : 0, resolution, maxBoxes];
	const { status, bytes } = call((m) => m.blocker(), meshRequest(head, positions, indices));
	if (status === 1) throw new Error(new TextDecoder().decode(bytes));
	if (status === 2) return { dropped: new TextDecoder().decode(bytes) };
	const view = new DataView(bytes.buffer);
	const corners = view.getUint32(0, true);
	const count = view.getUint32(4, true);
	return {
		positions: new Float32Array(bytes.buffer, 16, corners * 3),
		indices: new Uint32Array(bytes.buffer, 16 + corners * 12, count),
		boxes: view.getUint32(8, true),
		fill: view.getFloat32(12, true),
	};
}

/** The texel formats of environment maps, in the module's numbering. */
export const ENVIRONMENT_FORMATS = /** @type {const} */ (['rgb9e5ufloat', 'rgba16float']);

/** @typedef {(typeof ENVIRONMENT_FORMATS)[number]} EnvironmentFormat */

/**
 * @typedef {object} EnvironmentSettings
 * @property {number} size The width of the largest faces: a power of 2 from 32 to 2048.
 * @property {EnvironmentFormat} format
 * @property {number} [samples] The filter's directions per texel; the module's default when
 *   left out.
 */

/**
 * An environment map's KTX2 file: a cube map of the light, prefiltered for each roughness, and the
 * spherical harmonics coefficients of its diffuse light. Its bytes are the same on every machine.
 *
 * @param {{ file: Uint8Array } | { builtin: string }} source A Radiance or OpenEXR file, or the
 *   name of a built-in environment.
 * @param {EnvironmentSettings} settings
 * @returns {Uint8Array}
 */
export function environmentMap(source, { size, format, samples = 0 }) {
	const body = 'file' in source ? source.file : new TextEncoder().encode(source.builtin);
	const request = new Uint8Array(16 + body.byteLength);
	const view = new DataView(request.buffer);
	view.setUint32(0, 'file' in source ? 0 : 1, true);
	view.setUint32(4, size, true);
	view.setUint32(8, ENVIRONMENT_FORMATS.indexOf(format), true);
	view.setUint32(12, samples, true);
	request.set(body, 16);
	return respond((m) => m.environment(), request);
}

/** The channels of clip tracks, in the module's numbering. */
export const CLIP_CHANNELS = /** @type {const} */ (['translation', 'rotation', 'scale']);

/** The interpolations of clip tracks, in the module's numbering. */
export const CLIP_INTERPOLATIONS = /** @type {const} */ (['LINEAR', 'STEP', 'CUBICSPLINE']);

/**
 * @typedef {object} ClipTrack
 * @property {number} joint A number from 0 up that names what the track moves; no two tracks of a
 *   channel share one.
 * @property {(typeof CLIP_CHANNELS)[number]} channel
 * @property {(typeof CLIP_INTERPOLATIONS)[number]} interpolation
 * @property {Float32Array} times The key times in seconds.
 * @property {Float32Array} values Three values per key, or four for a rotation, and three times as
 *   many for a cubic spline track.
 */

/**
 * @typedef {object} BakedClip
 * @property {Float32Array} times The time of each frame in seconds.
 * @property {(Int16Array | Float32Array)[]} tracks Each track's keys, in the order given: rotation
 *   keys that change as 16-bit integers, the quaternion times 32767, one key per frame; other keys
 *   that change as floats, one key per frame; and a track that never changes as one key of floats.
 */

/**
 * Puts a clip's tracks on the frames that the engine stores the clip at, with the engine core's
 * own resampler, in the form that the engine copies at load instead of resampling. Its bytes are
 * the same on every machine.
 *
 * @param {readonly ClipTrack[]} tracks
 * @param {number} joints One more than the largest `joint` of the tracks.
 * @returns {BakedClip}
 */
export function bakeClip(tracks, joints) {
	const header = 3 + tracks.length * 4;
	const words = tracks.reduce((sum, t) => sum + t.times.length + t.values.length, header);
	const request = new Uint8Array(words * 4);
	const view = new DataView(request.buffer);
	view.setUint32(0, tracks.length, true);
	view.setUint32(4, joints, true);
	// A rate of 0 takes the engine's default, as its loader does.
	view.setFloat32(8, 0, true);
	let at = header * 4;
	tracks.forEach((track, k) => {
		const head = 12 + k * 16;
		view.setUint32(head, track.joint, true);
		view.setUint32(head + 4, CLIP_CHANNELS.indexOf(track.channel), true);
		view.setUint32(head + 8, CLIP_INTERPOLATIONS.indexOf(track.interpolation), true);
		view.setUint32(head + 12, track.times.length, true);
		for (const values of [track.times, track.values])
			for (const value of values) {
				view.setFloat32(at, value, true);
				at += 4;
			}
	});
	const bytes = respond((m) => m.clip(), request);
	const out = new DataView(bytes.buffer);
	const frames = out.getUint32(0, true);
	const times = new Float32Array(bytes.buffer.slice(4, 4 + frames * 4));
	let read = 4 + frames * 4;
	const baked = tracks.map(() => {
		const kind = out.getUint32(read, true);
		const count = out.getUint32(read + 4, true);
		read += 8;
		const size = kind === 0 ? 2 : 4;
		const keys = bytes.buffer.slice(read, read + count * size);
		read += count * size;
		return kind === 0 ? new Int16Array(keys) : new Float32Array(keys);
	});
	return { times, tracks: baked };
}
