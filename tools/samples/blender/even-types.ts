// Brings the vertices of a scene's models to one set of number types before the asset tool stores
// them. The engine builds a shader again for every set, so two parts of one material must not
// differ by a rounding error.

/** The parts of a binary glTF file that hold vertices. */
export interface VertexFile {
	json: {
		meshes?: {
			name?: string;
			primitives: { indices?: number; attributes: Record<string, number> }[];
		}[];
		nodes?: { name?: string; mesh?: number }[];
		accessors?: {
			count: number;
			bufferView?: number;
			byteOffset?: number;
			componentType?: number;
			normalized?: boolean;
			type?: string;
			min?: number[];
			max?: number[];
		}[];
		bufferViews?: {
			buffer: number;
			byteOffset?: number;
			byteLength: number;
			byteStride?: number;
		}[];
		buffers?: { byteLength: number; uri?: string }[];
	};
	bin: Uint8Array;
}

const FLOAT = 5126;
/** How each component type reads: its bytes, its reader, and the value that stands for 1. */
const COMPONENTS: Readonly<
	Record<number, { bytes: number; read: (view: DataView, at: number) => number; one: number }>
> = {
	5121: { bytes: 1, read: (view, at) => view.getUint8(at), one: 255 },
	5123: { bytes: 2, read: (view, at) => view.getUint16(at, true), one: 65535 },
	5125: { bytes: 4, read: (view, at) => view.getUint32(at, true), one: 4294967295 },
	[FLOAT]: { bytes: 4, read: (view, at) => view.getFloat32(at, true), one: 1 },
};
const SIZES: Readonly<Record<string, number>> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** How far past its edge a picture may be read, as a share of it, before it counts as repeating. */
const OVERLAP = 0.01;
/**
 * The steps along a picture's edge that coordinates round to. The asset tool keeps the floats of a
 * mesh when its own rounding to 16 bits would flatten a triangle on the picture, a care that light
 * maps need. Steps of a power of two are exact as floats, so what lies on a line stays on it.
 */
const STEPS = 65536;

/** An accessor's values, as fractions where it stores them so. */
function values({ json, bin }: VertexFile, index: number): Float64Array {
	const accessor = json.accessors?.[index];
	const view = json.bufferViews?.[accessor?.bufferView ?? -1];
	const kind = COMPONENTS[accessor?.componentType ?? 0];
	const size = SIZES[accessor?.type ?? ''];
	if (!accessor || !view || !kind || !size)
		throw new Error(`accessor ${index} holds no plain values`);
	const data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
	const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
	const stride = view.byteStride ?? size * kind.bytes;
	const whole = accessor.normalized ? kind.one : 1;
	return Float64Array.from(
		{ length: accessor.count * size },
		(_, k) =>
			kind.read(data, start + Math.floor(k / size) * stride + (k % size) * kind.bytes) / whole,
	);
}

/**
 * Moves each connected piece of a mesh by whole pictures to where its texture coordinates lie
 * between 0 and 1, which draws the same with a map that repeats, and rounds them to 16 bits.
 * Undefined when a piece is larger than the picture.
 */
export function withinPicture(
	uvs: Float64Array,
	indices: ArrayLike<number>,
): Float64Array | undefined {
	const root = Int32Array.from({ length: uvs.length / 2 }, (_, k) => k);
	const find = (k: number): number => {
		let at = k;
		while (root[at] !== at) {
			root[at] = root[root[at] as number] as number;
			at = root[at] as number;
		}
		return at;
	};
	for (let t = 0; t < indices.length; t += 3) {
		const first = find(indices[t] as number);
		root[find(indices[t + 1] as number)] = first;
		root[find(indices[t + 2] as number)] = first;
	}
	const low = new Float64Array(uvs.length).fill(Number.POSITIVE_INFINITY);
	const high = new Float64Array(uvs.length).fill(Number.NEGATIVE_INFINITY);
	const place = (k: number): number => find(k >> 1) * 2 + (k & 1);
	uvs.forEach((value, k) => {
		const at = place(k);
		low[at] = Math.min(low[at] as number, value);
		high[at] = Math.max(high[at] as number, value);
	});
	// A piece that leaves the picture moves by the copy that holds its middle, so a patch beside an
	// edge stays beside that edge.
	const copy = (at: number): number => {
		const [from, to] = [low[at] as number, high[at] as number];
		return from >= 0 && to <= 1 ? 0 : Math.floor((from + to) / 2);
	};
	const moved = uvs.map((value, k) => value - copy(place(k)));
	return moved.every((value) => value >= -OVERLAP && value <= 1 + OVERLAP)
		? moved.map((value) => Math.round(Math.min(Math.max(value, 0), 1) * STEPS) / STEPS)
		: undefined;
}

/**
 * Gives every mesh colors of at most 1, which the asset tool stores in bytes, and texture
 * coordinates between 0 and 1 where the mesh does not repeat its picture, which it stores in 16
 * bits. The meshes of the nodes whose names start with one of `repeating` keep float coordinates as
 * the other repeating surfaces of their material do: they move by one whole picture.
 */
export function evenTypes(file: VertexFile, repeating: readonly string[] = []): VertexFile {
	const { json } = file;
	const added: Uint8Array[] = [];
	let length = file.bin.length;
	const store = (data: Float64Array, type: 'VEC2' | 'VEC3'): number => {
		const bytes = new Uint8Array(Float32Array.from(data).buffer);
		added.push(bytes);
		json.bufferViews = [
			...(json.bufferViews ?? []),
			{ buffer: 0, byteOffset: length, byteLength: bytes.length },
		];
		length += bytes.length;
		const accessor = {
			count: data.length / (SIZES[type] as number),
			bufferView: json.bufferViews.length - 1,
			componentType: FLOAT,
			type,
		};
		json.accessors = [...(json.accessors ?? []), accessor];
		return json.accessors.length - 1;
	};
	const keeps = new Set(
		(json.nodes ?? [])
			.filter(({ name }) => repeating.some((prefix) => name?.startsWith(prefix)))
			.map(({ mesh }) => mesh),
	);
	for (const [m, mesh] of (json.meshes ?? []).entries())
		for (const { attributes, indices } of mesh.primitives) {
			const { COLOR_0: color, TEXCOORD_0: uv } = attributes;
			if (color !== undefined) {
				const all = values(file, color);
				const size = SIZES[json.accessors?.[color]?.type ?? ''] as number;
				if (size === 4 && all.some((value, k) => k % 4 === 3 && value < 1))
					throw new Error(`${mesh.name} has vertex colors that let light through`);
				attributes.COLOR_0 = store(
					all.filter((_, k) => k % size < 3).map((value) => Math.min(value, 1)),
					'VEC3',
				);
			}
			if (uv === undefined || indices === undefined) continue;
			const all = values(file, uv);
			const even = keeps.has(m)
				? all.map((value, k) => (k & 1 ? value : value + 1))
				: withinPicture(all, values(file, indices));
			if (even) attributes.TEXCOORD_0 = store(even, 'VEC2');
		}
	const bin = new Uint8Array(length);
	bin.set(file.bin);
	let at = file.bin.length;
	for (const part of added) {
		bin.set(part, at);
		at += part.length;
	}
	const buffer = json.buffers?.[0];
	if (buffer) buffer.byteLength = length;
	return { json, bin };
}
