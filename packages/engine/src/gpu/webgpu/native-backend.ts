// The native WebGPU backend: the same scene backend as the web one, with Rust replaying the draw
// list through the native host's replay session. Pipelines, generators and images stay here, and
// the session calls back into them for the commands that it leaves to the host.

import { messageOf } from '../../errors/message';
import * as G from '../../generated/gpu';
import type { DeviceShaders, FirstUseShaders } from '../../generated/shaders';
import { appEnds, leaveUnheard } from '../../host/services/app-end.native';
import type {
	NativeGpuReplayHooks,
	NativeGpuReplaySession,
	NativeGpuReplayStats,
} from '../../host/types';
import { GpuLostError } from '../../render/loss';
import type { ImageTable } from '../../shared/images';
import {
	CLOUD_FIELD_WORD,
	CLOUD_STEPS_WORD,
	LAYER_WORD,
	LIGHT_BUFFER_WORD,
} from '../environment-words';
import { variantFor } from '../variants';
import { WebGPUBackend } from './backend';
import { type FrameTimer, NativeReplayTimer } from './gpu-timer';
import type { Generators } from './probes';

/** The draw-list image format codes for uploads: RGBA8 and BGRA8 pixels. */
const IMAGE_FORMAT_RGBA8 = 2;
const IMAGE_FORMAT_BGRA8 = 3;

/**
 * The native replay session's command for releasing a texture's generator state. The session sends
 * it before it drops a texture, so the generators can free what they kept for that texture.
 */
const OP_RELEASE_GENERATOR_TEXTURE = 60;

/**
 * The context that the host hook unwraps: the page covers the native canvas context with a
 * TypeScript wrapper that exposes the host context as `nativeContext`.
 */
function replayCanvasContext(context: GPUCanvasContext | undefined): GPUCanvasContext | null {
	if (!context) return null;
	const native = (context as unknown as { nativeContext?: unknown }).nativeContext;
	return (native ?? context) as GPUCanvasContext;
}

/** The decoded pixels of an image that the native host holds, as `UploadImage` reads them. */
interface DecodedImage {
	readonly width?: number;
	readonly height?: number;
	readonly format?: string;
	readonly data?: ArrayBufferView;
}

export class NativeWebGPUBackend extends WebGPUBackend {
	private readonly session: NativeGpuReplaySession;
	private readonly control: ArrayBufferLike;
	/** The wrapper objects of the session's textures, by draw-list id, so generators see one object. */
	private readonly textureWrappers = new Map<number, GPUTexture>();
	private readonly textureTokens = new Map<number, number>();
	private sessionBufferBytes = 0;
	private sessionTextureBytes = 0;
	private destroyed = false;
	private readonly stats: NativeGpuReplayStats = {
		uploadBytes: 0,
		drawCalls: 0,
		dispatches: 0,
		pipelines: 0,
		objects: 0,
		skippedDraws: 0,
		triangles: 0,
		instances: 0,
		submits: 0,
		bufferBytes: 0,
		textureBytes: 0,
	};
	/** Tells the session to drop a cached image when its id takes a new image. */
	private readonly forgetImage = (id: number): void => {
		if (!this.destroyed) this.session.clearImage(id);
	};

	constructor(
		device: GPUDevice,
		context: GPUCanvasContext | undefined,
		canvasFormat: GPUTextureFormat,
		shaders: DeviceShaders,
		images: ImageTable | undefined,
		control: ArrayBufferLike,
		replay: NativeGpuReplayHooks,
	) {
		super(device, context, canvasFormat, shaders, undefined, images);
		this.control = control;
		this.session = replay.create(device, replayCanvasContext(context), canvasFormat);
		this.session.setCallbacks({
			pipeline: (op, operands) => {
				this.pipelineCommand(op, operands);
				return true;
			},
			generator: (op, operands) => {
				this.generatorCommand(op, operands);
				return true;
			},
			generatorSetup: (op, operands) => this.generatorSetup(op, operands),
			imageResolver: (id) => this.registerImage(id),
			imageRelease: (id) => this.images.release(id),
			layoutResolver: (id) => this.registerLayout(id),
		});
		this.images.onSet = this.forgetImage;
	}

	override createTimer(metrics: ArrayBufferLike | undefined): FrameTimer | undefined {
		return metrics
			? NativeReplayTimer.create(this.device, this.session, metrics, this.gpuMemory)
			: undefined;
	}

	/**
	 * The native GPU library translates a shader on the thread that asks, and one frame can need many.
	 * A player who leaves during such a frame would wait for all of them before the game hears of it.
	 * So a pipeline that comes after the leave waits, as one does whose shader has not arrived. It
	 * builds once the game has heard, when a capture for a save needs it.
	 */
	protected override templateReady(template: number, permutation: number): boolean {
		return !leaveUnheard() && super.templateReady(template, permutation);
	}

	/** As for a render pipeline, a compute pipeline waits while the game has yet to hear of a leave. */
	protected override computeReady(template: number, permutation: number): boolean {
		return !leaveUnheard() && super.computeReady(template, permutation);
	}

	/** Prepares nothing more once the player has left: a save builds what it needs itself. */
	override precompile(features: readonly string[], module: FirstUseShaders): void {
		if (!appEnds()) super.precompile(features, module);
	}

	/** Builds the pipeline that a replayed create command names and mirrors its slot. */
	protected override createPipeline(
		op: number,
		words: Uint32Array,
		a: number,
		background: boolean,
	): void {
		super.createPipeline(op, words, a, background);
		const id = words[a] as number;
		if (op === G.OP_CREATE_COMPUTE_PIPELINE)
			this.session.setComputePipeline(id, this.computePipelines[id] ?? null);
		else
			this.session.setRenderPipeline(
				id,
				this.renderPipelines[id] ?? null,
				this.lineLists[id] === true,
			);
	}

	protected override pipelineSlotChanged(
		render: boolean,
		id: number,
		pipeline: GPURenderPipeline | GPUComputePipeline,
	): void {
		if (render)
			this.session.setRenderPipeline(
				id,
				pipeline as GPURenderPipeline,
				this.lineLists[id] === true,
			);
		else this.session.setComputePipeline(id, pipeline as GPUComputePipeline);
	}

	protected override destroyPipeline(id: number): void {
		super.destroyPipeline(id);
		this.session.clearRenderPipeline(id);
		this.session.clearComputePipeline(id);
	}

	/** Replays a draw list through the native session and copies its figures into the backend. */
	override replay(
		words: Uint32Array,
		_floats: Float32Array,
		start: number,
		end: number,
		memory: ArrayBufferLike,
		draws = true,
	): void {
		try {
			if (this.buildFailure !== undefined)
				throw new Error(`a pipeline failed to build: ${this.buildFailure.reason}`);
			const target = this.canvasTarget;
			const capture = target !== undefined;
			if (target) this.session.setCaptureTarget(target);
			try {
				this.session.execute(words, start, end, memory, this.control, draws, capture);
			} finally {
				if (target) this.session.clearCaptureTarget();
			}
		} catch (error) {
			const lost = this.lossState.lost;
			if (lost !== undefined) throw new GpuLostError(lost);
			throw error;
		} finally {
			this.timer?.afterSubmit();
			this.syncStats();
		}
	}

	override resetCounts(): void {
		super.resetCounts();
		this.session.resetStats();
	}

	override destroy(): void {
		if (!this.destroyed) {
			this.destroyed = true;
			for (const texture of this.textureWrappers.values())
				this.generators?.release(texture, this.gpuMemory);
			this.textureWrappers.clear();
			this.textureTokens.clear();
			this.mipChains.length = 0;
			this.probeFaces.length = 0;
			if (this.images.onSet === this.forgetImage) this.images.onSet = undefined;
			const timer = this.timer instanceof NativeReplayTimer ? this.timer : undefined;
			this.timer?.destroy();
			this.session.destroy();
			timer?.releaseMemory();
			if (this.sessionBufferBytes !== 0) {
				this.gpuMemory.addBuffers(-this.sessionBufferBytes);
				this.sessionBufferBytes = 0;
			}
			if (this.sessionTextureBytes !== 0) {
				this.gpuMemory.addTextures(-this.sessionTextureBytes);
				this.sessionTextureBytes = 0;
			}
		}
		super.destroy();
	}

	/** Copies the session's counters and live memory totals into the backend's figures. */
	private syncStats(): void {
		const stats = this.stats;
		this.session.statsInto(stats);
		const counts = this.counts;
		counts.uploadBytes = stats.uploadBytes;
		counts.drawCalls = stats.drawCalls;
		counts.dispatches = stats.dispatches;
		counts.objects = stats.objects;
		counts.skippedDraws = stats.skippedDraws;
		counts.triangles = stats.triangles;
		counts.instances = stats.instances;
		// The pipeline count stays the table's own, which includes the pipelines built ahead of
		// the replay section.
		const buffers = stats.bufferBytes - this.sessionBufferBytes;
		const textures = stats.textureBytes - this.sessionTextureBytes;
		if (buffers !== 0) this.gpuMemory.addBuffers(buffers);
		if (textures !== 0) this.gpuMemory.addTextures(textures);
		this.sessionBufferBytes = stats.bufferBytes;
		this.sessionTextureBytes = stats.textureBytes;
	}

	/** Carries out a pipeline command that the session calls back for. */
	private pipelineCommand(op: number, operands: readonly number[]): void {
		if (op === G.OP_DESTROY_PIPELINE) {
			this.destroyPipeline(operands[0] as number);
			return;
		}
		const length = operands.length;
		const words = new Uint32Array(length + 1);
		words[0] = ((length + 1) << 8) | op;
		for (let index = 0; index < length; index++) words[index + 1] = operands[index] as number;
		this.listing.add(op, words, 1);
		this.createPipeline(op, words, 1, false);
	}

	/**
	 * Registers the pipelines and resources of a generator the first time the session runs it.
	 * Returns false when the generator has no native body, so the session keeps it on the
	 * generator callback path.
	 */
	private generatorSetup(op: number, operands: readonly number[]): boolean {
		switch (op) {
			case G.OP_GENERATE_MIPMAPS: {
				const texture = this.cachedTexture(operands[0] as number);
				// A missing mip shader leaves the levels as they are, as the TypeScript body does.
				this.session.setGeneratorPipeline(
					0,
					texture.format,
					this.mipPipeline(texture.format) ?? null,
				);
				return true;
			}
			case G.OP_COPY_INTO_IMAGE: {
				const dest = this.cachedTexture(operands[2] as number);
				const pipeline = this.scalePipeline(dest.format);
				if (!pipeline) return false;
				this.session.setGeneratorPipeline(1, dest.format, pipeline);
				// The copy also builds the destination's mip levels when its shader exists.
				this.session.setGeneratorPipeline(0, dest.format, this.mipPipeline(dest.format) ?? null);
				return true;
			}
			case G.OP_SKY_MAP_STEP: {
				const targetId = operands[0] as number;
				const code = this.images.generatorCodeFor<Generators>(operands[1] as number).environment;
				this.generators = code;
				if (!code.nativeSky) return false;
				const panoramaId = operands[3] as number;
				const layerId = operands[LAYER_WORD] as number;
				const cloudSteps = operands[CLOUD_STEPS_WORD] as number;
				const noiseId = cloudSteps > 0 ? (operands[CLOUD_FIELD_WORD] as number) : 0;
				const capture = operands[LIGHT_BUFFER_WORD] as number;
				const lightId = capture !== 0 && this.canvasTarget === undefined ? capture : 0;
				const layer =
					layerId === 0
						? undefined
						: variantFor(this.images.shaders.get(layerId)?.variants ?? {}, 0, 'wgsl');
				const result = code.nativeSky(this.device, this.cachedTexture(targetId), {
					panoramaId,
					noiseId,
					layerId,
					lightId,
					cloudSteps,
					panorama: panoramaId === 0 ? undefined : this.cachedTexture(panoramaId),
					noise: noiseId === 0 ? undefined : this.cachedTexture(noiseId),
					layer,
					capture: lightId !== 0 && layer !== undefined && layerId !== 0,
				});
				if (result.created) {
					this.gpuMemory.addTextures(result.textureBytes);
					this.gpuMemory.addBuffers(result.bufferBytes);
				}
				this.session.setSkyMap(targetId, result.resources);
				return true;
			}
			case G.OP_PROBE_FILTER: {
				const code = this.images.generatorCodeFor<Generators>(operands[3] as number).probes;
				if (!code.native) return false;
				const probes = this.cachedTexture(operands[0] as number);
				const chain = this.cachedTexture(operands[1] as number);
				for (let face = 0; face < 6; face++)
					this.probeFaces[face] = this.cachedTexture(operands[4 + face] as number);
				const draws = code.native(
					this.device,
					probes,
					chain,
					operands[2] as number,
					this.probeFaces,
					this.gpuMemory,
				);
				this.session.setProbeFilter(draws);
				return true;
			}
			default:
				return false;
		}
	}

	/** Carries out a generator command that the session calls back for. */
	private generatorCommand(op: number, operands: readonly number[]): void {
		switch (op) {
			case G.OP_GENERATE_MIPMAPS: {
				const id = operands[0] as number;
				this.generateMipmapsOn(
					this.session.encoder(),
					id,
					this.cachedTexture(id),
					operands[1] as number,
				);
				return;
			}
			case G.OP_GENERATE_TEXTURE:
			case G.OP_SKY_MAP_STEP:
				this.generateTextureCommand(op, operands);
				return;
			case G.OP_PROBE_FILTER:
				this.filterProbeCommand(operands);
				return;
			case G.OP_COPY_INTO_IMAGE: {
				const sourceId = operands[0] as number;
				const destId = operands[2] as number;
				this.copyIntoImageOn(
					this.session.encoder(),
					this.cachedTexture(sourceId),
					destId,
					this.cachedTexture(destId),
					operands[1] as number,
					operands[3] as number,
					operands[4] as number,
					operands[5] as number,
				);
				return;
			}
			case OP_RELEASE_GENERATOR_TEXTURE:
				this.releaseGeneratorTexture(operands[0] as number);
				return;
			default:
				throw new Error(`unknown native replay generator command ${op}`);
		}
	}

	private generateTextureCommand(op: number, operands: readonly number[]): void {
		const words = new Uint32Array(operands.length + 1);
		words[0] = ((operands.length + 1) << 8) | op;
		for (let index = 0; index < operands.length; index++)
			words[index + 1] = operands[index] as number;
		const floats = new Float32Array(words.buffer);
		const texture = this.cachedTexture(operands[0] as number);
		let panorama: GPUTexture | undefined;
		let noise: GPUTexture | undefined;
		let readback: GPUBuffer | undefined;
		if (op === G.OP_SKY_MAP_STEP) {
			const panoramaId = operands[3] as number;
			panorama = panoramaId === 0 ? undefined : this.cachedTexture(panoramaId);
			const cloudSteps = operands[CLOUD_STEPS_WORD] as number;
			const field = operands[CLOUD_FIELD_WORD] as number;
			noise = cloudSteps > 0 && field !== 0 ? this.cachedTexture(field) : undefined;
			const capture = operands[LIGHT_BUFFER_WORD] as number;
			readback = capture === 0 || this.canvasTarget ? undefined : this.cachedBuffer(capture);
		}
		this.generateTextureOn(
			op,
			words,
			floats,
			1,
			this.session.encoder(),
			texture,
			panorama,
			noise,
			readback,
			this.gpuMemory,
			this.canvasTarget !== undefined,
		);
	}

	private filterProbeCommand(operands: readonly number[]): void {
		const words = new Uint32Array(operands.length + 1);
		words[0] = ((operands.length + 1) << 8) | G.OP_PROBE_FILTER;
		for (let index = 0; index < operands.length; index++)
			words[index + 1] = operands[index] as number;
		const probes = this.cachedTexture(operands[0] as number);
		const chain = this.cachedTexture(operands[1] as number);
		for (let face = 0; face < 6; face++)
			this.probeFaces[face] = this.cachedTexture(operands[4 + face] as number);
		this.filterProbeOn(
			words,
			1,
			this.session.encoder(),
			probes,
			chain,
			this.probeFaces,
			this.gpuMemory,
		);
	}

	/** Frees the generator state that a texture kept, and forgets the id's wrapper object. */
	private releaseGeneratorTexture(id: number): void {
		const texture = this.textureWrappers.get(id);
		this.textureWrappers.delete(id);
		this.textureTokens.delete(id);
		this.mipChains[id] = undefined;
		if (texture) this.generators?.release(texture, this.gpuMemory);
	}

	/** Resolves a layout that the session needs for a bind group and registers it. */
	private registerLayout(id: number): true | string {
		try {
			this.session.registerLayout(id, this.pipelines.layout(id));
			return true;
		} catch (error) {
			return messageOf(error);
		}
	}

	/** Registers the decoded pixels of an image that an upload names, once per image id. */
	private registerImage(id: number): true | string {
		const image = this.images.get(id) as unknown as DecodedImage | undefined;
		if (!image) return `draw list names image ${id}, which does not exist`;
		const { width, height, data } = image;
		if (!width || !height || !data)
			return `draw list image ${id} has no decoded pixels for the native replay`;
		const format = image.format === 'bgra8' ? IMAGE_FORMAT_BGRA8 : IMAGE_FORMAT_RGBA8;
		this.session.setImage(id, width, height, format, data);
		return true;
	}

	/** The wrapper of a texture in the session, kept so a generator sees the same object each time. */
	private cachedTexture(id: number): GPUTexture {
		const token = this.session.textureToken(id);
		let texture = token === 0 ? undefined : this.textureWrappers.get(id);
		if (!texture || this.textureTokens.get(id) !== token) {
			const found = this.session.texture(id);
			if (!found) throw new Error(`draw list names texture ${id}, which does not exist`);
			texture = found;
			this.textureWrappers.set(id, texture);
			this.textureTokens.set(id, token);
		}
		return texture;
	}

	private cachedBuffer(id: number): GPUBuffer {
		const buffer = this.session.buffer(id);
		if (!buffer) throw new Error(`draw list names buffer ${id}, which does not exist`);
		return buffer;
	}
}
