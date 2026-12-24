// Environment maps made on WebGPU (D-19), which the thread that draws loads with the first
// generator that a sketch asks for: the built-in room, a map of the scene's sky, or a panorama from
// an HDR file or from pixels that the sketch computes. Each step of environment-steps.ts draws a
// level's six faces, side by side, into an rgba8unorm texture, as shared-exponent texels packed
// into its bytes. It copies the bytes into a buffer, and from there each face's part into its face
// of the level of a shared-exponent cube texture. Every step of the room or a panorama goes into
// one command buffer, which the generator submits at once, before the frame's passes, so the map is
// whole before any frame reads it (D-66). The textures and buffers of such a map go once that work
// has run, and the pipelines stay for the next map on the device.
//
// A sky map runs in stages that the frame's own command encoder records (D-118), each a few faces
// of its draws, as `skyStages` plans them. Its filtered levels gather in a buffer, and the last
// stage of its first fill copies them all into the map. A refresh's last stage copies them into a
// cube of new levels beside the map instead, and frames draw with the old levels. Each blend step
// after it draws every level of the map a share of the way toward the new levels, and copies the
// result into the map through the strip, one level after another. The map keeps its chain, its
// buffers and its bind groups between stages and refreshes, and every stage reuses its
// descriptors, so a refresh allocates nothing of its own.

import type { ShaderVariant } from '../../generated/shaders';
import { GPUBufferUsage, GPUShaderStage, GPUTextureUsage } from '../../host/services/gpu';
import type { GeneratorSource } from '../../shared/images';
import {
	blendShare,
	blendStep,
	CAPTURE_BYTES,
	CAPTURE_FACE,
	CAPTURE_TEXELS,
	CLOUD_FIELD_WORD,
	CLOUD_STEPS_WORD,
	type CloudShaders,
	chainLevels,
	environmentSteps,
	firstBlend,
	LAYER_BYTES,
	LAYER_VALUES,
	LAYER_WORD,
	LIGHT_BUFFER_WORD,
	levelOffsets,
	SHARE_OFFSET,
	SKY_BYTES,
	SKY_FILTER,
	type SkyFilter,
	type SkyPart,
	STEP_BYTES,
	type Step,
	type StepSource,
	type StepTexture,
	skyRows,
	skyStages,
	skySteps,
} from '../environment-steps';
import type { GpuMemory } from '../memory';

/** The environment shader's render pipelines. */
type Pipeline = Step['pipeline'];

/** A generator that fills every level of every face of a cube texture on the GPU. */
export interface CubeGenerator {
	/**
	 * Builds the device's pipelines in the background, so that the map waits for no build. A map on
	 * a device that has none builds them at once.
	 */
	prepare(device: GPUDevice): Promise<void>;
	/**
	 * Fills every level of every face of a shared-exponent cube texture with `COPY_DST` usage from
	 * `source`, in one submit. A sky map's source does nothing: its stages fill it.
	 */
	run(device: GPUDevice, target: GPUTexture, source: GeneratorSource): void;
	/**
	 * Records a stage of the sky map in `target` into `encoder`, as the draw list's `SkyMapStep`
	 * command at `at` of `words` (and of `floats`, the same memory) names it, as `skyStages` plans
	 * them: the first ones draw the sky of stage 0's settings into the chain, the next ones filter
	 * the map's levels, and the last copies every level into the map. A stage past the plan is a
	 * blend's step (`blendStep`). The map's first stage makes what it keeps between stages, and
	 * counts its bytes in `memory`. A map of the physical sky reads `panorama`, a 2D texture of
	 * 16-bit floats, in place of the analytic sky's settings. A capture that draws the frame again,
	 * `replay`, skips a blend's steps, since the map holds that frame's step already.
	 */
	skyStage(
		device: GPUDevice,
		encoder: GPUCommandEncoder,
		target: GPUTexture,
		words: Uint32Array,
		floats: Float32Array,
		at: number,
		memory: GpuMemory,
		panorama: GPUTexture | undefined,
		layer: ShaderVariant<Pipeline> | undefined,
		readback: GPUBuffer | undefined,
		noise: GPUTexture | undefined,
		replay: boolean,
	): void;
	/**
	 * Frees what the sky map in `target` keeps between its stages, if it is one, and takes its
	 * bytes out of `memory`.
	 */
	release(target: GPUTexture, memory: GpuMemory): void;
	/**
	 * Describes the sky map in `target` and the resources that a stage of it needs, so that a
	 * native replay session can record the stage itself. The request names the stage's panorama,
	 * layer, light capture and cloud field, which the map binds into groups that it keeps.
	 */
	nativeSky?(device: GPUDevice, target: GPUTexture, request: NativeSkyRequest): NativeSkyMap;
}

/** The inputs of a native sky map description: the command's ids and the GPU objects they name. */
export interface NativeSkyRequest {
	readonly panoramaId: number;
	readonly noiseId: number;
	readonly layerId: number;
	readonly lightId: number;
	readonly cloudSteps: number;
	readonly panorama: GPUTexture | undefined;
	readonly noise: GPUTexture | undefined;
	readonly layer: ShaderVariant<Pipeline> | undefined;
	readonly capture: boolean;
}

/** The GPU resources that a native replay session runs a sky map's stages with. */
export interface NativeSkyResources {
	readonly panoramaId: number;
	readonly noiseId: number;
	readonly layerId: number;
	readonly lightId: number;
	readonly cloudSteps: number;
	readonly chain: GPUTexture;
	readonly fresh: GPUTexture;
	readonly staging: GPUTexture;
	readonly captureTarget: GPUTexture | undefined;
	readonly strip: GPUBuffer;
	readonly finished: GPUBuffer;
	readonly uniforms: GPUBuffer;
	readonly sky: GPUBuffer;
	readonly layerValues: GPUBuffer;
	readonly captureStep: GPUBuffer;
	readonly pipelines: {
		readonly sky: GPURenderPipeline;
		readonly panorama: GPURenderPipeline;
		readonly blend: GPURenderPipeline;
		readonly prefilter: GPURenderPipeline;
		readonly layerSky: GPURenderPipeline | undefined;
		readonly layerPanorama: GPURenderPipeline | undefined;
		readonly feedback: GPURenderPipeline | undefined;
		readonly cloudSky: GPURenderPipeline | undefined;
		readonly cloudPanorama: GPURenderPipeline | undefined;
	};
	readonly groups: {
		readonly sky: GPUBindGroup;
		readonly chain: GPUBindGroup;
		readonly blend: GPUBindGroup;
		readonly layerSky: GPUBindGroup | undefined;
		readonly layerPanorama: GPUBindGroup | undefined;
		readonly panorama: GPUBindGroup | undefined;
		readonly cloudSky: GPUBindGroup | undefined;
		readonly cloudPanorama: GPUBindGroup | undefined;
		readonly noise: GPUBindGroup | undefined;
		readonly capture: GPUBindGroup | undefined;
	};
}

/** A sky map's native resources, and the bytes that the map added on its first description. */
export interface NativeSkyMap {
	readonly resources: NativeSkyResources;
	readonly created: boolean;
	readonly textureBytes: number;
	readonly bufferBytes: number;
}

/** WebGPU aligns dynamic uniform offsets, and buffer rows of texel copies, to 256 bytes. */
const ALIGNMENT = 256;

/** The cloud tier's step count as one word, written into a step's spare value without allocating. */
const CLOUD_STEPS_SCRATCH = new Float32Array(1);

/** A blend step's share, written into its steps' values without allocating. */
const SHARE_SCRATCH = new Float32Array(1);

/**
 * What a device keeps between maps: the pipelines, the bind group layouts of the steps that read a
 * cube, of the step that reads the panorama and of the step that draws the sky, and the samplers.
 */
interface Kept {
	layouts: {
		cube: GPUBindGroupLayout;
		panorama: GPUBindGroupLayout;
		sky: GPUBindGroupLayout;
		/** A sky map's levels and its refresh's new ones, which a blend reads. */
		blend: GPUBindGroupLayout;
		/** The sky's group and the layer's values, for the builds that draw a layer. */
		layerSky: GPUBindGroupLayout;
		/** The panorama's group and the layer's values. */
		layerPanorama: GPUBindGroupLayout;
		cloudSky: GPUBindGroupLayout;
		cloudPanorama: GPUBindGroupLayout;
		cloudNoise: GPUBindGroupLayout;
	};
	pipelines: Record<Pipeline, GPURenderPipeline>;
	samplers: { cube: GPUSampler; panorama: GPUSampler; noise: GPUSampler };
	/** The layer's own pipelines, by the shader that the page sent. */
	layers: Map<ShaderVariant<Pipeline>, LayerKept>;
	/**
	 * The volumetric cloud tier's pipelines, from the modules that the page loaded for it, or
	 * none when the page's tier draws the flat layer.
	 */
	clouds?: {
		sky: GPURenderPipeline | undefined;
		panorama: GPURenderPipeline | undefined;
	};
}

/** What a page's sky layer builds on the device: its module and the pipelines that a map uses. */
interface LayerKept {
	module: GPUShaderModule;
	pipelines: Partial<Record<Pipeline, GPURenderPipeline>>;
	builds?: LayerBuilds;
}

/** The generator of environment maps, from the environment shader's WGSL build. */
export function environmentGenerator(
	shader: ShaderVariant<Pipeline>,
	skyFilter: SkyFilter = SKY_FILTER,
	cloudShaders?: CloudShaders,
): CubeGenerator {
	const wgsl = shader.wgsl;
	if (!wgsl) throw new Error('the environment shader has no WebGPU build');
	const kept = new WeakMap<GPUDevice, Kept>();
	const preparing = new WeakMap<GPUDevice, Promise<void>>();
	/** The layouts, the samplers and how to build each pipeline, at once or in the background. */
	const build = (device: GPUDevice, background: boolean): [Kept, Promise<void>] => {
		const fragment = GPUShaderStage.FRAGMENT;
		const uniforms: GPUBindGroupLayoutEntry = {
			binding: 0,
			visibility: fragment,
			buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: STEP_BYTES },
		};
		const cube: GPUBindGroupLayoutEntry = {
			binding: 1,
			visibility: fragment,
			texture: { viewDimension: 'cube' },
		};
		const cubeSampler: GPUBindGroupLayoutEntry = {
			binding: 2,
			visibility: fragment,
			sampler: {},
		};
		const layer: GPUBindGroupLayoutEntry = {
			binding: 6,
			visibility: fragment,
			buffer: { type: 'uniform', minBindingSize: LAYER_BYTES },
		};
		const panoramaTexture: GPUBindGroupLayoutEntry = {
			binding: 3,
			visibility: fragment,
			texture: {},
		};
		const panoramaSampler: GPUBindGroupLayoutEntry = {
			binding: 4,
			visibility: fragment,
			sampler: {},
		};
		const skySettings: GPUBindGroupLayoutEntry = {
			binding: 5,
			visibility: fragment,
			buffer: { type: 'uniform', minBindingSize: SKY_BYTES },
		};
		const layouts = {
			cube: device.createBindGroupLayout({
				label: 'environment',
				entries: [uniforms, cube, cubeSampler],
			}),
			panorama: device.createBindGroupLayout({
				label: 'environment panorama',
				entries: [uniforms, panoramaTexture, panoramaSampler],
			}),
			sky: device.createBindGroupLayout({
				label: 'environment sky',
				entries: [uniforms, skySettings],
			}),
			blend: device.createBindGroupLayout({
				label: 'environment blend',
				entries: [
					uniforms,
					cube,
					cubeSampler,
					{ binding: 7, visibility: fragment, texture: { viewDimension: 'cube' } },
				],
			}),
			// A layer's builds read the same values and add the layer's own: the core sky's cloud
			// settings, the share of the sun that it hides, its opacity and its clock.
			layerSky: device.createBindGroupLayout({
				label: 'environment layer sky',
				entries: [uniforms, skySettings, layer],
			}),
			layerPanorama: device.createBindGroupLayout({
				label: 'environment layer panorama',
				entries: [uniforms, panoramaTexture, panoramaSampler, layer],
			}),
		};
		const cloudLayouts = {
			cloudSky: device.createBindGroupLayout({
				label: 'environment clouds sky',
				entries: [
					uniforms,
					{
						binding: 5,
						visibility: fragment,
						buffer: { type: 'uniform', minBindingSize: SKY_BYTES },
					},
				],
			}),
			cloudPanorama: device.createBindGroupLayout({
				label: 'environment clouds panorama',
				entries: [
					uniforms,
					{ binding: 3, visibility: fragment, texture: {} },
					{ binding: 4, visibility: fragment, sampler: {} },
					{
						binding: 5,
						visibility: fragment,
						buffer: { type: 'uniform', minBindingSize: SKY_BYTES },
					},
				],
			}),
			cloudNoise: device.createBindGroupLayout({
				label: 'environment clouds noise',
				entries: [
					{ binding: 6, visibility: fragment, texture: { viewDimension: '3d' } },
					{ binding: 7, visibility: fragment, sampler: {} },
				],
			}),
		};
		const module = device.createShaderModule({ label: 'environment', code: wgsl.source });
		const pipelineLayouts = {
			cube: device.createPipelineLayout({ bindGroupLayouts: [layouts.cube] }),
			panorama: device.createPipelineLayout({ bindGroupLayouts: [layouts.panorama] }),
			sky: device.createPipelineLayout({ bindGroupLayouts: [layouts.sky] }),
			blend: device.createPipelineLayout({ bindGroupLayouts: [layouts.blend] }),
		};
		const layoutOf = (name: Pipeline) =>
			name === 'panorama' || name === 'sky' || name === 'blend'
				? pipelineLayouts[name]
				: pipelineLayouts.cube;
		const describe = (name: Pipeline): GPURenderPipelineDescriptor => ({
			label: `environment ${name}`,
			layout: layoutOf(name),
			vertex: { module, entryPoint: wgsl.pipelines[name].vertex },
			fragment: {
				module,
				entryPoint: wgsl.pipelines[name].fragment,
				targets: [{ format: 'rgba8unorm' }],
			},
		});
		const linear = { magFilter: 'linear', minFilter: 'linear' } as const;
		const made: Kept = {
			layouts: { ...layouts, ...cloudLayouts },
			pipelines: {} as Record<Pipeline, GPURenderPipeline>,
			layers: new Map(),
			samplers: {
				cube: device.createSampler({ ...linear, mipmapFilter: 'linear' }),
				// The panorama wraps around across its width and stops at its top and bottom rows.
				panorama: device.createSampler({ ...linear, addressModeU: 'repeat' }),
				// The cloud field repeats in every direction, so its march wraps without a seam.
				noise: device.createSampler({
					...linear,
					addressModeU: 'repeat',
					addressModeV: 'repeat',
					addressModeW: 'repeat',
				}),
			},
		};
		const cloudPipeline = <P extends 'sky' | 'panorama'>(
			variant: ShaderVariant<P>,
			name: P,
			layout: GPUBindGroupLayout,
		): GPURenderPipeline => {
			const build = variant.wgsl;
			if (!build) throw new Error('the cloud shader has no WebGPU build');
			const cloudModule = device.createShaderModule({
				label: `environment clouds ${name}`,
				code: build.source,
			});
			return device.createRenderPipeline({
				label: `environment clouds ${name}`,
				layout: device.createPipelineLayout({
					bindGroupLayouts: [layout, cloudLayouts.cloudNoise],
				}),
				vertex: { module: cloudModule, entryPoint: build.pipelines[name].vertex },
				fragment: {
					module: cloudModule,
					entryPoint: build.pipelines[name].fragment,
					targets: [{ format: 'rgba8unorm' }],
				},
			});
		};
		if (cloudShaders) {
			made.clouds = {
				sky: cloudShaders.sky
					? cloudPipeline(cloudShaders.sky, 'sky', cloudLayouts.cloudSky)
					: undefined,
				panorama: cloudShaders.panorama
					? cloudPipeline(cloudShaders.panorama, 'panorama', cloudLayouts.cloudPanorama)
					: undefined,
			};
		}
		const names: Pipeline[] = ['trace', 'blur', 'half', 'prefilter', 'panorama', 'sky', 'blend'];
		if (!background) {
			for (const name of names) made.pipelines[name] = device.createRenderPipeline(describe(name));
			return [made, Promise.resolve()];
		}
		const built = names.map(async (name) => {
			made.pipelines[name] = await device.createRenderPipelineAsync(describe(name));
		});
		return [made, Promise.all(built).then(() => undefined)];
	};
	const keep = (device: GPUDevice): Kept => {
		let made = kept.get(device);
		if (!made) {
			[made] = build(device, false);
			kept.set(device, made);
		}
		return made;
	};
	/**
	 * The pipelines of a page's sky layer, built at a map's first fill with it: the draws of the
	 * sky's texels with the layer over them, and the capture that sums the map's light.
	 */
	const layerPipelines = (
		device: GPUDevice,
		kept: Kept,
		shader: ShaderVariant<Pipeline>,
	): LayerBuilds => {
		let made = kept.layers.get(shader);
		if (!made) {
			const module = device.createShaderModule({
				label: 'sky layer map',
				code: shader.wgsl?.source ?? '',
			});
			made = { module, pipelines: {} };
			kept.layers.set(shader, made);
		}
		made.builds ??= layerBuilds(device, kept, made);
		return made.builds;
	};
	const prepare = (device: GPUDevice): Promise<void> => {
		let ready = preparing.get(device);
		if (!ready) {
			const [made, built] = build(device, true);
			ready = built.then(() => {
				if (!kept.has(device)) kept.set(device, made);
			});
			preparing.set(device, ready);
		}
		return ready;
	};
	const run = (device: GPUDevice, target: GPUTexture, source: GeneratorSource) => {
		// The engine core fills a sky map in stages, and runs each probe's filter on its own.
		if (source === 'sky' || source === 'probes') return;
		const { layouts, pipelines, samplers } = keep(device);
		const size = target.width;
		const [steps, values] = environmentSteps(source, size, target.mipLevelCount, ALIGNMENT);
		const made: GPUTexture[] = [];
		const texture = (descriptor: GPUTextureDescriptor) => {
			const t = device.createTexture(descriptor);
			made.push(t);
			return t;
		};
		const cube = (label: string, levels: number) =>
			texture({
				label,
				size: [size, size, 6],
				format: 'rgb9e5ufloat',
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
				mipLevelCount: levels,
				textureBindingViewDimension: 'cube',
			});
		const textures: Partial<Record<StepTexture, GPUTexture>> = {
			chain: cube('environment chain', chainLevels(size)),
			target,
		};
		if (source === 'room') textures.traced = cube('traced room', 1);
		const staging = texture({
			label: 'environment step',
			size: [6 * size, size],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
		});
		const copies = device.createBuffer({
			label: 'environment texels',
			size: rowBytes(size) * size,
			usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
		});
		const uniforms = device.createBuffer({
			label: 'environment steps',
			size: values.byteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(uniforms, 0, values);
		const block = { binding: 0, resource: { buffer: uniforms, size: STEP_BYTES } };
		const cubeGroup = (from: GPUTexture) =>
			device.createBindGroup({
				layout: layouts.cube,
				entries: [
					block,
					{ binding: 1, resource: from.createView({ dimension: 'cube' }) },
					{ binding: 2, resource: samplers.cube },
				],
			});
		const groups: Partial<Record<StepSource, GPUBindGroup>> = {
			chain: cubeGroup(textures.chain as GPUTexture),
		};
		if (textures.traced) groups.traced = cubeGroup(textures.traced);
		if (source !== 'room') {
			const { width, height, texels } = source;
			const panorama = texture({
				label: 'environment panorama',
				size: [width, height],
				format: 'rgb9e5ufloat',
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
			});
			device.queue.writeTexture({ texture: panorama }, texels, { bytesPerRow: 4 * width }, [
				width,
				height,
			]);
			groups.panorama = device.createBindGroup({
				layout: layouts.panorama,
				entries: [
					block,
					{ binding: 3, resource: panorama.createView() },
					{ binding: 4, resource: samplers.panorama },
				],
			});
		}
		const view = staging.createView();
		const encoder = device.createCommandEncoder({ label: 'environment' });
		steps.forEach((step, k) => {
			const pass = encoder.beginRenderPass({
				colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }],
			});
			pass.setViewport(0, 0, 6 * step.size, step.size, 0, 1);
			pass.setPipeline(pipelines[step.pipeline]);
			pass.setBindGroup(0, groups[step.source] as GPUBindGroup, [k * ALIGNMENT]);
			pass.draw(3);
			pass.end();
			const strip = { buffer: copies, bytesPerRow: rowBytes(step.size), rowsPerImage: step.size };
			encoder.copyTextureToBuffer({ texture: staging }, strip, [6 * step.size, step.size, 1]);
			for (let face = 0; face < 6; face++)
				for (const into of step.into)
					encoder.copyBufferToTexture(
						{ ...strip, offset: face * step.size * 4 },
						{ texture: textures[into] as GPUTexture, mipLevel: step.level, origin: [0, 0, face] },
						[step.size, step.size, 1],
					);
		});
		device.queue.submit([encoder.finish()]);
		// Each goes once the work just submitted has run.
		for (const t of made) t.destroy();
		copies.destroy();
		uniforms.destroy();
	};
	const skyMaps = new Map<GPUTexture, SkyMap>();
	const skyStage: CubeGenerator['skyStage'] = (
		device,
		encoder,
		target,
		words,
		floats,
		at,
		memory,
		panorama,
		layer,
		readback,
		noise,
		replay,
	) => {
		let map = skyMaps.get(target);
		if (!map) {
			map = makeSkyMap(device, keep(device), target, skyFilter);
			skyMaps.set(target, map);
			memory.addTextures(map.textureBytes);
			memory.addBuffers(map.bufferBytes);
		}
		const stage = words[at + 2] as number;
		if (replay && blendStep(stage, map.stages) > 0) return;
		const builds = layer && words[at + LAYER_WORD] !== 0 ? layer : undefined;
		map.stage(encoder, {
			stage,
			settings: floats,
			at: at + 4,
			panorama,
			layer: builds && layerPipelines(device, keep(device), builds),
			values: floats,
			valuesAt: at + LAYER_VALUES,
			readback: words[at + LIGHT_BUFFER_WORD] === 0 ? undefined : readback,
			noise: words[at + CLOUD_FIELD_WORD] === 0 ? undefined : noise,
			cloudSteps: words[at + CLOUD_STEPS_WORD] as number,
		});
	};
	const release = (target: GPUTexture, memory: GpuMemory) => {
		const map = skyMaps.get(target);
		if (!map) return;
		map.destroy();
		skyMaps.delete(target);
		memory.addTextures(-map.textureBytes);
		memory.addBuffers(-map.bufferBytes);
	};
	const nativeSky: NonNullable<CubeGenerator['nativeSky']> = (device, target, request) => {
		let map = skyMaps.get(target);
		let created = false;
		if (!map) {
			map = makeSkyMap(device, keep(device), target, skyFilter);
			skyMaps.set(target, map);
			created = true;
		}
		const builds = request.layer ? layerPipelines(device, keep(device), request.layer) : undefined;
		const resources = map.native(device, builds, request.panorama, request.noise, request.capture, {
			panoramaId: request.panoramaId,
			noiseId: request.noiseId,
			layerId: request.layerId,
			lightId: request.lightId,
			cloudSteps: request.cloudSteps,
		});
		return {
			resources,
			created,
			textureBytes: map.textureBytes,
			bufferBytes: map.bufferBytes,
		};
	};
	return { prepare, run, skyStage, nativeSky, release };
}

/** The bytes of a row of a level's six faces in the copy buffer, faces `size` texels wide. */
function rowBytes(size: number): number {
	return Math.ceil((6 * size * 4) / ALIGNMENT) * ALIGNMENT;
}

/** What one stage of a sky map draws, as the draw list's command names it. */
interface SkyStage {
	readonly stage: number;
	/** The sky's settings, as the command holds them from `at` on. */
	readonly settings: Float32Array;
	readonly at: number;
	readonly panorama: GPUTexture | undefined;
	/** The page's sky layer, once its shader is on the device, else undefined. */
	readonly layer: LayerBuilds | undefined;
	/** The layer's values, as the command holds them from `valuesAt` on. */
	readonly values: Float32Array;
	readonly valuesAt: number;
	/** The buffer that this stage sums the map's light into, when it draws a layer's light. */
	readonly readback: GPUBuffer | undefined;
	/** The volumetric cloud tier's noise field, while the page's tier draws the march. */
	readonly noise: GPUTexture | undefined;
	/** The steps of each ray of the volumetric cloud tier: 0 draws the flat layer. */
	readonly cloudSteps: number;
}

/** What a sky map keeps between its stages, and how it records each. */
interface SkyMap {
	/** The GPU bytes of the textures and of the buffers that the map keeps. */
	readonly textureBytes: number;
	readonly bufferBytes: number;
	/** The stages of a fill, which a blend's stages follow. */
	readonly stages: number;
	stage(encoder: GPUCommandEncoder, stage: SkyStage): void;
	/** Describes the map's resources for a native replay session to run a stage itself. */
	native(
		device: GPUDevice,
		layer: LayerBuilds | undefined,
		panorama: GPUTexture | undefined,
		noise: GPUTexture | undefined,
		capture: boolean,
		ids: {
			panoramaId: number;
			noiseId: number;
			layerId: number;
			lightId: number;
			cloudSteps: number;
		},
	): NativeSkyResources;
	destroy(): void;
}

/**
 * Makes the chain, the buffers, the bind groups and the descriptors that the sky map in `target`
 * keeps, once, so that its stages allocate nothing.
 */
function makeSkyMap(device: GPUDevice, kept: Kept, target: GPUTexture, filter: SkyFilter): SkyMap {
	const { layouts, pipelines, samplers, clouds } = kept;
	const size = target.width;
	const levels = target.mipLevelCount;
	const [steps, values] = skySteps(size, levels, ALIGNMENT, filter);
	const stages = skyStages(size, levels);
	const chained = chainLevels(size);
	const chain = device.createTexture({
		label: 'sky chain',
		size: [size, size, 6],
		format: 'rgb9e5ufloat',
		usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		mipLevelCount: chained,
		textureBindingViewDimension: 'cube',
	});
	const staging = device.createTexture({
		label: 'sky step',
		size: [6 * size, skyRows(size)],
		format: 'rgba8unorm',
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
	});
	const buffer = (label: string, bytes: number, usage: number) =>
		device.createBuffer({ label, size: bytes, usage });
	const copy = GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
	const strip = buffer('sky chain texels', rowBytes(size) * size, copy);
	// A refresh's new levels, which the blend's steps move the map's levels toward.
	const fresh = device.createTexture({
		label: 'sky map new levels',
		size: [size, size, 6],
		format: 'rgb9e5ufloat',
		usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		mipLevelCount: levels,
		textureBindingViewDimension: 'cube',
	});
	const blendFrom = firstBlend(size, levels);
	// The map's finished levels, one after another, until the last stage copies them into the map.
	const offsets = levelOffsets(size, levels, rowBytes);
	const finished = buffer('sky map texels', offsets[levels] as number, copy);
	const uniform = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
	const uniforms = buffer('sky steps', values.byteLength, uniform);
	device.queue.writeBuffer(uniforms, 0, values);
	const sky = buffer('sky settings', SKY_BYTES, uniform);
	// The layer's values, written at the first stage of each fill that draws one.
	const layerValues = buffer('sky layer values', LAYER_BYTES, uniform);
	const layerBinding = { binding: 6, resource: { buffer: layerValues } };
	const block = { binding: 0, resource: { buffer: uniforms, size: STEP_BYTES } };
	const skyEntry = { binding: 5, resource: { buffer: sky } };
	/**
	 * The group that draws the analytic sky with the layer over it, made at the first stage that
	 * draws one.
	 */
	let layerSkyGroup: GPUBindGroup | undefined;
	const layerSky = (): GPUBindGroup => {
		layerSkyGroup ??= device.createBindGroup({
			layout: layouts.layerSky,
			entries: [block, { binding: 5, resource: { buffer: sky } }, layerBinding],
		});
		return layerSkyGroup;
	};
	const groups: Partial<Record<StepSource, GPUBindGroup>> = {
		sky: device.createBindGroup({
			layout: layouts.sky,
			entries: [block, skyEntry],
		}),
		chain: device.createBindGroup({
			layout: layouts.cube,
			entries: [
				block,
				{ binding: 1, resource: chain.createView({ dimension: 'cube' }) },
				{ binding: 2, resource: samplers.cube },
			],
		}),
	};
	const blendGroup = device.createBindGroup({
		layout: layouts.blend,
		entries: [
			block,
			{ binding: 1, resource: target.createView({ dimension: 'cube' }) },
			{ binding: 2, resource: samplers.cube },
			{ binding: 7, resource: fresh.createView({ dimension: 'cube' }) },
		],
	});
	const pass: GPURenderPassDescriptor = {
		colorAttachments: [{ view: staging.createView(), loadOp: 'clear', storeOp: 'store' }],
	};
	// The cloud tier's groups: the analytic sky's settings, the panorama with the same settings,
	// and one group for the noise field of each texture that the generator is given.
	const cloudSkyGroup = clouds
		? device.createBindGroup({ layout: layouts.cloudSky, entries: [block, skyEntry] })
		: undefined;
	/** The noise field's group, by the texture that it binds. */
	const noiseGroups = new WeakMap<GPUTexture, GPUBindGroup>();
	const noiseGroup = (field: GPUTexture): GPUBindGroup => {
		let group = noiseGroups.get(field);
		if (!group) {
			group = device.createBindGroup({
				layout: layouts.cloudNoise,
				entries: [
					{ binding: 6, resource: field.createView({ dimension: '3d' }) },
					{ binding: 7, resource: samplers.noise },
				],
			});
			noiseGroups.set(field, group);
		}
		return group;
	};
	/**
	 * The group that reads the physical sky's panorama in place of the sky's settings, and the
	 * panorama it binds, made again only when the panorama changes.
	 */
	let panoramaGroup: GPUBindGroup | undefined;
	let layerPanoramaGroup: GPUBindGroup | undefined;
	let cloudPanoramaGroup: GPUBindGroup | undefined;
	let cloudPanoramaBound: GPUTexture | undefined;
	const readCloudPanorama = (panorama: GPUTexture): GPUBindGroup => {
		if (cloudPanoramaBound !== panorama || !cloudPanoramaGroup) {
			cloudPanoramaGroup = device.createBindGroup({
				layout: layouts.cloudPanorama,
				entries: [
					block,
					{ binding: 3, resource: panorama.createView() },
					{ binding: 4, resource: samplers.panorama },
					skyEntry,
				],
			});
			cloudPanoramaBound = panorama;
		}
		return cloudPanoramaGroup;
	};
	let panoramaBound: GPUTexture | undefined;
	const readPanorama = (panorama: GPUTexture, layer: boolean): GPUBindGroup => {
		if (panoramaBound !== panorama) {
			const view = panorama.createView();
			panoramaGroup = device.createBindGroup({
				layout: layouts.panorama,
				entries: [
					block,
					{ binding: 3, resource: view },
					{ binding: 4, resource: samplers.panorama },
				],
			});
			layerPanoramaGroup = device.createBindGroup({
				layout: layouts.layerPanorama,
				entries: [
					block,
					{ binding: 3, resource: view },
					{ binding: 4, resource: samplers.panorama },
					layerBinding,
				],
			});
			panoramaBound = panorama;
		}
		return (layer ? layerPanoramaGroup : panoramaGroup) as GPUBindGroup;
	};
	// The target that a capture sums the map's light into, one row of 32-bit words: the texels wait
	// for the GPU between the draw and the copy into the readback buffer.
	let capture: GPUTexture | undefined;
	let captureGroup: GPUBindGroup | undefined;
	// The capture reads the chain's finest level of a face of `CAPTURE_FACE` texels, which holds
	// the sky's broad light in more directions than the nine coefficients need.
	const captureStep = buffer('sky light capture step', STEP_BYTES, uniform);
	{
		const values = new Float32Array(STEP_BYTES / 4);
		values[4] = Math.max(0, Math.round(Math.log2(size / CAPTURE_FACE)));
		device.queue.writeBuffer(captureStep, 0, values);
	}
	const captureTarget = (): GPUTexture =>
		(capture ??= device.createTexture({
			label: 'sky light capture',
			size: [CAPTURE_TEXELS, 1],
			format: 'rgba32uint',
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
		}));
	/** The group that reads the chain's finest level into a capture of the map's light. */
	const captureGroupOf = (): GPUBindGroup =>
		(captureGroup ??= device.createBindGroup({
			layout: layouts.cube,
			entries: [
				{ binding: 0, resource: { buffer: captureStep, size: STEP_BYTES } },
				{ binding: 1, resource: chain.createView({ dimension: 'cube' }) },
				{ binding: 2, resource: samplers.cube },
			],
		}));
	const dynamicOffset = new Uint32Array(1);
	const stagingOrigin: GPUOrigin3DDict = { x: 0, y: 0, z: 0 };
	const fromStaging: GPUTexelCopyTextureInfo = { texture: staging, origin: stagingOrigin };
	const toBuffer: GPUTexelCopyBufferInfo = { buffer: strip, offset: 0, bytesPerRow: 0 };
	const fromBuffer: GPUTexelCopyBufferInfo = { buffer: strip, offset: 0, bytesPerRow: 0 };
	const origin: GPUOrigin3DDict = { x: 0, y: 0, z: 0 };
	const toCube: GPUTexelCopyTextureInfo = { texture: chain, mipLevel: 0, origin };
	const stripSize: GPUExtent3DDict = { width: 0, height: 0, depthOrArrayLayers: 1 };
	const faceSize: GPUExtent3DDict = { width: 0, height: 0, depthOrArrayLayers: 1 };
	/**
	 * Copies faces `first` to `first + faces - 1` of a level's rows in `from` at `start` into the
	 * level of `into`.
	 */
	const copyFaces = (
		encoder: GPUCommandEncoder,
		from: GPUBuffer,
		start: number,
		into: GPUTexture,
		level: number,
		first: number,
		faces: number,
	) => {
		const side = size >> level;
		fromBuffer.buffer = from;
		fromBuffer.bytesPerRow = rowBytes(side);
		toCube.texture = into;
		toCube.mipLevel = level;
		faceSize.width = side;
		faceSize.height = side;
		for (let face = first; face < first + faces; face++) {
			fromBuffer.offset = start + face * side * 4;
			origin.z = face;
			encoder.copyBufferToTexture(fromBuffer, toCube, faceSize);
		}
	};
	/**
	 * Draws a stage's parts in one render pass, each into its own rectangle, then copies each. A
	 * part that draws the sky reads `panorama` where it is given.
	 */
	const draw = (
		encoder: GPUCommandEncoder,
		parts: readonly SkyPart[],
		panorama: GPUTexture | undefined,
		layer: LayerBuilds | undefined,
		noise: GPUTexture | undefined,
		cloudSteps: number,
	) => {
		const render = encoder.beginRenderPass(pass);
		const clouded = cloudSteps > 0 && clouds !== undefined && noise !== undefined;
		for (let p = 0; p < parts.length; p++) {
			const { step: k, first, faces } = parts[p] as SkyPart;
			const step = steps[k] as Step;
			const reread = panorama !== undefined && step.source === 'sky';
			// A layer draws the sky's own texels with itself over them, both of the analytic sky
			// and of the panorama that the physical sky draws.
			const drawn = layer !== undefined && step.source === 'sky';
			render.setViewport(first * step.size, step.row, faces * step.size, step.size, 0, 1);
			dynamicOffset[0] = k * ALIGNMENT;
			// The cloud tier draws the sky's own base and the march together, from the cloud shader
			// of the sky kind that this step shows. A layer's build draws the flat layer instead,
			// because one stage draws one shader.
			const cloud =
				clouded && !drawn && noise !== undefined
					? reread
						? clouds?.panorama
						: step.source === 'sky'
							? clouds?.sky
							: undefined
					: undefined;
			if (cloud && noise !== undefined) {
				CLOUD_STEPS_SCRATCH[0] = cloudSteps;
				device.queue.writeBuffer(uniforms, k * ALIGNMENT + 24, CLOUD_STEPS_SCRATCH);
				render.setPipeline(cloud);
				render.setBindGroup(
					0,
					reread ? readCloudPanorama(panorama as GPUTexture) : (cloudSkyGroup as GPUBindGroup),
					dynamicOffset,
					0,
					1,
				);
				render.setBindGroup(1, noiseGroup(noise));
			} else {
				render.setPipeline(
					drawn
						? layer.pipeline(reread ? 'panorama' : 'sky')
						: pipelines[reread ? 'panorama' : step.pipeline],
				);
				const group = reread
					? readPanorama(panorama, drawn)
					: drawn
						? layerSky()
						: (groups[step.source] as GPUBindGroup);
				render.setBindGroup(0, group, dynamicOffset, 0, 1);
			}
			render.draw(3);
		}
		render.end();
		for (let p = 0; p < parts.length; p++) copyOut(encoder, parts[p] as SkyPart);
	};

	/**
	 * Draws the map's light onto the nine coefficients of its diffuse light, and copies them into
	 * the readback buffer, which the engine reads back into its memory over the next frames. The
	 * chain holds every level by the stage that this follows, so the level that it reads is whole.
	 */
	const captureLight = (encoder: GPUCommandEncoder, layer: LayerBuilds, readback: GPUBuffer) => {
		const group = captureGroupOf();
		const render = encoder.beginRenderPass({
			colorAttachments: [{ view: captureTarget().createView(), loadOp: 'clear', storeOp: 'store' }],
		});
		render.setPipeline(layer.pipeline('feedback'));
		// The layout keeps the step's block dynamic so that one buffer holds every stage's values,
		// and this draw reads the block of its own buffer at the start.
		render.setBindGroup(0, group, [0]);
		render.draw(3);
		render.end();
		encoder.copyTextureToBuffer(
			{ texture: captureTarget() },
			{ buffer: readback, bytesPerRow: CAPTURE_BYTES },
			[CAPTURE_TEXELS, 1, 1],
		);
	};
	/** Copies a part's texels into the chain and into the finished levels. */
	const copyOut = (encoder: GPUCommandEncoder, { step: k, first, faces }: SkyPart) => {
		const step = steps[k] as Step;
		const side = step.size;
		// Each face's texels lie at the same place in the buffer's rows as in the drawn rows.
		const across = first * side * 4;
		stagingOrigin.x = first * side;
		stagingOrigin.y = step.row;
		stripSize.width = faces * side;
		stripSize.height = side;
		toBuffer.bytesPerRow = rowBytes(side);
		for (let i = 0; i < step.into.length; i++) {
			const chaining = step.into[i] === 'chain';
			toBuffer.buffer = chaining ? strip : finished;
			toBuffer.offset = (chaining ? 0 : (offsets[step.level] as number)) + across;
			encoder.copyTextureToBuffer(fromStaging, toBuffer, stripSize);
			if (chaining) copyFaces(encoder, strip, 0, chain, step.level, first, faces);
		}
	};
	/**
	 * Lands step `step` of a blend: the hand-over at 0 copies the finished levels into the cube of
	 * new levels, and each later step draws every level of the map its share of the way toward
	 * them, then copies the drawn rows into the map through the strip, one level after another.
	 */
	const blend = (encoder: GPUCommandEncoder, step: number) => {
		if (step === 0) {
			for (let level = 0; level < levels; level++)
				copyFaces(encoder, finished, offsets[level] as number, fresh, level, 0, 6);
			return;
		}
		SHARE_SCRATCH[0] = blendShare(step, stages.length);
		for (let level = 0; level < levels; level++)
			device.queue.writeBuffer(
				uniforms,
				(blendFrom + level) * ALIGNMENT + SHARE_OFFSET,
				SHARE_SCRATCH,
			);
		const render = encoder.beginRenderPass(pass);
		render.setPipeline(pipelines.blend);
		for (let level = 0; level < levels; level++) {
			const k = blendFrom + level;
			const { size: side, row } = steps[k] as Step;
			render.setViewport(0, row, 6 * side, side, 0, 1);
			dynamicOffset[0] = k * ALIGNMENT;
			render.setBindGroup(0, blendGroup, dynamicOffset, 0, 1);
			render.draw(3);
		}
		render.end();
		for (let level = 0; level < levels; level++) {
			const { size: side, row } = steps[blendFrom + level] as Step;
			stagingOrigin.x = 0;
			stagingOrigin.y = row;
			stripSize.width = 6 * side;
			stripSize.height = side;
			toBuffer.buffer = strip;
			toBuffer.offset = 0;
			toBuffer.bytesPerRow = rowBytes(side);
			encoder.copyTextureToBuffer(fromStaging, toBuffer, stripSize);
			copyFaces(encoder, strip, 0, target, level, 0, 6);
		}
	};
	let texels = 0;
	for (let level = 0; level < chained; level++) texels += 6 * (size >> level) ** 2;
	let freshTexels = 0;
	for (let level = 0; level < levels; level++) freshTexels += 6 * (size >> level) ** 2;
	return {
		textureBytes: 4 * (texels + freshTexels + 6 * size * skyRows(size)),
		bufferBytes:
			strip.size + finished.size + uniforms.size + sky.size + layerValues.size + captureStep.size,
		stages: stages.length,
		stage(
			encoder,
			{ stage, settings, at, panorama, layer, values, valuesAt, readback, noise, cloudSteps },
		) {
			const step = blendStep(stage, stages.length);
			if (step >= 0) {
				blend(encoder, step);
				// A hand-over that the page named sums the map's light, as the copy would.
				if (layer && readback) captureLight(encoder, layer, readback);
				return;
			}
			const parts = stages[stage] as readonly SkyPart[];
			if (stage === 0) {
				device.queue.writeBuffer(sky, 0, settings, at, SKY_BYTES / 4);
				if (layer) {
					// The layer's four cloud values, the share of the sun that it hides, its opacity
					// and its clock, which its shader reads as `SkyLayerValues`.
					device.queue.writeBuffer(layerValues, 0, values, valuesAt, (LAYER_BYTES - 4) / 4);
				}
			}
			if (parts.length > 0) draw(encoder, parts, panorama, layer, noise, cloudSteps);
			else
				for (let level = 0; level < levels; level++)
					copyFaces(encoder, finished, offsets[level] as number, target, level, 0, 6);
			// The stage that the page names sums the map's light, and the engine reads it back
			// before the copy's frame publishes the levels that it lights.
			if (layer && readback) captureLight(encoder, layer, readback);
		},
		native(_device, layer, panorama, noise, wantsCapture, ids) {
			// The groups that a stage draws with, made here so that a native stage only selects one.
			if (panorama) readPanorama(panorama, layer !== undefined);
			if (clouds && panorama) readCloudPanorama(panorama);
			const targetCapture = wantsCapture ? captureTarget() : undefined;
			return {
				...ids,
				chain,
				fresh,
				staging,
				captureTarget: targetCapture,
				strip,
				finished,
				uniforms,
				sky,
				layerValues,
				captureStep,
				pipelines: {
					sky: pipelines.sky,
					panorama: pipelines.panorama,
					blend: pipelines.blend,
					prefilter: pipelines.prefilter,
					layerSky: layer?.pipeline('sky'),
					layerPanorama: layer?.pipeline('panorama'),
					feedback: layer?.pipeline('feedback'),
					cloudSky: clouds?.sky,
					cloudPanorama: clouds?.panorama,
				},
				groups: {
					sky: groups.sky as GPUBindGroup,
					chain: groups.chain as GPUBindGroup,
					blend: blendGroup,
					layerSky: layer ? layerSky() : undefined,
					layerPanorama: layer ? layerPanoramaGroup : undefined,
					panorama: panoramaGroup,
					cloudSky: cloudSkyGroup,
					cloudPanorama: clouds && panorama ? cloudPanoramaGroup : undefined,
					noise: clouds && noise ? noiseGroup(noise) : undefined,
					capture: wantsCapture && layer ? captureGroupOf() : undefined,
				},
			};
		},
		destroy() {
			for (const resource of [
				chain,
				fresh,
				staging,
				strip,
				finished,
				uniforms,
				sky,
				layerValues,
				captureStep,
			])
				resource.destroy();
			capture?.destroy();
		},
	};
}

/** A page's sky layer on the device: the pipelines that draw a map's texels with it. */
interface LayerBuilds {
	pipeline(name: Pipeline): GPURenderPipeline;
}

/**
 * The pipelines of `made`, building one at its first call: a map draws the analytic sky, the
 * panorama that the physical sky made, and the capture of its own light, each with the layer's
 * WGSL.
 */
function layerBuilds(device: GPUDevice, kept: Kept, made: LayerKept): LayerBuilds {
	const { layouts } = kept;
	/** The layouts of the layer's three draws, made once: a map's stages reuse them. */
	const pipelineLayouts: Partial<Record<Pipeline, GPUPipelineLayout>> = {};
	const layoutOf = (name: Pipeline) =>
		(pipelineLayouts[name] ??= device.createPipelineLayout({
			bindGroupLayouts: [
				name === 'feedback'
					? layouts.cube
					: name === 'panorama'
						? layouts.layerPanorama
						: layouts.layerSky,
			],
		}));
	return {
		pipeline(name) {
			let pipeline = made.pipelines[name];
			if (!pipeline) {
				pipeline = device.createRenderPipeline({
					label: `environment layer ${name}`,
					layout: layoutOf(name),
					vertex: { module: made.module, entryPoint: 'vs_main' },
					fragment: {
						module: made.module,
						entryPoint:
							name === 'feedback' ? 'fs_feedback' : name === 'panorama' ? 'fs_panorama' : 'fs_sky',
						targets: [{ format: name === 'feedback' ? 'rgba32uint' : 'rgba8unorm' }],
					},
				});
				made.pipelines[name] = pipeline;
			}
			return pipeline;
		},
	};
}
