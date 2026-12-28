// Engine internals that the repository's own tests and tools use. Not part of the public API.

export type {
	DeviceShaders,
	GlslProgram,
	ShaderVariant,
	ShaderVariants,
} from './generated/shaders';
export { everyShader, loadGlslShaders, loadWgslShaders, SHADERS } from './generated/shaders';
export { webgl2EnvironmentGenerator, webgpuEnvironmentGenerator } from './gpu/environment';
export { readbackWebGL2, readbackWebGPU } from './gpu/readback';
export { WebGL2Backend } from './gpu/webgl2/backend';
export { simulateContextLoss } from './gpu/webgl2/context';
export { DEPTH_SETUPS } from './gpu/webgl2/depth';
export {
	checkStageUnits,
	type GlslTemplate,
	type Program,
	prepareProgram,
	programHost,
	stageTextureUnits,
	stageUnitCount,
} from './gpu/webgl2/programs';
export { WebGPUBackend } from './gpu/webgpu/backend';
export { entryPart } from './gpu/webgpu/entry-part';
export type { RenderTemplate } from './gpu/webgpu/pipelines';
export {
	STAGING_MAX_BYTES,
	STAGING_MIN_BYTES,
	UploadRoutes,
} from './gpu/webgpu/upload-routes';
export { probeCapabilities } from './page/capabilities';
export { loadCore } from './page/loader';
export { stopJobWorkersAt } from './page/stop-jobs';
export { activateAddonDebugView, hasAddonDebugView } from './scene/addon-debug-views';
export type { RigClip, RigData, RigJoint, RigTrack } from './scene/animation';
export {
	AnimationRig,
	animateObject,
	createAnimationRig,
	skinObject,
} from './scene/animation';
export { texCoordsMaterial } from './scene/resources';
export type { TextureUploads } from './scene/textures';
export type { CoreGlue } from './shared/core';
export { coreUrls, startCore } from './shared/core';
export { type MemoryLimits, readMemoryLimits } from './shared/wasm';
