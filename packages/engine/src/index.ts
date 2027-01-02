// The null3d engine: createEngine runs on the page, defineSketch in the sketch module, and the math
// helpers in both.

export type {
	Debug,
	DebugGridOptions,
	DebugLightOptions,
	DebugMetalEnvironment,
	DebugStartOptions,
	DebugView,
	DebugViewName,
	PixelProbe,
	PixelProbeEnvironment,
	PixelProbeMap,
	PixelProbeVerdict,
} from './debug/debug';
export type { FrameStats, FrameStatsStep, FrameStatsThread } from './debug/stats';
export type { StatsCorner, StatsOverlayOptions } from './debug/stats-options';
export type { EngineDebugView } from './debug/view-names';
export { EngineError } from './errors/engine-error';
export type { ErrorCode } from './errors/fixes';
export type { EngineWarning, WarningCode } from './errors/warnings';
export type { ShaderFeature } from './generated/shader-features';
export type { DrawPathReason } from './gpu/webgpu/draw-path-probe';
/**
 * Colors as linear RGB in plain arrays of three numbers, from hex colors, sRGB components, or hue,
 * saturation and lightness: `color.fromHex(out, '#ff8800')`.
 *
 * @category api/math
 */
export * as color from './math/color';
/**
 * 4 by 4 matrices in plain arrays of 16 numbers, stored column by column: `mat4.multiply(out, a, b)`
 * writes the product into `out` and returns `out`.
 *
 * @category api/math
 */
export * as mat4 from './math/mat4';
/**
 * Number helpers, such as `math.clamp` and `math.damp`, and a random generator that a sketch can
 * seed and that hold mode seeds.
 *
 * @category api/math
 */
export * as math from './math/namespaces/math';
/**
 * Rotations as quaternions (x, y, z, w) in plain arrays, with angles in radians:
 * `quat.setAxisAngle(out, [0, 1, 0], angle)` writes the rotation into `out` and returns `out`.
 *
 * @category api/math
 */
export * as quat from './math/namespaces/quat';
/**
 * Vectors (x, y, z) in plain arrays, in the style of gl-matrix: `vec3.add(out, a, b)` writes the sum
 * into `out` and returns `out`, so per-frame code allocates nothing.
 *
 * @category api/math
 */
export * as vec3 from './math/namespaces/vec3';
export type { EulerOrder, Mat4Like, QuatLike, Vec2Like, Vec3Like } from './math/types';
export type {
	CapabilityReport,
	WebGL2Report,
	WebGPUReport,
	WorkerProbeFailure,
} from './page/capabilities';
export type {
	Engine,
	EngineCapabilities,
	EngineMode,
	EngineOptions,
	EngineQuality,
	RenderFallback,
	SceneSwapOptions,
	StartupProgress,
	StartupStage,
	SwapStage,
	TextureProgressCurrent,
	TextureWaitReason,
} from './page/engine';
export { createEngine } from './page/engine';
export type {
	DrawingStart,
	FrameMetrics,
	FrameSummary,
	GpuPassStats,
	LimitedCost,
	LimitStats,
	LoadFigures,
	MainThreadStats,
	MaterialTableStats,
	MeasureOptions,
	MemoryStats,
	SecondRates,
	SlowFrame,
	SlowFrameThread,
	TextureMemoryStats,
	ThreadStats,
} from './page/frame-stats';
export type { HdrDisplayOptions } from './page/hdr-display';
export type {
	HeldFrame,
	HoldDump,
	HoldFailure,
	HoldResult,
	HoldScript,
	HoldScriptProblem,
	HoldScriptResult,
	HoldScriptStep,
} from './page/hold';
export type { EngineLabels } from './page/labels';
export type { PointerLockOptions } from './page/pointer-lock';
export { startWithFallback } from './page/start-fallback';
export type { DepthMode, LatencyMode, SketchThread } from './page/switches';
export type { VideoOptions } from './page/videos';
export type {
	CalibrationTimes,
	PresetCheck,
	PresetCheckRound,
	RoomReading,
	TargetFps,
} from './quality/check';
export type { DeviceHints, DeviceKind } from './quality/chooser';
export { deviceKind } from './quality/chooser';
export { readDeviceHints } from './quality/device-hints';
export type { QualityPreset, QualitySettings, RaisedLimits } from './quality/presets';
export type {
	AnimationEvent,
	AnimationEventHandler,
	Animator,
	BlendOptions,
	LookAtOptions,
	PlayOptions,
	StopOptions,
} from './scene/animation';
export type {
	Assets,
	GltfExtensionContext,
	GltfExtensionData,
	GltfExtensionHandler,
	GltfExtensionNode,
	GltfExtensionPart,
	GltfExtensionPrimitive,
	LoadGltfOptions,
	LoadGroupOptions,
	LoadImageOptions,
	LoadLightMapOptions,
	LoadTextureOptions,
	ProgressHandler,
} from './scene/assets';
export type {
	AtmosphereBackground,
	AtmosphereOptions,
	BackgroundOptions,
	BackgroundSource,
	CloudKind,
	CloudLayer,
	CloudLayers,
	Cubemap,
	SkyBackground,
	SkyLayer,
	SkyLayerOptions,
	SkyLayerValues,
	SkyOptions,
} from './scene/background';
export type {
	LightMapAxisStats,
	LightMapData,
	LightMapDirectionStats,
	LightMapEncoding,
	LightMapMemory,
	LightMapMetadata,
	LightMapPayloadStats,
	LightMapRadianceStats,
	LightMapReport,
} from './scene/baked-light';
export type { ChunkRowData, ChunkRowWriter } from './scene/chunk-rows';
export type { ColorInput } from './scene/color';
export type { CacheStore, DerivedCache } from './scene/derived-cache';
export type { Effect, EffectOptions } from './scene/effects';
export type {
	BuiltinEnvironmentName,
	Environment,
	EnvironmentData,
	EnvironmentFormat,
	EnvironmentOptions,
} from './scene/environment';
export type {
	FeatureDraw,
	FeatureDrawOptions,
	FeatureDrawVertices,
	FeatureInstances,
	FeatureInstancesOptions,
	FeatureRowOptions,
} from './scene/feature-draws';
export type { FeatureEffect, FeatureEffectOptions } from './scene/feature-effects';
export type { FeatureHandle, FeatureHostOptions } from './scene/feature-host';
export { FeatureHost } from './scene/feature-host';
export type {
	ComputeInstances,
	ComputeInstancesOptions,
	ComputeInstanceVertices,
	FeatureInstanceBuffer,
} from './scene/feature-instances';
export type {
	FeatureBand,
	FeatureBudget,
	FeatureDebugView,
	FeatureDescription,
	FeatureFrame,
	FeatureGovernor,
	FeatureGpu,
	FeatureGpuPass,
	FeatureKind,
	FeatureNeutral,
	FeatureOutput,
	FeatureQuality,
	FeatureReset,
	FeatureResource,
	FeatureSetting,
	FeatureSize,
	FeatureSlot,
	FeatureStats,
	FeatureValue,
	FeatureView,
	SceneInput,
} from './scene/features';
export { defineFeature, FeatureRegistry } from './scene/features';
export type {
	FogCurve,
	FogOptions,
	FogVolumeOptions,
	LocalFogVolumeOptions,
} from './scene/fog';
export type { Ray } from './scene/frame-cameras';
export { registerGltfExtension } from './scene/gltf-extensions';
export type { GroundCover, GroundCoverOptions } from './scene/ground-cover';
export type { IndexedDbCacheOptions } from './scene/indexed-db-cache';
export type {
	LevelBounds,
	LevelDistances,
	LevelSwitch,
	LevelView,
} from './scene/level-rule';
export {
	LEAST_LEVEL_DISTANCE,
	levelAt,
	levelDistances,
	levelSwitchDistance,
} from './scene/level-rule';
export type { LightImagePixels, LightPattern } from './scene/light-images';
export type { BakeProbesOptions } from './scene/light-probes';
export { bakeProbes, LightProbeGridData, ProbeBake } from './scene/light-probes';
export type {
	LightingCheck,
	LightingReport,
	LightingReportMaterial,
	LightingReportMesh,
	LightPath,
} from './scene/lighting';
export type {
	LineBatch,
	LineMaterial,
	LineMode,
	LineOptions,
	LineValues,
} from './scene/lines';
export type { Lut, LutData, LutDomain } from './scene/lut';
export type { AddonNamespace, ExportedNames } from './scene/namespaces';
export {
	AddonNamespaces,
	addonNamespaces,
	declareAddonNamespace,
} from './scene/namespaces';
export type { Overlay, OverlayOptions } from './scene/overlay';
export type {
	ParticleBuffer,
	ParticleBufferOptions,
	ParticleEmitterBurst,
	ParticleEmitterOptions,
	ParticleEmitterShape,
	ParticleEmitterSub,
	ParticleFacing,
	ParticleFlipbook,
	ParticleGroundMode,
	ParticleLook,
	ParticleMotion,
	ParticleValues,
	ParticleWindField,
} from './scene/particles';
export type { PickHit } from './scene/picks';
export type {
	ObjectEventHandler,
	ObjectEventType,
	ObjectPointerEvent,
} from './scene/pointer-events';
export type {
	AoSettings,
	AutoExposureSettings,
	BloomBlend,
	BloomSettings,
	DofSettings,
	ExposureMetering,
	GradingSettings,
	LocalExposureSettings,
	MotionBlurSettings,
	OutlineSettings,
	Post,
	PostSettings,
	SplitToningSettings,
	SsrSettings,
	TaaSettings,
	ToneCurve,
	ToneMapping,
	VignetteSettings,
	WhiteBalanceSettings,
} from './scene/post';
export type {
	Prefab,
	PrefabBounds,
	PrefabFileMaterial,
	PrefabLitMaterialValues,
	PrefabMaps,
	PrefabMaterialValues,
	PrefabNode,
	PrefabUnlitMaterialValues,
} from './scene/prefab';
export type { LightProbeGridOptions } from './scene/probe-grid';
export type { ReflectionProbe, ReflectionProbeOptions } from './scene/probes';
export type {
	PropertyAnimation,
	PropertyInterpolation,
	PropertyKeyframes,
} from './scene/property-animation';
export type {
	OverlapHit,
	QueryOptions,
	QueryTarget,
	RaycastBatchHits,
	RaycastHit,
	RaycastOptions,
} from './scene/queries';
export type {
	ComputeDispatch,
	ComputeFallback,
	ComputeFormat,
	ComputePassOptions,
	ComputeWorkgroup,
	FullscreenPassOptions,
	PassInput,
	PassReadRegion,
	PassReadResult,
	PassScale,
	PassSurface,
	ReflectionPassOptions,
	ReflectionPlane,
	Render,
	RenderPass,
	RenderPassOptions,
	RenderPassSize,
	ScenePassOptions,
} from './scene/render';
export type {
	AlphaMode,
	Blending,
	BoxOptions,
	BuildLevelsOptions,
	CapsuleOptions,
	CircleOptions,
	CompiledWgsl,
	ConeOptions,
	CustomMaterial,
	CylinderOptions,
	DecalMode,
	DecalOptions,
	DecalValues,
	DepthBias,
	Geometry,
	HexTiling,
	IntegerArray,
	LevelsOption,
	MapChanges,
	MapUvTransforms,
	Material,
	MaterialFeatures,
	MaterialName,
	MaterialOptions,
	Materials,
	MeshArrays,
	MeshGeometry,
	MeshLevel,
	MeshLevelOptions,
	MorphTargets,
	PlaneOptions,
	RingOptions,
	ShaderOptions,
	ShaderValues,
	ShadowCatcherOptions,
	ShadowCatcherValues,
	ShadowSide,
	ShapeLevels,
	SphereOptions,
	StandardBaseOptions,
	StandardMaps,
	StandardOptions,
	StandardValues,
	StandardWetness,
	SurfaceMaskAmounts,
	SurfaceMaskOptions,
	TextureChanges,
	TorusOptions,
	UnlitOptions,
	UnlitValues,
	UpdatableAttribute,
	UvTransform,
	VertexArray,
	VertexValues,
} from './scene/resources';
export type {
	AmbientLight,
	AmbientLightOptions,
	Camera,
	CameraOptions,
	CloudShadowOptions,
	DirectionalLight,
	DirectionalLightOptions,
	DirectionalShadowOptions,
	Group,
	HeightMapOptions,
	HemisphereLight,
	HemisphereLightOptions,
	InstanceBatch,
	InstanceOptions,
	InstantiateOptions,
	Light,
	LightOptions,
	LightShadowOptions,
	Mesh,
	MeshOptions,
	NodeOptions,
	Object3D,
	OrthographicCamera,
	OrthographicCameraOptions,
	ParentOptions,
	PerspectiveCamera,
	PerspectiveCameraOptions,
	PointLight,
	PointLightOptions,
	PrefabInstance,
	Quat,
	RectAreaLight,
	RectAreaLightOptions,
	Scene,
	SceneView,
	SceneViewOptions,
	SceneViewRect,
	SpotLight,
	SpotLightOptions,
	TubeLight,
	TubeLightOptions,
	Vec3,
} from './scene/scene';
export type {
	PointBatch,
	PointOptions,
	PointValues,
	SpriteAtlas,
	SpriteBatch,
	SpriteOptions,
	SpriteValues,
} from './scene/sprites';
export type { StarGlow, StarMap, StarMapOptions } from './scene/star-map';
export type {
	CanvasRect,
	CanvasTextureOptions,
	CompressedTextureFormat,
	ProgressiveOptions,
	Texture,
	TextureColorSpace,
	TextureData,
	TextureDataArray,
	TextureFilter,
	TextureFormat,
	TextureMemory,
	TextureOptions,
	TextureSourceFormat,
	Textures,
	TextureWrap,
	UploadOrderOptions,
} from './scene/textures';
export type {
	TimeOfDay,
	TimeOfDayAtmosphere,
	TimeOfDayOptions,
	TimeOfDayPreset,
} from './scene/time-of-day';
export { emptyTimeOfDay, timeOfDay } from './scene/time-of-day';
export type { VertexDrawBounds, VertexDrawOptions } from './scene/vertex-draws';
export { VertexDraw } from './scene/vertex-draws';
export type {
	TextureValues,
	UniformType,
	UniformValue,
	UniformValueByType,
	UniformValues,
	WgslTextures,
	WgslUniforms,
} from './scene/wgsl-uniforms';
export type { GpuLoss, GpuState } from './shared/gpu-state';
export type { LeftOutPart } from './shared/left-out';
export type { PhaseName } from './shared/metrics';
export type { ReplayResult } from './shared/recording';
export { runTask } from './shared/run-task';
export type { Percentiles } from './shared/stats';
export { TaskFailure } from './shared/task-failure';
export { TaskLoadError } from './shared/task-load-error';
export type { Task, WasmFile } from './shared/tasks';
export type { Tier } from './shared/tier';
export type { PluginInterfaceRange } from './shared/version';
export {
	checkAddonVersion,
	checkPluginInterface,
	PLUGIN_INTERFACE_VERSION,
	VERSION,
} from './shared/version';
export type {
	ResidentOptions,
	SettleOptions,
	SketchCallbacks,
	SketchContext,
	SketchDefinition,
	SketchEngine,
	SketchOptions,
	SketchPreferences,
	SketchSetup,
	SketchTime,
	SketchViewport,
} from './sketch/define-sketch';
export { defineSketch } from './sketch/define-sketch';
export type { Input, InputActions, InputPointer, InputTouch } from './sketch/input';
export type {
	Quality,
	QualityBudget,
	QualityBudgetOptions,
	QualityGovernor,
} from './sketch/quality';
export type { LabelOptions, LabelTransform, Ui } from './sketch/ui';
export type { WorkerProbe } from './workers/probe-worker';
export type { TaskModule, TaskResult, TaskStage } from './workers/tasks';
