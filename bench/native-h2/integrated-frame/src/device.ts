// The bridge device: a stand-in GPUDevice whose every call is packed with the replay benchmark's
// nativePacked field layout, given the resource ids the native handle table needs, and handed to
// the host before the mock answer returns. It is the scene harness's engine replay on one side and
// the Dawn decoder on the other.

import { createPacker, NATIVE_OPS, type Packer } from '../../replay/src/binding-v2';
import type { NativeBridge, Transferred } from './native';

/** The packed view is reused for every call, as the nativePacked ABI requires. */
const PACKED_WORDS = 128 * 1024;
/** The largest upload in the steady frame is well inside this. */
const DATA_BYTES = 1024 * 1024;
const HANDLE_WORDS = 8192;
const AUX_WORDS = 512;
/**
 * Ids for objects that a frame creates and drops, such as its bind groups and command encoder. The
 * pool restarts each frame, so the native table replaces the previous frame's object and releases
 * it instead of keeping one object per frame for the whole run.
 */
const FRAME_ID_BASE = 2_000_000;

/** Applies an id to a GPU object so a later call can name it. Zero means a missing resource. */
class Ids {
	private next = 1;
	private readonly map = new WeakMap<object, number>();

	allocate(): number {
		return this.next++;
	}

	tag(object: object, id: number): number {
		this.map.set(object, id);
		return id;
	}

	of(object: unknown): number {
		return object !== null && typeof object === 'object'
			? (this.map.get(object as object) ?? 0)
			: 0;
	}
}

/** The bytes behind an ArrayBuffer or a view on one. */
function bytesOf(data: unknown): Uint8Array {
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data))
		return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	return new Uint8Array(0);
}

/** The kind word a bind group layout entry carries in the trace's aux list. */
function layoutKind(entry: unknown): number {
	const item = entry as {
		buffer?: unknown;
		texture?: unknown;
		sampler?: unknown;
		storageTexture?: unknown;
	};
	if (item?.buffer !== undefined) return 0;
	if (item?.texture !== undefined) return 1;
	if (item?.sampler !== undefined) return 2;
	if (item?.storageTexture !== undefined) return 3;
	return 4;
}

/** Copies a writeBuffer payload into the transfer buffer. */
function writeBufferBytes(args: ArrayLike<unknown>, out: Uint8Array): number {
	const data = bytesOf(args[2]);
	const start = Math.max(0, Number(args[3] ?? 0));
	const size =
		args[4] === undefined || args[4] === null
			? Math.max(0, data.byteLength - start)
			: Math.max(0, Number(args[4]));
	const end = Math.min(data.byteLength, start + size);
	const length = Math.max(0, end - start);
	if (length > out.length)
		throw new Error(`writeBuffer payload ${length} exceeds the transfer buffer`);
	out.set(data.subarray(start, end), 0);
	return length;
}

/** Copies a writeTexture payload into the transfer buffer, using its layout. */
function writeTextureBytes(args: ArrayLike<unknown>, out: Uint8Array): number {
	const data = bytesOf(args[1]);
	const layout = args[2] as { offset?: number; bytesPerRow?: number; rowsPerImage?: number };
	const size = args[3] as { width?: number; height?: number; depthOrArrayLayers?: number };
	const offset = Math.max(0, Number(layout?.offset ?? 0));
	const bytesPerRow = Math.max(0, Number(layout?.bytesPerRow ?? 0));
	const height = Math.max(0, Number(size?.height ?? 0));
	const rowsPerImage = Number(layout?.rowsPerImage ?? 0) || height;
	const depth = Math.max(1, Number(size?.depthOrArrayLayers ?? 1));
	const length = Math.min(
		data.byteLength - offset,
		bytesPerRow > 0 ? bytesPerRow * rowsPerImage * depth : 0,
	);
	if (length <= 0) return 0;
	if (length > out.length)
		throw new Error(`writeTexture payload ${length} exceeds the transfer buffer`);
	out.set(data.subarray(offset, offset + length), 0);
	return length;
}

/** What one packed call carries beside its field payload. */
interface Derived {
	handleCount: number;
	auxCount: number;
	dataBytes: number;
}

/** The stats one bridge device keeps. */
export interface BridgeStats {
	calls: number;
	callsByOp: Map<number, number>;
	fields: number;
	payloadBytes: number;
	handleWords: number;
	dataBytes: number;
	/** Time spent inside the host callbacks, measured by the host, in nanoseconds. */
	nativeNs: number;
	/** Bytes of CPU-side buffer memory the mock device has allocated. */
	bufferBytes: number;
}

/** The device the engine's replay drives, and the state a host measurement reads. */
export interface BridgeDevice {
	device: GPUDevice;
	stats: BridgeStats;
	/** True until the host's setup phase ends. */
	setSetup(setup: boolean): void;
	resetStats(): void;
	/** Restarts the per-frame id pool, so the host replaces last frame's objects. */
	resetFrameIds(): void;
}

/**
 * Builds the bridge device. `bridge` is the host; when it is absent the device still answers every
 * call, so the same bundle can run in Node for a structural check with no GPU work.
 */
export function createBridgeDevice(bridge: NativeBridge): BridgeDevice {
	const ids = new Ids();
	const packed = new Uint32Array(PACKED_WORDS);
	const packer: Packer = createPacker(packed);
	const handles = new Uint32Array(HANDLE_WORDS);
	const aux = new Uint32Array(AUX_WORDS);
	const data = new Uint8Array(DATA_BYTES);
	const transferred: Transferred = {
		packed,
		handles,
		handleCount: 0,
		aux,
		auxCount: 0,
		data,
		dataBytes: 0,
	};
	let setup = true;
	let frameNext = FRAME_ID_BASE;
	const stats: BridgeStats = {
		calls: 0,
		callsByOp: new Map(),
		fields: 0,
		payloadBytes: 0,
		handleWords: 0,
		dataBytes: 0,
		nativeNs: 0,
		bufferBytes: 0,
	};

	/** Writes the handle list, the layout kinds and the upload bytes for one op. */
	const derive = (op: number, args: ArrayLike<unknown>, resultId: number): Derived => {
		let h = 0;
		let a = 0;
		let dataBytes = 0;
		const add = (value: number): void => {
			handles[h++] = value >>> 0;
		};
		const id = (object: unknown): number => ids.of(object);
		switch (op) {
			case NATIVE_OPS.createBuffer:
			case NATIVE_OPS.createTexture:
			case NATIVE_OPS.createSampler:
				add(resultId);
				break;
			case NATIVE_OPS.createBindGroup: {
				add(resultId);
				const descriptor = args[0] as {
					layout?: unknown;
					entries?: { resource?: { buffer?: unknown } & Record<string, unknown> }[];
				};
				add(id(descriptor?.layout));
				for (const entry of descriptor?.entries ?? []) {
					const resource = entry.resource as { buffer?: unknown } | undefined;
					add(id(resource?.buffer !== undefined ? resource.buffer : resource));
				}
				break;
			}
			case NATIVE_OPS.createBindGroupLayout: {
				add(resultId);
				const descriptor = args[0] as { entries?: unknown[] };
				for (const entry of descriptor?.entries ?? []) aux[a++] = layoutKind(entry);
				break;
			}
			case NATIVE_OPS.createPipelineLayout: {
				add(resultId);
				const descriptor = args[0] as { bindGroupLayouts?: unknown[] };
				for (const layout of descriptor?.bindGroupLayouts ?? []) add(id(layout));
				break;
			}
			case NATIVE_OPS.createShaderModule:
				add(resultId);
				break;
			case NATIVE_OPS.createRenderPipeline:
			case NATIVE_OPS.createRenderPipelineAsync: {
				add(resultId);
				const descriptor = args[0] as {
					layout?: unknown;
					vertex?: { module?: unknown };
					fragment?: { module?: unknown };
				};
				add(id(descriptor?.layout));
				add(id(descriptor?.vertex?.module));
				add(descriptor?.fragment === undefined ? 0 : id(descriptor.fragment.module));
				break;
			}
			case NATIVE_OPS.createComputePipeline:
			case NATIVE_OPS.createComputePipelineAsync: {
				add(resultId);
				const descriptor = args[0] as { layout?: unknown; compute?: { module?: unknown } };
				add(id(descriptor?.layout));
				add(id(descriptor?.compute?.module));
				break;
			}
			case NATIVE_OPS.createCommandEncoder:
				add(resultId);
				break;
			case NATIVE_OPS.deviceDestroy:
			case NATIVE_OPS.onSubmittedWorkDone:
			case NATIVE_OPS.finish:
			case NATIVE_OPS.endRenderPass:
			case NATIVE_OPS.endComputePass:
				break;
			case NATIVE_OPS.queueSubmit: {
				for (const commandBuffer of (args[0] as unknown[]) ?? []) add(id(commandBuffer));
				break;
			}
			case NATIVE_OPS.writeBuffer:
				add(id(args[0]));
				dataBytes = writeBufferBytes(args, data);
				break;
			case NATIVE_OPS.writeTexture:
				add(id((args[0] as { texture?: unknown })?.texture));
				dataBytes = writeTextureBytes(args, data);
				break;
			case NATIVE_OPS.copyExternalImageToTexture:
				add(id((args[1] as { texture?: unknown })?.texture));
				break;
			case NATIVE_OPS.beginRenderPass: {
				const descriptor = args[0] as {
					colorAttachments?: {
						view?: unknown;
						resolveTarget?: unknown;
					}[];
					depthStencilAttachment?: { view?: unknown };
				};
				for (const attachment of descriptor?.colorAttachments ?? []) {
					add(id(attachment?.view));
					add(attachment?.resolveTarget === undefined ? 0 : id(attachment.resolveTarget));
				}
				add(
					descriptor?.depthStencilAttachment === undefined
						? 0
						: id(descriptor.depthStencilAttachment.view),
				);
				add(0); // timestamp query set, which this workload creates none of
				add(0); // occlusion query set
				break;
			}
			case NATIVE_OPS.beginComputePass:
				add(0); // timestamp query set
				break;
			case NATIVE_OPS.copyBufferToBuffer:
				add(id(args[0]));
				add(id(args[2]));
				break;
			case NATIVE_OPS.copyTextureToBuffer:
				add(id((args[0] as { texture?: unknown })?.texture));
				add(id((args[1] as { buffer?: unknown })?.buffer));
				break;
			case NATIVE_OPS.copyTextureToTexture:
				add(id((args[0] as { texture?: unknown })?.texture));
				add(id((args[1] as { texture?: unknown })?.texture));
				break;
			case NATIVE_OPS.copyBufferToTexture:
				add(id((args[0] as { buffer?: unknown })?.buffer));
				add(id((args[1] as { texture?: unknown })?.texture));
				break;
			case NATIVE_OPS.clearBuffer:
				add(id(args[0]));
				break;
			case NATIVE_OPS.setPipeline:
			case NATIVE_OPS.computeSetPipeline:
				add(id(args[0]));
				break;
			case NATIVE_OPS.setBindGroup:
			case NATIVE_OPS.computeSetBindGroup:
				add(id(args[1]));
				break;
			case NATIVE_OPS.setVertexBuffer:
				add(id(args[1]));
				break;
			case NATIVE_OPS.setIndexBuffer:
				add(id(args[0]));
				break;
			case NATIVE_OPS.drawIndexedIndirect:
				add(id(args[0]));
				break;
			case NATIVE_OPS.executeBundles: {
				for (const bundle of (args[0] as unknown[]) ?? []) add(id(bundle));
				break;
			}
			case NATIVE_OPS.setViewport:
			case NATIVE_OPS.setScissorRect:
			case NATIVE_OPS.draw:
			case NATIVE_OPS.drawIndexed:
			case NATIVE_OPS.dispatchWorkgroups:
				break;
			default:
				throw new Error(`no handle rule for op ${op}`);
		}
		return { handleCount: h, auxCount: a, dataBytes };
	};

	/** Packs a call, derives its resource ids and hands it to the host. */
	const emit = (op: number, args: ArrayLike<unknown>, resultId = 0): void => {
		packer.pack(op, args);
		const derived = derive(op, args, resultId);
		transferred.handleCount = derived.handleCount;
		transferred.auxCount = derived.auxCount;
		transferred.dataBytes = derived.dataBytes;
		stats.calls++;
		stats.callsByOp.set(op, (stats.callsByOp.get(op) ?? 0) + 1);
		stats.fields += packer.fields;
		stats.payloadBytes += ((packed[1] as number) + 2) * 4;
		stats.handleWords += derived.handleCount;
		stats.dataBytes += derived.dataBytes;
		if (!bridge.present()) return;
		stats.nativeNs += setup ? bridge.setupCall(transferred) : bridge.frameCall(transferred);
	};

	const makeBuffer = (descriptor: {
		size: number;
		usage: number;
		label?: string;
		mappedAtCreation?: boolean;
	}): Record<string, unknown> => {
		const id = ids.allocate();
		emit(NATIVE_OPS.createBuffer, [descriptor], id);
		const memory = new ArrayBuffer(descriptor.size);
		stats.bufferBytes += descriptor.size;
		let mapped = descriptor.mappedAtCreation === true;
		const buffer: Record<string, unknown> = {
			size: descriptor.size,
			usage: descriptor.usage,
			label: descriptor.label,
			destroy() {},
			mapAsync() {
				mapped = true;
				return Promise.resolve();
			},
			getMappedRange: () => memory,
			unmap() {
				mapped = false;
			},
			__mapped: () => mapped,
		};
		ids.tag(buffer, id);
		return buffer;
	};

	const makeTexture = (descriptor: {
		size: number[];
		format: string;
		sampleCount?: number;
		mipLevelCount?: number;
		usage?: number;
		label?: string;
		dimension?: string;
	}): Record<string, unknown> => {
		// The engine can create a texture as a render target and then bind it in a group, which
		// WebGPU refuses unless the creation declared texture binding. The captured trace repaired
		// the one texture this happens to; the live bridge declares it for every texture.
		const patched = { ...descriptor, usage: ((descriptor.usage ?? 0) | 4) >>> 0 };
		const id = ids.allocate();
		emit(NATIVE_OPS.createTexture, [patched], id);
		descriptor = patched;
		const width = descriptor.size[0] as number;
		const height = descriptor.size[1] as number;
		const sampleCount = descriptor.sampleCount ?? 1;
		const texture: Record<string, unknown> = {
			width,
			height,
			depthOrArrayLayers: descriptor.size[2] ?? 1,
			format: descriptor.format,
			sampleCount,
			mipLevelCount: descriptor.mipLevelCount ?? 1,
			usage: descriptor.usage ?? 0,
			label: descriptor.label,
			destroy() {},
			createView(options?: { format?: string; dimension?: string; label?: string }) {
				const view: Record<string, unknown> = {
					__view: true,
					width,
					height,
					format: options?.format ?? descriptor.format,
					sampleCount,
					dimension: options?.dimension ?? '2d',
					label: options?.label ?? descriptor.label,
				};
				// A view names the texture it reads, so a bind group or pass slot resolves to the
				// texture the decoder creates rather than to a separate view object.
				ids.tag(view, id);
				return view;
			},
		};
		ids.tag(texture, id);
		return texture;
	};

	const makeSampler = (descriptor?: { label?: string }): Record<string, unknown> => {
		const id = ids.allocate();
		emit(NATIVE_OPS.createSampler, [descriptor], id);
		const sampler: Record<string, unknown> = { label: descriptor?.label };
		ids.tag(sampler, id);
		return sampler;
	};

	const makeBindGroup = (descriptor: { label?: string }): Record<string, unknown> => {
		const id = setup ? ids.allocate() : frameNext++;
		emit(NATIVE_OPS.createBindGroup, [descriptor], id);
		const group: Record<string, unknown> = { label: descriptor?.label };
		ids.tag(group, id);
		return group;
	};

	const makeBindGroupLayout = (descriptor: unknown): Record<string, unknown> => {
		const id = ids.allocate();
		emit(NATIVE_OPS.createBindGroupLayout, [descriptor], id);
		const layout: Record<string, unknown> = {};
		ids.tag(layout, id);
		return layout;
	};

	const makePipelineLayout = (descriptor: unknown): Record<string, unknown> => {
		const id = ids.allocate();
		emit(NATIVE_OPS.createPipelineLayout, [descriptor], id);
		const layout: Record<string, unknown> = {};
		ids.tag(layout, id);
		return layout;
	};

	const makeShaderModule = (descriptor: unknown): Record<string, unknown> => {
		const id = ids.allocate();
		emit(NATIVE_OPS.createShaderModule, [descriptor], id);
		const module: Record<string, unknown> = {};
		ids.tag(module, id);
		return module;
	};

	const makePipeline = (descriptor: { label?: string }): Record<string, unknown> => {
		const pipeline: Record<string, unknown> = {
			label: descriptor?.label,
			getBindGroupLayout: () => ({}),
		};
		return pipeline;
	};

	const makeRenderPipeline = (descriptor: { label?: string }): Record<string, unknown> => {
		const id = ids.allocate();
		emit(NATIVE_OPS.createRenderPipeline, [descriptor], id);
		const pipeline = makePipeline(descriptor);
		ids.tag(pipeline, id);
		return pipeline;
	};

	const makeRenderPipelineAsync = (descriptor: { label?: string }): Promise<unknown> => {
		const id = ids.allocate();
		emit(NATIVE_OPS.createRenderPipelineAsync, [descriptor], id);
		const pipeline = makePipeline(descriptor);
		ids.tag(pipeline, id);
		return Promise.resolve(pipeline);
	};

	const makeComputePipeline = (descriptor?: { label?: string }): Record<string, unknown> => {
		const id = ids.allocate();
		emit(NATIVE_OPS.createComputePipeline, [descriptor], id);
		const pipeline = makePipeline(descriptor ?? {});
		ids.tag(pipeline, id);
		return pipeline;
	};

	const makeComputePipelineAsync = (descriptor?: { label?: string }): Promise<unknown> => {
		const id = ids.allocate();
		emit(NATIVE_OPS.createComputePipelineAsync, [descriptor], id);
		const pipeline = makePipeline(descriptor ?? {});
		ids.tag(pipeline, id);
		return Promise.resolve(pipeline);
	};

	const commandBuffer = (): Record<string, unknown> => ({ __commandBuffer: true });

	const renderPass: Record<string, unknown> = {
		setPipeline(pipeline: unknown) {
			emit(NATIVE_OPS.setPipeline, [pipeline]);
		},
		setBindGroup(index: number, group: unknown, offsets: unknown, start?: number, count?: number) {
			emit(NATIVE_OPS.setBindGroup, [index, group, offsets, start, count]);
		},
		setVertexBuffer(slot: number, buffer: unknown, offset: number, size?: number) {
			emit(NATIVE_OPS.setVertexBuffer, [slot, buffer, offset, size]);
		},
		setIndexBuffer(buffer: unknown, format: string, offset: number, size?: number) {
			emit(NATIVE_OPS.setIndexBuffer, [buffer, format, offset, size]);
		},
		setViewport(
			x: number,
			y: number,
			width: number,
			height: number,
			minDepth: number,
			maxDepth: number,
		) {
			emit(NATIVE_OPS.setViewport, [x, y, width, height, minDepth, maxDepth]);
		},
		setScissorRect(x: number, y: number, width: number, height: number) {
			emit(NATIVE_OPS.setScissorRect, [x, y, width, height]);
		},
		draw(vertexCount: number, instanceCount: number, firstVertex: number, firstInstance: number) {
			emit(NATIVE_OPS.draw, [vertexCount, instanceCount, firstVertex, firstInstance]);
		},
		drawIndexed(
			indexCount: number,
			instanceCount: number,
			firstIndex: number,
			baseVertex: number,
			firstInstance: number,
		) {
			emit(NATIVE_OPS.drawIndexed, [
				indexCount,
				instanceCount,
				firstIndex,
				baseVertex,
				firstInstance,
			]);
		},
		drawIndexedIndirect(buffer: unknown, offset: number) {
			emit(NATIVE_OPS.drawIndexedIndirect, [buffer, offset]);
		},
		executeBundles(bundles: unknown[]) {
			emit(NATIVE_OPS.executeBundles, [bundles]);
		},
		end() {
			emit(NATIVE_OPS.endRenderPass, []);
		},
	};

	const computePass: Record<string, unknown> = {
		setPipeline(pipeline: unknown) {
			emit(NATIVE_OPS.computeSetPipeline, [pipeline]);
		},
		setBindGroup(index: number, group: unknown, offsets: unknown, start?: number, count?: number) {
			emit(NATIVE_OPS.computeSetBindGroup, [index, group, offsets, start, count]);
		},
		dispatchWorkgroups(x: number, y: number, z: number) {
			emit(NATIVE_OPS.dispatchWorkgroups, [x, y, z]);
		},
		end() {
			emit(NATIVE_OPS.endComputePass, []);
		},
	};

	/** A fresh command encoder object, so a host-visible id never overwrites an earlier one. */
	const makeEncoderObject = (): Record<string, unknown> => ({
		beginRenderPass(descriptor: unknown) {
			emit(NATIVE_OPS.beginRenderPass, [descriptor]);
			return renderPass;
		},
		beginComputePass(descriptor: unknown) {
			emit(NATIVE_OPS.beginComputePass, [descriptor]);
			return computePass;
		},
		copyBufferToBuffer(
			source: unknown,
			sourceOffset: number,
			destination: unknown,
			destinationOffset: number,
			size: number,
		) {
			emit(NATIVE_OPS.copyBufferToBuffer, [
				source,
				sourceOffset,
				destination,
				destinationOffset,
				size,
			]);
		},
		copyTextureToBuffer(source: unknown, destination: unknown, size: unknown) {
			emit(NATIVE_OPS.copyTextureToBuffer, [source, destination, size]);
		},
		copyTextureToTexture(source: unknown, destination: unknown, size: unknown) {
			emit(NATIVE_OPS.copyTextureToTexture, [source, destination, size]);
		},
		copyBufferToTexture(source: unknown, destination: unknown, size: unknown) {
			emit(NATIVE_OPS.copyBufferToTexture, [source, destination, size]);
		},
		clearBuffer(buffer: unknown, offset: number, size: number) {
			emit(NATIVE_OPS.clearBuffer, [buffer, offset, size]);
		},
		finish() {
			// The end of the draw list names no handle: the command buffer takes its id when the
			// queue submit names it, as the captured trace does.
			emit(NATIVE_OPS.finish, []);
			return commandBuffer();
		},
	});

	const makeEncoder = (): Record<string, unknown> => {
		const id = setup ? ids.allocate() : frameNext++;
		emit(NATIVE_OPS.createCommandEncoder, [], id);
		const created = makeEncoderObject();
		ids.tag(created, id);
		return created;
	};

	const queue: Record<string, unknown> = {
		submit(commandBuffers: unknown[]) {
			// A command buffer takes an id the first time a submit names it.
			for (const buffer of commandBuffers ?? []) {
				if (ids.of(buffer) === 0 && buffer !== null && typeof buffer === 'object')
					ids.tag(buffer as object, frameNext++);
			}
			emit(NATIVE_OPS.queueSubmit, [commandBuffers]);
		},
		writeBuffer(
			buffer: unknown,
			offset: number,
			data: ArrayBufferLike | ArrayBufferView,
			dataOffset: number,
			size?: number,
		) {
			emit(NATIVE_OPS.writeBuffer, [buffer, offset, data, dataOffset, size]);
		},
		writeTexture(destination: unknown, data: ArrayBufferLike, layout: unknown, size: unknown) {
			emit(NATIVE_OPS.writeTexture, [destination, data, layout, size]);
		},
		copyExternalImageToTexture(source: unknown, destination: unknown, size: unknown) {
			emit(NATIVE_OPS.copyExternalImageToTexture, [source, destination, size]);
		},
		onSubmittedWorkDone() {
			emit(NATIVE_OPS.onSubmittedWorkDone, []);
			return Promise.resolve();
		},
	};

	const device: Record<string, unknown> = {
		createBuffer: makeBuffer,
		createTexture: makeTexture,
		createSampler: makeSampler,
		createBindGroup: makeBindGroup,
		createBindGroupLayout: makeBindGroupLayout,
		createPipelineLayout: makePipelineLayout,
		createShaderModule: makeShaderModule,
		createRenderPipeline: makeRenderPipeline,
		createRenderPipelineAsync: makeRenderPipelineAsync,
		createComputePipeline: makeComputePipeline,
		createComputePipelineAsync: makeComputePipelineAsync,
		createCommandEncoder: makeEncoder,
		queue,
		destroy() {
			emit(NATIVE_OPS.deviceDestroy, []);
		},
	};

	return {
		device: device as unknown as GPUDevice,
		stats,
		setSetup(value: boolean) {
			setup = value;
		},
		resetStats() {
			stats.calls = 0;
			stats.callsByOp.clear();
			stats.fields = 0;
			stats.payloadBytes = 0;
			stats.handleWords = 0;
			stats.dataBytes = 0;
			stats.nativeNs = 0;
		},
		resetFrameIds() {
			frameNext = FRAME_ID_BASE;
		},
	};
}
