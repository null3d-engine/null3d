// The descriptor-consuming binding modes of the replay benchmark: the op ids, the field order that
// both v2 hooks read, the packed layout that `nativePacked` transfers, a JavaScript host that reads
// the same fields in Node, and the descriptor corpus. The host contract is
// `bench/native-h2/notes/h2-binding-schema.md`; this module is the executable form of it.

/** The numeric id of every hooked mock GPU method, stable for a bundle version. */
export const NATIVE_OPS = {
	createBuffer: 1,
	createTexture: 2,
	createSampler: 3,
	createBindGroup: 4,
	createBindGroupLayout: 5,
	createPipelineLayout: 6,
	createShaderModule: 7,
	createRenderPipeline: 8,
	createRenderPipelineAsync: 9,
	createComputePipeline: 10,
	createComputePipelineAsync: 11,
	createCommandEncoder: 12,
	deviceDestroy: 13,
	queueSubmit: 20,
	writeBuffer: 21,
	writeTexture: 22,
	copyExternalImageToTexture: 23,
	onSubmittedWorkDone: 24,
	beginRenderPass: 30,
	beginComputePass: 31,
	copyBufferToBuffer: 32,
	copyTextureToBuffer: 33,
	copyTextureToTexture: 34,
	copyBufferToTexture: 35,
	clearBuffer: 36,
	finish: 37,
	setPipeline: 40,
	setBindGroup: 41,
	setVertexBuffer: 42,
	setIndexBuffer: 43,
	setViewport: 44,
	setScissorRect: 45,
	draw: 46,
	drawIndexed: 47,
	drawIndexedIndirect: 48,
	executeBundles: 49,
	endRenderPass: 50,
	computeSetPipeline: 60,
	computeSetBindGroup: 61,
	dispatchWorkgroups: 62,
	endComputePass: 63,
} as const;

const RENDER_PIPELINE_FIELDS = [
	'label:?string',
	'layout:no-fields',
	'vertex.entryPoint:?string',
	'vertex.buffers.length:u32',
	'buffer[].arrayStride:u32',
	'buffer[].stepMode:string',
	'buffer[].attributes.length:u32',
	'attribute[].format:string',
	'attribute[].offset:u32',
	'attribute[].shaderLocation:u32',
	'fragment.present:bool',
	'fragment.entryPoint:?string',
	'fragment.targets.length:u32',
	'target[].format:string',
	'target[].writeMask:u32',
	'target[].blend.present:bool',
	'blend.color.operation:?string',
	'blend.color.srcFactor:string',
	'blend.color.dstFactor:string',
	'blend.alpha.operation:?string',
	'blend.alpha.srcFactor:string',
	'blend.alpha.dstFactor:string',
	'primitive.present:bool',
	'primitive.topology:string',
	'primitive.cullMode:?string',
	'primitive.frontFace:string',
	'primitive.stripIndexFormat:?string',
	'depthStencil.present:bool',
	'depthStencil.format:string',
	'depthStencil.depthWriteEnabled:bool',
	'depthStencil.depthCompare:?string',
	'depthStencil.depthBias:i32',
	'depthStencil.depthBiasSlopeScale:f32',
	'depthStencil.depthBiasClamp:f32',
	'multisample.present:bool',
	'multisample.count:u32',
	'multisample.alphaToCoverageEnabled:bool',
];

const COMPUTE_PIPELINE_FIELDS = [
	'label:?string',
	'layout:no-fields',
	'compute.entryPoint:?string',
	'compute.constants.length:u32',
	'constant[].key:string',
	'constant[].value:f64',
];

const SET_BIND_GROUP_FIELDS = [
	'index:u32',
	'bindGroup.label:?string',
	'offsetCount:u32',
	'start:u32',
	'offsets[]:u32',
];

/**
 * The fields each op carries, in the order both v2 hooks read them and in the order the packed
 * payload stores them. Strings are UTF-16; `?` marks an optional field, which is presence-worded.
 */
export const NATIVE_FIELDS: Readonly<
	Record<number, { method: string; fields: readonly string[] }>
> = {
	1: {
		method: 'createBuffer',
		fields: ['size:u32', 'usage:u32', 'mappedAtCreation:bool', 'label:?string'],
	},
	2: {
		method: 'createTexture',
		fields: [
			'size[0]:u32',
			'size[1]:u32',
			'size[2]:u32',
			'format:string',
			'usage:u32',
			'sampleCount:u32',
			'mipLevelCount:u32',
			'dimension:string',
			'textureBindingViewDimension:?string',
			'label:?string',
		],
	},
	3: {
		method: 'createSampler',
		fields: [
			'addressModeU:string',
			'addressModeV:string',
			'addressModeW:string',
			'magFilter:string',
			'minFilter:string',
			'mipmapFilter:string',
			'lodMinClamp:f64',
			'lodMaxClamp:f64',
			'compare:?string',
			'maxAnisotropy:u32',
			'label:?string',
		],
	},
	4: {
		method: 'createBindGroup',
		fields: [
			'entries.length:u32',
			'entry[].binding:u32',
			'entry[].kind:u32',
			'entry[].offset:u32',
			'entry[].size:u32',
			'entry[].buffer.size:u32',
			'entry[].buffer.usage:u32',
			'entry[].buffer.label:?string',
			'entry[].view.width:u32',
			'entry[].view.height:u32',
			'entry[].view.format:string',
			'entry[].view.sampleCount:u32',
			'entry[].view.dimension:string',
			'entry[].view.label:?string',
			'entry[].sampler.label:?string',
		],
	},
	5: {
		method: 'createBindGroupLayout',
		fields: [
			'entries.length:u32',
			'entry[].binding:u32',
			'entry[].visibility:u32',
			'entry[].buffer.type:string',
			'entry[].texture.sampleType:string',
			'entry[].texture.viewDimension:string',
			'entry[].texture.multisampled:bool',
			'entry[].sampler.type:string',
			'entry[].storageTexture.format:string',
			'entry[].storageTexture.access:string',
			'entry[].label:?string',
		],
	},
	6: {
		method: 'createPipelineLayout',
		fields: ['bindGroupLayouts.length:u32', 'pushConstantRanges.length:u32', 'label:?string'],
	},
	7: {
		method: 'createShaderModule',
		fields: ['code:string', 'label:?string'],
	},
	8: {
		method: 'createRenderPipeline',
		fields: RENDER_PIPELINE_FIELDS,
	},
	9: {
		method: 'createRenderPipelineAsync',
		fields: RENDER_PIPELINE_FIELDS,
	},
	10: {
		method: 'createComputePipeline',
		fields: COMPUTE_PIPELINE_FIELDS,
	},
	11: { method: 'createComputePipelineAsync', fields: COMPUTE_PIPELINE_FIELDS },
	12: { method: 'createCommandEncoder', fields: [] },
	13: { method: 'destroy', fields: [] },
	20: { method: 'submit', fields: ['commandBuffers.length:u32'] },
	21: {
		method: 'writeBuffer',
		fields: [
			'buffer.size:u32',
			'buffer.usage:u32',
			'buffer.label:?string',
			'bufferOffset:u32',
			'data.byteLength:u32',
			'dataOffset:u32',
			'size:u32',
			'data.sample:bytes',
		],
	},
	22: {
		method: 'writeTexture',
		fields: [
			'destination.texture.width:u32',
			'destination.texture.height:u32',
			'destination.origin.x:u32',
			'destination.origin.y:u32',
			'destination.origin.z:u32',
			'destination.mipLevel:u32',
			'destination.texture.format:string',
			'destination.texture.label:?string',
			'data.byteLength:u32',
			'layout.offset:u32',
			'layout.bytesPerRow:u32',
			'layout.rowsPerImage:u32',
			'size.width:u32',
			'size.height:u32',
			'size.depthOrArrayLayers:u32',
			'data.sample:bytes',
		],
	},
	23: {
		method: 'copyExternalImageToTexture',
		fields: [
			'destination.texture.width:u32',
			'destination.texture.height:u32',
			'destination.texture.format:string',
			'destination.texture.sampleCount:u32',
			'destination.texture.label:?string',
			'copySize.width:u32',
			'copySize.height:u32',
			'copySize.depthOrArrayLayers:u32',
			'source.present:bool',
		],
	},
	24: { method: 'onSubmittedWorkDone', fields: [] },
	30: {
		method: 'beginRenderPass',
		fields: [
			'colorAttachments.length:u32',
			'attachment[].view.width:u32',
			'attachment[].view.height:u32',
			'attachment[].view.format:string',
			'attachment[].view.sampleCount:u32',
			'attachment[].resolveTarget.present:bool',
			'attachment[].loadOp:string',
			'attachment[].storeOp:string',
			'attachment[].clearValue.r:f64',
			'attachment[].clearValue.g:f64',
			'attachment[].clearValue.b:f64',
			'attachment[].clearValue.a:f64',
			'depthStencilAttachment.present:bool',
			'depth.view.width:u32',
			'depth.view.height:u32',
			'depth.view.format:string',
			'depth.view.sampleCount:u32',
			'depth.depthLoadOp:string',
			'depth.depthStoreOp:string',
			'depth.depthClearValue:f64',
			'depth.stencilLoadOp:?string',
			'depth.stencilStoreOp:?string',
			'depth.stencilClearValue:u32',
			'timestampWrites.present:bool',
			'timestampWrites.querySet.present:bool',
			'timestampWrites.beginningOfPassWriteIndex:u32',
			'timestampWrites.endOfPassWriteIndex:u32',
			'label:?string',
			'occlusionQuerySet.present:bool',
		],
	},
	31: {
		method: 'beginComputePass',
		fields: [
			'timestampWrites.present:bool',
			'timestampWrites.querySet.present:bool',
			'timestampWrites.beginningOfPassWriteIndex:u32',
			'timestampWrites.endOfPassWriteIndex:u32',
			'label:?string',
		],
	},
	32: {
		method: 'copyBufferToBuffer',
		fields: [
			'source.size:u32',
			'source.usage:u32',
			'source.label:?string',
			'sourceOffset:u32',
			'destination.size:u32',
			'destination.usage:u32',
			'destination.label:?string',
			'destinationOffset:u32',
			'size:u32',
		],
	},
	33: {
		method: 'copyTextureToBuffer',
		fields: [
			'source.texture.width:u32',
			'source.texture.height:u32',
			'source.mipLevel:u32',
			'source.origin.x:u32',
			'source.origin.y:u32',
			'source.origin.z:u32',
			'source.texture.format:string',
			'source.texture.label:?string',
			'destination.buffer.size:u32',
			'destination.buffer.usage:u32',
			'destination.buffer.label:?string',
			'destination.offset:u32',
			'destination.bytesPerRow:u32',
			'destination.rowsPerImage:u32',
			'size.width:u32',
			'size.height:u32',
			'size.depthOrArrayLayers:u32',
		],
	},
	34: {
		method: 'copyTextureToTexture',
		fields: [
			'source.texture.width:u32',
			'source.texture.height:u32',
			'source.mipLevel:u32',
			'source.origin.x:u32',
			'source.origin.y:u32',
			'source.origin.z:u32',
			'source.texture.format:string',
			'source.texture.label:?string',
			'destination.texture.width:u32',
			'destination.texture.height:u32',
			'destination.mipLevel:u32',
			'destination.origin.x:u32',
			'destination.origin.y:u32',
			'destination.origin.z:u32',
			'destination.texture.format:string',
			'destination.texture.label:?string',
			'size.width:u32',
			'size.height:u32',
			'size.depthOrArrayLayers:u32',
		],
	},
	35: {
		method: 'copyBufferToTexture',
		fields: [
			'source.buffer.size:u32',
			'source.buffer.usage:u32',
			'source.buffer.label:?string',
			'source.offset:u32',
			'source.bytesPerRow:u32',
			'source.rowsPerImage:u32',
			'destination.texture.width:u32',
			'destination.texture.height:u32',
			'destination.mipLevel:u32',
			'destination.origin.x:u32',
			'destination.origin.y:u32',
			'destination.origin.z:u32',
			'destination.texture.format:string',
			'destination.texture.label:?string',
			'size.width:u32',
			'size.height:u32',
			'size.depthOrArrayLayers:u32',
		],
	},
	36: {
		method: 'clearBuffer',
		fields: [
			'buffer.size:u32',
			'buffer.usage:u32',
			'buffer.label:?string',
			'offset:u32',
			'size:u32',
		],
	},
	37: { method: 'finish', fields: [] },
	40: { method: 'setPipeline', fields: ['pipeline.label:?string'] },
	41: {
		method: 'setBindGroup',
		fields: SET_BIND_GROUP_FIELDS,
	},
	42: {
		method: 'setVertexBuffer',
		fields: [
			'slot:u32',
			'buffer.size:u32',
			'buffer.usage:u32',
			'buffer.label:?string',
			'offset:u32',
			'size:u32',
		],
	},
	43: {
		method: 'setIndexBuffer',
		fields: [
			'buffer.size:u32',
			'buffer.usage:u32',
			'buffer.label:?string',
			'format:string',
			'offset:u32',
			'size:u32',
		],
	},
	44: {
		method: 'setViewport',
		fields: ['x:u32', 'y:u32', 'width:u32', 'height:u32', 'minDepth:f64', 'maxDepth:f64'],
	},
	45: {
		method: 'setScissorRect',
		fields: ['x:u32', 'y:u32', 'width:u32', 'height:u32'],
	},
	46: {
		method: 'draw',
		fields: ['vertexCount:u32', 'instanceCount:u32', 'firstVertex:u32', 'firstInstance:u32'],
	},
	47: {
		method: 'drawIndexed',
		fields: [
			'indexCount:u32',
			'instanceCount:u32',
			'firstIndex:u32',
			'baseVertex:i32',
			'firstInstance:u32',
		],
	},
	48: {
		method: 'drawIndexedIndirect',
		fields: ['buffer.size:u32', 'buffer.usage:u32', 'buffer.label:?string', 'offset:u32'],
	},
	49: {
		method: 'executeBundles',
		fields: ['bundles.length:u32', 'bundle[].label:?string'],
	},
	50: { method: 'endRenderPass', fields: [] },
	60: { method: 'computeSetPipeline', fields: ['pipeline.label:?string'] },
	61: { method: 'computeSetBindGroup', fields: SET_BIND_GROUP_FIELDS },
	62: {
		method: 'dispatchWorkgroups',
		fields: ['x:u32', 'y:u32', 'z:u32'],
	},
	63: { method: 'endComputePass', fields: [] },
};

/** Object mode reads descriptors; pack mode writes the packed payload; unpack reads it back. */
const OBJECT = 0;
const PACK = 1;
const UNPACK = 2;

// biome-ignore lint/suspicious/noExplicitAny: descriptor fields are read by name from host objects.
type Rec = Record<string, any>;

/** One scratch double, shared because every codec call is synchronous and single-threaded. */
const scratchBits = new ArrayBuffer(8);
const scratchF32 = new Float32Array(scratchBits);
const scratchF64 = new Float64Array(scratchBits);
const scratchU32 = new Uint32Array(scratchBits);

/** A view over a data source, whether it is an ArrayBuffer or an ArrayBufferView. */
function asBytes(data: unknown): Uint8Array | undefined {
	if (data == null || typeof (data as { byteLength?: unknown }).byteLength !== 'number') return;
	const view = data as { buffer?: ArrayBufferLike; byteOffset?: number; byteLength: number };
	if (view.buffer !== undefined && typeof view.byteOffset === 'number')
		return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
	if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer)
		return new Uint8Array(data as ArrayBuffer);
	return undefined;
}

/**
 * Walks one op's fields in the schema's order. The same walk packs the payload, reads it back and
 * reads a JavaScript descriptor object, so the three paths cannot drift apart. Each field taken
 * adds its logical size to `bytes` and one to `fields`; a string counts once plus its length word.
 */
export class Codec {
	mode = OBJECT;
	view: Uint32Array | undefined;
	at = 2;
	bytes = 0;
	fields = 0;

	reset(mode: number, view?: Uint32Array): void {
		this.mode = mode;
		this.view = view;
		this.at = 2;
		this.bytes = mode === OBJECT ? 0 : 8;
		this.fields = 0;
	}

	private write(word: number): void {
		if (this.at >= (this.view as Uint32Array).length)
			throw new Error('the packed buffer is too small for this call');
		(this.view as Uint32Array)[this.at++] = word >>> 0;
		this.bytes += 4;
	}

	private read(): number {
		const word = (this.view as Uint32Array)[this.at++] as number;
		this.bytes += 4;
		return word;
	}

	arg(args: ArrayLike<unknown> | undefined, index: number): Rec | undefined {
		return this.mode === UNPACK ? undefined : (args?.[index] as Rec | undefined);
	}

	sub(obj: Rec | undefined, key: string): Rec | undefined {
		return this.mode === UNPACK || obj == null ? undefined : (obj[key] as Rec | undefined);
	}

	elem(list: ArrayLike<unknown> | undefined, index: number): Rec | undefined {
		return this.mode === UNPACK || list == null ? undefined : (list[index] as Rec | undefined);
	}

	u32(obj: Rec | undefined, key: string): number {
		this.fields++;
		if (this.mode === UNPACK) return this.read();
		const value = obj == null ? 0 : (obj[key] ?? 0);
		const word = Number(value) >>> 0;
		if (this.mode === PACK) this.write(word);
		else this.bytes += 4;
		return word;
	}

	u32At(list: ArrayLike<unknown> | undefined, index: number): number {
		this.fields++;
		if (this.mode === UNPACK) return this.read();
		const value = list == null ? 0 : (list[index] ?? 0);
		const word = Number(value) >>> 0;
		if (this.mode === PACK) this.write(word);
		else this.bytes += 4;
		return word;
	}

	i32(obj: Rec | undefined, key: string): number {
		this.fields++;
		if (this.mode === UNPACK) return this.read() | 0;
		const value = obj == null ? 0 : (obj[key] ?? 0);
		const word = Number(value) | 0;
		if (this.mode === PACK) this.write(word);
		else this.bytes += 4;
		return word;
	}

	f32(obj: Rec | undefined, key: string): number {
		this.fields++;
		if (this.mode === UNPACK) {
			scratchU32[0] = this.read();
			return scratchF32[0] as number;
		}
		const value = Number(obj == null ? 0 : (obj[key] ?? 0));
		if (this.mode === PACK) {
			scratchF32[0] = value;
			this.write(scratchU32[0] as number);
		} else this.bytes += 4;
		return value;
	}

	f64(obj: Rec | undefined, key: string): number {
		this.fields++;
		if (this.mode === UNPACK) {
			scratchU32[0] = this.read();
			scratchU32[1] = this.read();
			return scratchF64[0] as number;
		}
		const value = Number(obj == null ? 0 : (obj[key] ?? 0));
		if (this.mode === PACK) {
			scratchF64[0] = value;
			this.write(scratchU32[0] as number);
			this.write(scratchU32[1] as number);
		} else this.bytes += 8;
		return value;
	}

	bool(obj: Rec | undefined, key: string): boolean {
		this.fields++;
		if (this.mode === UNPACK) return this.read() !== 0;
		const value = obj != null && obj[key] === true;
		if (this.mode === PACK) this.write(value ? 1 : 0);
		else this.bytes += 4;
		return value;
	}

	private writeString(value: string): void {
		this.fields += 2;
		const length = value.length;
		if (this.mode === PACK) {
			this.write(length);
			for (let k = 0; k < length; k++) this.write(value.charCodeAt(k));
		} else this.bytes += 4 + 2 * length;
	}

	private readString(): void {
		this.fields += 2;
		const length = this.read();
		this.bytes += 4 * length;
		this.at += length;
	}

	str(obj: Rec | undefined, key: string): string {
		if (this.mode === UNPACK) {
			this.readString();
			return '';
		}
		const value = obj == null ? '' : String(obj[key] ?? '');
		this.writeString(value);
		return value;
	}

	litStr(value: string): string {
		if (this.mode === UNPACK) {
			this.readString();
			return '';
		}
		this.writeString(value);
		return value;
	}

	argStr(args: ArrayLike<unknown> | undefined, index: number): string {
		if (this.mode === UNPACK) {
			this.readString();
			return '';
		}
		const value = args?.[index] == null ? '' : String(args[index]);
		this.writeString(value);
		return value;
	}

	private writeOptionalString(value: string | undefined): void {
		this.fields++;
		if (this.mode === PACK) this.write(value === undefined ? 0 : 1);
		else this.bytes += 4;
		if (value !== undefined) this.writeString(value);
	}

	optStr(obj: Rec | undefined, key: string): void {
		this.optStrOf(() => (obj == null ? undefined : (obj[key] as string | undefined)));
	}

	optStrOf(read: () => string | undefined): void {
		if (this.mode === UNPACK) {
			this.fields++;
			const present = this.read() !== 0;
			if (present) this.readString();
			return;
		}
		this.writeOptionalString(read());
	}

	presence(obj: Rec | undefined, key: string): boolean {
		return this.derivedPresence(() => obj != null && obj[key] !== undefined);
	}

	derivedPresence(read: () => boolean): boolean {
		this.fields++;
		if (this.mode === UNPACK) return this.read() !== 0;
		const value = read();
		if (this.mode === PACK) this.write(value ? 1 : 0);
		else this.bytes += 4;
		return value;
	}

	derivedU32(read: () => number): number {
		this.fields++;
		if (this.mode === UNPACK) return this.read();
		const word = Number(read()) >>> 0;
		if (this.mode === PACK) this.write(word);
		else this.bytes += 4;
		return word;
	}

	argU32(args: ArrayLike<unknown> | undefined, index: number): number {
		return this.derivedU32(() => Number(args?.[index] ?? 0));
	}

	argI32(args: ArrayLike<unknown> | undefined, index: number): number {
		this.fields++;
		if (this.mode === UNPACK) return this.read() | 0;
		const word = Number(args?.[index] ?? 0) | 0;
		if (this.mode === PACK) this.write(word);
		else this.bytes += 4;
		return word;
	}

	argF64(args: ArrayLike<unknown> | undefined, index: number): number {
		this.fields++;
		if (this.mode === UNPACK) {
			scratchU32[0] = this.read();
			scratchU32[1] = this.read();
			return scratchF64[0] as number;
		}
		const value = Number(args?.[index] ?? 0);
		if (this.mode === PACK) {
			scratchF64[0] = value;
			this.write(scratchU32[0] as number);
			this.write(scratchU32[1] as number);
		} else this.bytes += 8;
		return value;
	}

	count(list: ArrayLike<unknown> | undefined): number {
		this.fields++;
		if (this.mode === UNPACK) return this.read();
		const length = list == null ? 0 : (list.length ?? 0);
		if (this.mode === PACK) this.write(length);
		else this.bytes += 4;
		return length;
	}

	recordCount(record: Rec | undefined): number {
		this.fields++;
		if (this.mode === UNPACK) return this.read();
		const length = record == null ? 0 : Object.keys(record).length;
		if (this.mode === PACK) this.write(length);
		else this.bytes += 4;
		return length;
	}

	keysOf(record: Rec | undefined): readonly string[] {
		return this.mode === UNPACK || record == null ? [] : Object.keys(record);
	}

	/** A 64-byte window of a data source at `offset` bytes: one length word, then its words. */
	sample(data: unknown, offset: number): void {
		this.fields++;
		if (this.mode === UNPACK) {
			const words = this.read();
			this.bytes += 4 * words;
			this.at += words;
			return;
		}
		const bytes = asBytes(data);
		const total = data == null ? 0 : Number((data as { byteLength?: number }).byteLength ?? 0);
		const start = Math.max(0, Math.min(total, Number(offset) | 0));
		const take = Math.min(64, Math.max(0, total - start));
		const words = Math.ceil(take / 4);
		if (this.mode === PACK) {
			this.write(words);
			for (let word = 0; word < words; word++) {
				let packed = 0;
				for (let byte = 0; byte < 4; byte++) {
					const at = start + word * 4 + byte;
					if (at < total && bytes !== undefined) packed |= (bytes[at] as number) << (byte * 8);
				}
				this.write(packed);
			}
		} else {
			this.bytes += 4 + words * 4;
			if (bytes !== undefined)
				for (let k = 0; k < take; k++) scratchU32[0] = bytes[start + k] as number;
		}
	}
}

/** What a v2 call returned: the logical bytes read and the number of fields read. */
export interface HostStats {
	fields: number;
	bytes: number;
}

export interface ObjectReader {
	stats: HostStats;
	read(op: number, args: ArrayLike<unknown>): number;
}

export interface PackedReader {
	stats: HostStats;
	read(op: number, view: Uint32Array): number;
}

export interface Packer {
	/** The fields of the last packed call. */
	fields: number;
	/** Writes one call and returns its payload word count, header excluded. */
	pack(op: number, args: ArrayLike<unknown>): number;
}

/** A JavaScript stand-in for a native host that reads every object-mode field. */
export function createObjectReader(): ObjectReader {
	const codec = new Codec();
	const stats: HostStats = { fields: 0, bytes: 0 };
	return {
		stats,
		read(op: number, args: ArrayLike<unknown>): number {
			codec.reset(OBJECT);
			encodeOp(codec, op, args);
			stats.fields += codec.fields;
			stats.bytes += codec.bytes;
			return codec.bytes;
		},
	};
}

/** A JavaScript stand-in for a native host that reads every packed word. */
export function createPackedReader(): PackedReader {
	const codec = new Codec();
	const stats: HostStats = { fields: 0, bytes: 0 };
	return {
		stats,
		read(op: number, view: Uint32Array): number {
			if ((view[0] as number) !== op >>> 0)
				throw new Error(`the packed view names op ${view[0]} but the call is op ${op}`);
			codec.reset(UNPACK, view);
			encodeOp(codec, op, undefined);
			const declared = 2 + (view[1] as number);
			if (codec.at !== declared)
				throw new Error(
					`op ${op} declares ${view[1]} payload words but its fields read ${codec.at - 2}`,
				);
			stats.fields += codec.fields;
			stats.bytes += codec.bytes;
			return codec.bytes;
		},
	};
}

/** Packs one call per use into a reused view, then reports its payload size. */
export function createPacker(view: Uint32Array): Packer {
	const codec = new Codec();
	let fields = 0;
	return {
		get fields() {
			return fields;
		},
		pack(op: number, args: ArrayLike<unknown>): number {
			codec.reset(PACK, view);
			view[0] = op >>> 0;
			encodeOp(codec, op, args);
			view[1] = codec.at - 2;
			fields = codec.fields;
			return codec.at - 2;
		},
	};
}

/** The result of the packed-contract self-check. */
export interface PackedContractCheck {
	/** Word 0 holds the op and a clean read accepts it. */
	word0Written: boolean;
	/** A view whose word 0 names another op is rejected. */
	doctoredRejected: boolean;
}

/**
 * Checks the packed header contract: the packer writes the op in word 0, the reader accepts it,
 * and the reader rejects a view whose word 0 names a different op.
 */
export function verifyPackedContract(): PackedContractCheck {
	const view = new Uint32Array(new ArrayBuffer(1024));
	const packer = createPacker(view);
	packer.pack(NATIVE_OPS.createBuffer, [
		{ size: 16, usage: 8, mappedAtCreation: false, label: 'contract check' },
	]);
	const packedOp = view[0] as number;
	const reader = createPackedReader();
	let accepted = true;
	try {
		reader.read(NATIVE_OPS.createBuffer, view);
	} catch {
		accepted = false;
	}
	view[0] = NATIVE_OPS.createTexture;
	let doctoredRejected = false;
	try {
		reader.read(NATIVE_OPS.createBuffer, view);
	} catch {
		doctoredRejected = true;
	}
	return {
		word0Written: accepted && packedOp === NATIVE_OPS.createBuffer,
		doctoredRejected,
	};
}

/** Walks one op's fields in the order of `NATIVE_FIELDS`. */
export function encodeOp(codec: Codec, op: number, args: ArrayLike<unknown> | undefined): void {
	switch (op) {
		case 1: {
			const d = codec.arg(args, 0);
			codec.u32(d, 'size');
			codec.u32(d, 'usage');
			codec.bool(d, 'mappedAtCreation');
			codec.optStr(d, 'label');
			return;
		}
		case 2: {
			const d = codec.arg(args, 0);
			const size = codec.sub(d, 'size');
			codec.u32At(size, 0);
			codec.u32At(size, 1);
			codec.u32At(size, 2);
			codec.str(d, 'format');
			codec.u32(d, 'usage');
			codec.u32(d, 'sampleCount');
			codec.u32(d, 'mipLevelCount');
			codec.str(d, 'dimension');
			codec.optStr(d, 'textureBindingViewDimension');
			codec.optStr(d, 'label');
			return;
		}
		case 3: {
			const d = codec.arg(args, 0);
			codec.str(d, 'addressModeU');
			codec.str(d, 'addressModeV');
			codec.str(d, 'addressModeW');
			codec.str(d, 'magFilter');
			codec.str(d, 'minFilter');
			codec.str(d, 'mipmapFilter');
			codec.f64(d, 'lodMinClamp');
			codec.f64(d, 'lodMaxClamp');
			codec.optStr(d, 'compare');
			codec.u32(d, 'maxAnisotropy');
			codec.optStr(d, 'label');
			return;
		}
		case 4: {
			const d = codec.arg(args, 0);
			const entries = codec.sub(d, 'entries');
			const count = codec.count(entries);
			for (let k = 0; k < count; k++) {
				const entry = codec.elem(entries, k);
				codec.u32(entry, 'binding');
				const resource = codec.sub(entry, 'resource');
				const kind = codec.derivedU32(() => resourceKind(resource));
				codec.derivedU32(() => (kind === 0 ? (resource?.offset ?? 0) : 0));
				codec.derivedU32(() => (kind === 0 ? (resource?.size ?? 0) : 0));
				codec.derivedU32(() => (kind === 0 ? (resource?.buffer?.size ?? 0) : 0));
				codec.derivedU32(() => (kind === 0 ? (resource?.buffer?.usage ?? 0) : 0));
				codec.optStrOf(() =>
					kind === 0 ? resource?.buffer?.label : kind === 1 ? resource?.label : resource?.label,
				);
				codec.derivedU32(() => (kind === 1 ? (resource?.width ?? 0) : 0));
				codec.derivedU32(() => (kind === 1 ? (resource?.height ?? 0) : 0));
				codec.litStr(kind === 1 ? String(resource?.format ?? '') : '');
				codec.derivedU32(() => (kind === 1 ? (resource?.sampleCount ?? 0) : 0));
				codec.litStr(kind === 1 ? String(resource?.dimension ?? '') : '');
				codec.optStrOf(() => (kind === 1 ? resource?.label : undefined));
				codec.optStrOf(() => (kind === 2 ? resource?.label : undefined));
			}
			return;
		}
		case 5: {
			const d = codec.arg(args, 0);
			const entries = codec.sub(d, 'entries');
			const count = codec.count(entries);
			for (let k = 0; k < count; k++) {
				const entry = codec.elem(entries, k);
				codec.u32(entry, 'binding');
				codec.u32(entry, 'visibility');
				codec.litStr(String(codec.sub(entry, 'buffer')?.type ?? ''));
				codec.litStr(String(codec.sub(entry, 'texture')?.sampleType ?? ''));
				codec.litStr(String(codec.sub(entry, 'texture')?.viewDimension ?? ''));
				codec.bool(codec.sub(entry, 'texture'), 'multisampled');
				codec.litStr(String(codec.sub(entry, 'sampler')?.type ?? ''));
				codec.litStr(String(codec.sub(entry, 'storageTexture')?.format ?? ''));
				codec.litStr(String(codec.sub(entry, 'storageTexture')?.access ?? ''));
				codec.optStr(entry, 'label');
			}
			return;
		}
		case 6: {
			const d = codec.arg(args, 0);
			codec.count(codec.sub(d, 'bindGroupLayouts'));
			codec.count(codec.sub(d, 'pushConstantRanges'));
			codec.optStr(d, 'label');
			return;
		}
		case 7: {
			const d = codec.arg(args, 0);
			codec.str(d, 'code');
			codec.optStr(d, 'label');
			return;
		}
		case 8:
		case 9: {
			const d = codec.arg(args, 0);
			codec.optStr(d, 'label');
			const vertex = codec.sub(d, 'vertex');
			codec.optStr(vertex, 'entryPoint');
			const buffers = codec.sub(vertex, 'buffers');
			const bufferCount = codec.count(buffers);
			for (let b = 0; b < bufferCount; b++) {
				const buffer = codec.elem(buffers, b);
				codec.u32(buffer, 'arrayStride');
				codec.str(buffer, 'stepMode');
				const attributes = codec.sub(buffer, 'attributes');
				const attributeCount = codec.count(attributes);
				for (let a = 0; a < attributeCount; a++) {
					const attribute = codec.elem(attributes, a);
					codec.str(attribute, 'format');
					codec.u32(attribute, 'offset');
					codec.u32(attribute, 'shaderLocation');
				}
			}
			const hasFragment = codec.presence(d, 'fragment');
			if (hasFragment) {
				const fragment = codec.sub(d, 'fragment');
				codec.optStr(fragment, 'entryPoint');
				const targets = codec.sub(fragment, 'targets');
				const targetCount = codec.count(targets);
				for (let t = 0; t < targetCount; t++) {
					const target = codec.elem(targets, t);
					codec.str(target, 'format');
					codec.u32(target, 'writeMask');
					const hasBlend = codec.presence(target, 'blend');
					if (hasBlend) {
						const blend = codec.sub(target, 'blend');
						const color = codec.sub(blend, 'color');
						codec.optStr(color, 'operation');
						codec.str(color, 'srcFactor');
						codec.str(color, 'dstFactor');
						const alpha = codec.sub(blend, 'alpha');
						codec.optStr(alpha, 'operation');
						codec.str(alpha, 'srcFactor');
						codec.str(alpha, 'dstFactor');
					}
				}
			}
			const hasPrimitive = codec.presence(d, 'primitive');
			if (hasPrimitive) {
				const primitive = codec.sub(d, 'primitive');
				codec.str(primitive, 'topology');
				codec.optStr(primitive, 'cullMode');
				codec.str(primitive, 'frontFace');
				codec.optStr(primitive, 'stripIndexFormat');
			}
			const hasDepth = codec.presence(d, 'depthStencil');
			if (hasDepth) {
				const depth = codec.sub(d, 'depthStencil');
				codec.str(depth, 'format');
				codec.bool(depth, 'depthWriteEnabled');
				codec.optStr(depth, 'depthCompare');
				codec.i32(depth, 'depthBias');
				codec.f32(depth, 'depthBiasSlopeScale');
				codec.f32(depth, 'depthBiasClamp');
			}
			const hasMultisample = codec.presence(d, 'multisample');
			if (hasMultisample) {
				const multisample = codec.sub(d, 'multisample');
				codec.u32(multisample, 'count');
				codec.bool(multisample, 'alphaToCoverageEnabled');
			}
			return;
		}
		case 10:
		case 11: {
			const d = codec.arg(args, 0);
			codec.optStr(d, 'label');
			const compute = codec.sub(d, 'compute');
			codec.optStr(compute, 'entryPoint');
			const constants = codec.sub(compute, 'constants');
			const count = codec.recordCount(constants);
			const keys = codec.keysOf(constants);
			for (let k = 0; k < count; k++) {
				codec.litStr(keys[k] ?? '');
				codec.f64(constants, keys[k] ?? '');
			}
			return;
		}
		case 12:
		case 13:
		case 24:
		case 37:
		case 50:
		case 63:
			return;
		case 20: {
			codec.count(codec.arg(args, 0) as ArrayLike<unknown> | undefined);
			return;
		}
		case 21: {
			const buffer = codec.arg(args, 0);
			codec.u32(buffer, 'size');
			codec.u32(buffer, 'usage');
			codec.optStr(buffer, 'label');
			codec.argU32(args, 1);
			const data = codec.arg(args, 2);
			codec.derivedU32(() =>
				Number((data as { byteLength?: number } | undefined)?.byteLength ?? 0),
			);
			const dataOffset = codec.argU32(args, 3);
			codec.argU32(args, 4);
			codec.sample(data, dataOffset);
			return;
		}
		case 22: {
			const destination = codec.arg(args, 0);
			const data = codec.arg(args, 1);
			const layout = codec.arg(args, 2);
			const size = codec.arg(args, 3);
			const texture = codec.sub(destination, 'texture');
			codec.u32(texture, 'width');
			codec.u32(texture, 'height');
			const origin = codec.sub(destination, 'origin');
			codec.u32(origin, 'x');
			codec.u32(origin, 'y');
			codec.u32(origin, 'z');
			codec.u32(destination, 'mipLevel');
			codec.str(texture, 'format');
			codec.optStr(texture, 'label');
			codec.derivedU32(() =>
				Number((data as { byteLength?: number } | undefined)?.byteLength ?? 0),
			);
			const layoutOffset = codec.u32(layout, 'offset');
			codec.u32(layout, 'bytesPerRow');
			codec.u32(layout, 'rowsPerImage');
			codec.u32(size, 'width');
			codec.u32(size, 'height');
			codec.u32(size, 'depthOrArrayLayers');
			codec.sample(data, layoutOffset);
			return;
		}
		case 23: {
			const source = codec.arg(args, 0);
			const destination = codec.arg(args, 1);
			const size = codec.arg(args, 2);
			const texture = codec.sub(destination, 'texture');
			codec.u32(texture, 'width');
			codec.u32(texture, 'height');
			codec.str(texture, 'format');
			codec.u32(texture, 'sampleCount');
			codec.optStr(texture, 'label');
			codec.u32(size, 'width');
			codec.u32(size, 'height');
			codec.u32(size, 'depthOrArrayLayers');
			codec.derivedPresence(() => source !== undefined);
			return;
		}
		case 30: {
			const d = codec.arg(args, 0);
			const attachments = codec.sub(d, 'colorAttachments');
			const count = codec.count(attachments);
			for (let k = 0; k < count; k++) {
				const attachment = codec.elem(attachments, k);
				const view = codec.sub(attachment, 'view');
				codec.u32(view, 'width');
				codec.u32(view, 'height');
				codec.str(view, 'format');
				codec.u32(view, 'sampleCount');
				codec.presence(attachment, 'resolveTarget');
				codec.str(attachment, 'loadOp');
				codec.str(attachment, 'storeOp');
				const clear = codec.sub(attachment, 'clearValue');
				codec.f64(clear, 'r');
				codec.f64(clear, 'g');
				codec.f64(clear, 'b');
				codec.f64(clear, 'a');
			}
			const hasDepth = codec.presence(d, 'depthStencilAttachment');
			if (hasDepth) {
				const depth = codec.sub(d, 'depthStencilAttachment');
				const view = codec.sub(depth, 'view');
				codec.u32(view, 'width');
				codec.u32(view, 'height');
				codec.str(view, 'format');
				codec.u32(view, 'sampleCount');
				codec.str(depth, 'depthLoadOp');
				codec.str(depth, 'depthStoreOp');
				codec.f64(depth, 'depthClearValue');
				codec.optStr(depth, 'stencilLoadOp');
				codec.optStr(depth, 'stencilStoreOp');
				codec.u32(depth, 'stencilClearValue');
			}
			const hasTimestamp = codec.presence(d, 'timestampWrites');
			if (hasTimestamp) {
				const timestamp = codec.sub(d, 'timestampWrites');
				codec.presence(timestamp, 'querySet');
				codec.u32(timestamp, 'beginningOfPassWriteIndex');
				codec.u32(timestamp, 'endOfPassWriteIndex');
			}
			codec.optStr(d, 'label');
			codec.presence(d, 'occlusionQuerySet');
			return;
		}
		case 31: {
			const d = codec.arg(args, 0);
			const hasTimestamp = codec.presence(d, 'timestampWrites');
			if (hasTimestamp) {
				const timestamp = codec.sub(d, 'timestampWrites');
				codec.presence(timestamp, 'querySet');
				codec.u32(timestamp, 'beginningOfPassWriteIndex');
				codec.u32(timestamp, 'endOfPassWriteIndex');
			}
			codec.optStr(d, 'label');
			return;
		}
		case 32: {
			const source = codec.arg(args, 0);
			const destination = codec.arg(args, 2);
			codec.u32(source, 'size');
			codec.u32(source, 'usage');
			codec.optStr(source, 'label');
			codec.argU32(args, 1);
			codec.u32(destination, 'size');
			codec.u32(destination, 'usage');
			codec.optStr(destination, 'label');
			codec.argU32(args, 3);
			codec.argU32(args, 4);
			return;
		}
		case 33: {
			const source = codec.arg(args, 0);
			const destination = codec.arg(args, 1);
			const size = codec.arg(args, 2);
			codecTextureLocation(codec, source);
			codecBufferLocation(codec, destination);
			codecSize(codec, size);
			return;
		}
		case 34: {
			const source = codec.arg(args, 0);
			const destination = codec.arg(args, 1);
			const size = codec.arg(args, 2);
			codecTextureLocation(codec, source);
			codecTextureLocation(codec, destination);
			codecSize(codec, size);
			return;
		}
		case 35: {
			const source = codec.arg(args, 0);
			const destination = codec.arg(args, 1);
			const size = codec.arg(args, 2);
			codecBufferLocation(codec, source);
			codecTextureLocation(codec, destination);
			codecSize(codec, size);
			return;
		}
		case 36: {
			const buffer = codec.arg(args, 0);
			codec.u32(buffer, 'size');
			codec.u32(buffer, 'usage');
			codec.optStr(buffer, 'label');
			codec.argU32(args, 1);
			codec.argU32(args, 2);
			return;
		}
		case 40:
		case 60: {
			codec.optStr(codec.arg(args, 0), 'label');
			return;
		}
		case 41:
		case 61: {
			const group = codec.arg(args, 1);
			const offsets = codec.arg(args, 2);
			codec.argU32(args, 0);
			codec.optStr(group, 'label');
			const count = codec.argU32(args, 4);
			const start = codec.argU32(args, 3);
			for (let k = 0; k < count; k++) codec.u32At(offsets, start + k);
			return;
		}
		case 42: {
			const buffer = codec.arg(args, 1);
			codec.argU32(args, 0);
			codec.u32(buffer, 'size');
			codec.u32(buffer, 'usage');
			codec.optStr(buffer, 'label');
			codec.argU32(args, 2);
			codec.derivedU32(() => (args?.[3] === undefined ? 0 : Number(args[3])));
			return;
		}
		case 43: {
			const buffer = codec.arg(args, 0);
			codec.u32(buffer, 'size');
			codec.u32(buffer, 'usage');
			codec.optStr(buffer, 'label');
			codec.argStr(args, 1);
			codec.argU32(args, 2);
			codec.derivedU32(() => (args?.[3] === undefined ? 0 : Number(args[3])));
			return;
		}
		case 44: {
			codec.argU32(args, 0);
			codec.argU32(args, 1);
			codec.argU32(args, 2);
			codec.argU32(args, 3);
			codec.argF64(args, 4);
			codec.argF64(args, 5);
			return;
		}
		case 45:
		case 46:
			for (let k = 0; k < 4; k++) codec.argU32(args, k);
			return;
		case 47: {
			codec.argU32(args, 0);
			codec.argU32(args, 1);
			codec.argU32(args, 2);
			codec.argI32(args, 3);
			codec.argU32(args, 4);
			return;
		}
		case 48: {
			const buffer = codec.arg(args, 0);
			codec.u32(buffer, 'size');
			codec.u32(buffer, 'usage');
			codec.optStr(buffer, 'label');
			codec.argU32(args, 1);
			return;
		}
		case 49: {
			const bundles = codec.arg(args, 0);
			const count = codec.count(bundles);
			for (let k = 0; k < count; k++) codec.optStr(codec.elem(bundles, k), 'label');
			return;
		}
		case 62: {
			codec.argU32(args, 0);
			codec.argU32(args, 1);
			codec.argU32(args, 2);
			return;
		}
		default:
			throw new Error(`no binding v2 field order for op ${op}`);
	}
}

function resourceKind(resource: Rec | undefined): number {
	if (resource == null) return 2;
	if (resource.buffer !== undefined) return 0;
	if (resource.width !== undefined || resource.__view === true) return 1;
	return 2;
}

function codecTextureLocation(codec: Codec, location: Rec | undefined): void {
	const texture = codec.sub(location, 'texture');
	codec.u32(texture, 'width');
	codec.u32(texture, 'height');
	codec.u32(location, 'mipLevel');
	const origin = codec.sub(location, 'origin');
	codec.u32(origin, 'x');
	codec.u32(origin, 'y');
	codec.u32(origin, 'z');
	codec.str(texture, 'format');
	codec.optStr(texture, 'label');
}

function codecBufferLocation(codec: Codec, location: Rec | undefined): void {
	const buffer = codec.sub(location, 'buffer');
	codec.u32(buffer, 'size');
	codec.u32(buffer, 'usage');
	codec.optStr(buffer, 'label');
	codec.u32(location, 'offset');
	codec.u32(location, 'bytesPerRow');
	codec.u32(location, 'rowsPerImage');
}

function codecSize(codec: Codec, size: Rec | undefined): void {
	codec.u32(size, 'width');
	codec.u32(size, 'height');
	codec.u32(size, 'depthOrArrayLayers');
}

/** One corpus call: the op id and the fresh argument list of that call. */
export interface CorpusCall {
	op: number;
	args: unknown[];
}

/** A timed corpus pass: calls, fields, logical bytes and the wall time or its percentiles. */
export interface CorpusPass {
	calls: number;
	fields: number;
	bytes: number;
	ms?: number;
	medianMs?: number;
	p95Ms?: number;
	samples?: number;
}

export interface CorpusModeResult {
	cold: CorpusPass;
	warm: CorpusPass;
}

export interface CorpusResult {
	callsPerPass: number;
	passes: number;
	object: CorpusModeResult;
	packed: CorpusModeResult;
}

export interface CorpusOptions {
	/** Timed warm passes per mode. */
	passes?: number;
	/** An installed native object-mode host; the built-in JavaScript host is used without one. */
	objectHost?: (op: number, ...args: unknown[]) => number;
	/** An installed native packed-mode host; the built-in JavaScript host is used without one. */
	packedHost?: (op: number, view: Uint32Array) => number;
}

const CORPUS_FORMATS = [
	'rgba8unorm',
	'rgba8unorm-srgb',
	'rgba16float',
	'rg32float',
	'depth24plus',
	'depth32float',
	'r32uint',
	'rgba32float',
];
const CORPUS_SIZES = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048];
const CORPUS_LABEL_LENGTHS = [0, 8, 32, 64];
const CORPUS_VIEW_DIMENSIONS = ['2d', '2d-array', 'cube', '3d'];
const CORPUS_ENTRY_COUNTS = [0, 1, 4, 8, 19, 32];

function corpusLabel(length: number, prefix: string): string | undefined {
	return length === 0 ? undefined : prefix.repeat(length).slice(0, length);
}

interface CorpusResources {
	buffers: Rec[];
	views: Rec[];
	samplers: Rec[];
	/** One reused data buffer for each write size, so only descriptors and arrays are fresh. */
	data: Uint8Array[];
}

const CORPUS_WRITE_SIZES = [16, 64, 256, 1024, 4096];

/** A realistic scene-material shader, used once per pass to carry a large WGSL string. */
const CORPUS_WGSL = `struct Camera {
	viewProj: mat4x4<f32>,
	eye: vec4<f32>,
};

@group(0) @binding(0) var<uniform> camera: Camera;
@group(0) @binding(1) var albedo: texture_2d<f32>;
@group(0) @binding(2) var albedoSampler: sampler;

struct VertexInput {
	@location(0) position: vec3<f32>,
	@location(1) normal: vec3<f32>,
	@location(2) uv: vec2<f32>,
};

struct VertexOutput {
	@builtin(position) clip: vec4<f32>,
	@location(0) worldNormal: vec3<f32>,
	@location(1) uv: vec2<f32>,
};

@vertex
fn vs(input: VertexInput) -> VertexOutput {
	var output: VertexOutput;
	output.clip = camera.viewProj * vec4<f32>(input.position, 1.0);
	output.worldNormal = normalize(input.normal);
	output.uv = input.uv;
	return output;
}

@fragment
fn fs(input: VertexOutput) -> @location(0) vec4<f32> {
	let toEye = normalize(camera.eye.xyz - input.position);
	let sample = textureSample(albedo, albedoSampler, input.uv);
	let facing = max(dot(input.worldNormal, toEye), 0.1);
	return vec4<f32>(sample.rgb * facing, sample.a);
}
`;

function corpusResources(): CorpusResources {
	const buffers: Rec[] = [];
	for (let k = 0; k < 8; k++)
		buffers.push({
			size: 1024 * (k + 1),
			usage: 64 + (k % 3),
			label: k % 2 === 0 ? undefined : `buffer ${k}`,
		});
	const views: Rec[] = [];
	for (let k = 0; k < 8; k++)
		views.push({
			__view: true,
			width: 1 << (k % 8),
			height: 1 << ((k * 3) % 8),
			format: CORPUS_FORMATS[k % CORPUS_FORMATS.length] as string,
			sampleCount: [1, 2, 4, 8][k % 4] as number,
			dimension: CORPUS_VIEW_DIMENSIONS[k % CORPUS_VIEW_DIMENSIONS.length] as string,
			label: k % 3 === 0 ? undefined : `view ${k}`,
		});
	const samplers: Rec[] = [
		{ label: 'sampler 0' },
		{ label: undefined },
		{ label: 'linear clamp' },
		{ label: 's'.repeat(32) },
	];
	const data = CORPUS_WRITE_SIZES.map((size, n) => {
		const bytes = new Uint8Array(size);
		for (let k = 0; k < size; k++) bytes[k] = (n * 31 + k * 7) & 0xff;
		return bytes;
	});
	return { buffers, views, samplers, data };
}

function corpusTextureCall(index: number): CorpusCall {
	const width = CORPUS_SIZES[(index * 7) % CORPUS_SIZES.length] as number;
	const height = CORPUS_SIZES[(index * 11) % CORPUS_SIZES.length] as number;
	const depth = index % 5 === 0 ? 6 : index % 3 === 0 ? 2 : 1;
	const format = CORPUS_FORMATS[index % CORPUS_FORMATS.length] as string;
	const sampleCount = [1, 2, 4, 8][index % 4] as number;
	const mipLevelCount = [1, 2, 4, 8][(index >> 2) % 4] as number;
	const dimension = CORPUS_VIEW_DIMENSIONS[index % CORPUS_VIEW_DIMENSIONS.length] as string;
	const viewDimension =
		index % 2 === 0
			? CORPUS_VIEW_DIMENSIONS[(index + 1) % CORPUS_VIEW_DIMENSIONS.length]
			: undefined;
	const label = corpusLabel(
		CORPUS_LABEL_LENGTHS[index % CORPUS_LABEL_LENGTHS.length] as number,
		'texture',
	);
	return {
		op: NATIVE_OPS.createTexture,
		args: [
			{
				size: [width, height, depth],
				format,
				usage: (1 | 2 | 4 | 8 | 16) >>> 0,
				sampleCount,
				mipLevelCount,
				dimension,
				textureBindingViewDimension: viewDimension,
				label,
			},
		],
	};
}

function corpusBindGroupCall(index: number, resources: CorpusResources): CorpusCall {
	const count = CORPUS_ENTRY_COUNTS[index % CORPUS_ENTRY_COUNTS.length] as number;
	const entries: Rec[] = [];
	for (let k = 0; k < count; k++) {
		const kind = (index + k) % 3;
		let resource: Rec;
		if (kind === 0) {
			resource = {
				buffer: resources.buffers[(index + k) % resources.buffers.length],
				offset: ((index + k) * 256) % 4096,
				size: (index + k) % 4 === 0 ? undefined : (k + 1) * 256,
			};
		} else if (kind === 1) {
			resource = resources.views[(index + k) % resources.views.length] as Rec;
		} else {
			resource = resources.samplers[(index + k) % resources.samplers.length] as Rec;
		}
		entries.push({ binding: k, resource });
	}
	return { op: NATIVE_OPS.createBindGroup, args: [{ layout: {}, entries }] };
}

function corpusRenderPassCall(index: number, resources: CorpusResources): CorpusCall {
	const count = [0, 1, 2][index % 3] as number;
	const colorAttachments: Rec[] = [];
	for (let k = 0; k < count; k++) {
		const loadOp = (index + k) % 2 === 0 ? 'clear' : 'load';
		const storeOp = (index + k) % 3 === 0 ? 'discard' : 'store';
		colorAttachments.push({
			view: resources.views[(index + k) % resources.views.length],
			resolveTarget: k === 0 && index % 2 === 0 ? resources.views[(index + 5) % 8] : undefined,
			loadOp,
			storeOp,
			clearValue:
				loadOp === 'clear' ? { r: (index % 10) / 10, g: (k % 10) / 10, b: 0.5, a: 1 } : undefined,
		});
	}
	const descriptor: Rec = { colorAttachments };
	if (index % 2 === 0) {
		descriptor.depthStencilAttachment = {
			view: resources.views[(index + 3) % resources.views.length],
			depthLoadOp: index % 4 === 0 ? 'clear' : 'load',
			depthStoreOp: index % 4 === 0 ? 'store' : 'discard',
			depthClearValue: 0.25,
		};
	}
	if (index % 4 === 1) {
		descriptor.timestampWrites = {
			querySet: {},
			beginningOfPassWriteIndex: index,
			endOfPassWriteIndex: index + 2,
		};
	}
	const label = corpusLabel(
		CORPUS_LABEL_LENGTHS[index % CORPUS_LABEL_LENGTHS.length] as number,
		'pass',
	);
	if (label !== undefined) descriptor.label = label;
	if (index % 8 === 3) descriptor.occlusionQuerySet = {};
	return { op: NATIVE_OPS.beginRenderPass, args: [descriptor] };
}

function corpusPipelineCall(index: number): CorpusCall {
	const bufferCount = index % 4;
	const buffers: Rec[] = [];
	for (let b = 0; b < bufferCount; b++) {
		const attributeCount = (index + b) % 5;
		const attributes: Rec[] = [];
		for (let a = 0; a < attributeCount; a++)
			attributes.push({
				format: ['float32x3', 'unorm8x4', 'uint16x2', 'sint8x2'][a % 4],
				offset: a * 12,
				shaderLocation: a,
			});
		buffers.push({
			arrayStride: 16 + b * 8,
			stepMode: b % 2 === 0 ? 'vertex' : 'instance',
			attributes,
		});
	}
	const descriptor: Rec = {
		label: corpusLabel(
			CORPUS_LABEL_LENGTHS[index % CORPUS_LABEL_LENGTHS.length] as number,
			'pipeline',
		),
		layout: {},
		vertex: { entryPoint: ['vs', 'main', 'vs_main'][index % 3], buffers },
	};
	if (index % 5 !== 0) {
		const targetCount = index % 7 === 0 ? 2 : 1;
		const targets: Rec[] = [];
		for (let t = 0; t < targetCount; t++)
			targets.push({
				format: CORPUS_FORMATS[(index + t) % CORPUS_FORMATS.length],
				writeMask: index % 2 === 0 ? 15 : 0,
				blend:
					index % 3 === 0
						? {
								color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
								alpha: { srcFactor: 'one', dstFactor: 'zero' },
							}
						: undefined,
			});
		descriptor.fragment = { entryPoint: ['fs', 'main', 'fs_main'][index % 3], targets };
	}
	descriptor.primitive = {
		topology: ['triangle-list', 'line-list', 'triangle-strip'][index % 3],
		cullMode: index % 2 === 0 ? 'back' : undefined,
		frontFace: index % 2 === 0 ? 'ccw' : 'cw',
		stripIndexFormat: index % 3 === 1 ? 'uint32' : undefined,
	};
	if (index % 2 === 0)
		descriptor.depthStencil = {
			format: index % 4 === 0 ? 'depth24plus' : 'depth32float',
			depthWriteEnabled: index % 3 !== 0,
			depthCompare: ['greater', 'greater-equal', 'always'][index % 3],
			depthBias: index % 2 === 0 ? 0 : -1,
			depthBiasSlopeScale: 0.5,
			depthBiasClamp: 0,
		};
	descriptor.multisample = {
		count: [1, 2, 4][index % 3],
		alphaToCoverageEnabled: index % 2 === 1,
	};
	return { op: NATIVE_OPS.createRenderPipeline, args: [descriptor] };
}

function corpusShaderCall(index: number): CorpusCall {
	const label = corpusLabel(
		CORPUS_LABEL_LENGTHS[index % CORPUS_LABEL_LENGTHS.length] as number,
		'shader',
	);
	return { op: NATIVE_OPS.createShaderModule, args: [{ code: CORPUS_WGSL, label }] };
}

function corpusWriteCall(index: number, resources: CorpusResources): CorpusCall {
	const data = resources.data[index % resources.data.length] as Uint8Array;
	const size = data.byteLength;
	const dataOffset = (index % 4) * 4;
	return {
		op: NATIVE_OPS.writeBuffer,
		args: [
			resources.buffers[index % resources.buffers.length],
			(index * 64) % 1024,
			data,
			dataOffset,
			size - dataOffset,
		],
	};
}

function corpusNumericCall(index: number, resources: CorpusResources): CorpusCall {
	switch (index % 6) {
		case 0:
			return {
				op: NATIVE_OPS.setViewport,
				args: [
					index % 800,
					(index * 3) % 600,
					640 + (index % 4) * 16,
					480 + (index % 4) * 16,
					0,
					1,
				],
			};
		case 1:
			return {
				op: NATIVE_OPS.setScissorRect,
				args: [index % 64, (index * 2) % 64, 128 + (index % 8), 96],
			};
		case 2:
			return {
				op: NATIVE_OPS.draw,
				args: [3, index % 32, 0, index],
			};
		case 3:
			return {
				op: NATIVE_OPS.drawIndexed,
				args: [6, index % 16, index % 64, -(index % 8), index % 4],
			};
		case 4:
			return {
				op: NATIVE_OPS.dispatchWorkgroups,
				args: [1 + (index % 8), 1 + (index % 4), 1 + (index % 2)],
			};
		default:
			return {
				op: NATIVE_OPS.drawIndexedIndirect,
				args: [resources.buffers[index % resources.buffers.length], (index * 16) % 256],
			};
	}
}

/** Builds the 256-call descriptor corpus, with a fresh descriptor for every call. */
export function buildCorpusPlan(): Array<() => CorpusCall> {
	const resources = corpusResources();
	const plan: Array<() => CorpusCall> = [];
	for (let k = 0; k < 64; k++) plan.push(() => corpusTextureCall(k));
	for (let k = 0; k < 64; k++) plan.push(() => corpusBindGroupCall(k, resources));
	for (let k = 0; k < 32; k++) plan.push(() => corpusRenderPassCall(k, resources));
	for (let k = 0; k < 32; k++) plan.push(() => corpusPipelineCall(k));
	plan.push(() => corpusShaderCall(1));
	for (let k = 0; k < 32; k++) plan.push(() => corpusWriteCall(k, resources));
	for (let k = 0; k < 32; k++) plan.push(() => corpusNumericCall(k, resources));
	return plan;
}

function median(sorted: readonly number[]): number {
	if (sorted.length === 0) return Number.NaN;
	const middle = sorted.length >> 1;
	return sorted.length % 2 === 1
		? (sorted[middle] as number)
		: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

function percentile(sorted: readonly number[], percent: number): number {
	if (sorted.length === 0) return Number.NaN;
	const rank = Math.ceil((percent / 100) * sorted.length) - 1;
	return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] as number;
}

function round(value: number): number {
	return Math.round(value * 1000) / 1000;
}

/**
 * Runs the descriptor corpus in both v2 modes. The cold pass is the first execution; the warm
 * passes follow, and the median and p95 are over them. Field and byte counts come from a separate
 * walk of the same fresh descriptors, so they do not depend on which host ran the calls.
 */
export function runCorpus(options: CorpusOptions, now: () => number): CorpusResult {
	const passes = Math.max(1, Math.floor(options.passes ?? 20));
	const plan = buildCorpusPlan();
	const view = new Uint32Array(new ArrayBuffer(512 * 1024));
	const packer = createPacker(view);

	const objectReader = createObjectReader();
	const packedReader = createPackedReader();
	const objectHost = options.objectHost;
	const packedHost = options.packedHost;

	const runObject = (): void => {
		for (const factory of plan) {
			const call = factory();
			if (objectHost !== undefined) objectHost(call.op, ...call.args);
			else objectReader.read(call.op, call.args);
		}
	};
	const runPacked = (): void => {
		for (const factory of plan) {
			const call = factory();
			packer.pack(call.op, call.args);
			if (packedHost !== undefined) packedHost(call.op, view);
			else packedReader.read(call.op, view);
		}
	};

	const measureMode = (mode: 'object' | 'packed'): CorpusModeResult => {
		const run = mode === 'object' ? runObject : runPacked;
		const coldStart = now();
		run();
		const coldMs = now() - coldStart;

		const counter = new Codec();
		let fields = 0;
		let bytes = 0;
		for (const factory of plan) {
			const call = factory();
			if (mode === 'object') {
				counter.reset(OBJECT);
				encodeOp(counter, call.op, call.args);
			} else {
				counter.reset(PACK, view);
				encodeOp(counter, call.op, call.args);
			}
			fields += counter.fields;
			bytes += counter.bytes;
		}

		const samples: number[] = new Array(passes);
		for (let k = 0; k < passes; k++) {
			const start = now();
			run();
			samples[k] = now() - start;
		}
		const sorted = samples.slice().sort((a, b) => a - b);
		const calls = plan.length;
		return {
			cold: { calls, fields, bytes, ms: round(coldMs) },
			warm: {
				calls,
				fields,
				bytes,
				medianMs: round(median(sorted)),
				p95Ms: round(percentile(sorted, 95)),
				samples: passes,
			},
		};
	};

	return {
		callsPerPass: plan.length,
		passes,
		object: measureMode('object'),
		packed: measureMode('packed'),
	};
}
