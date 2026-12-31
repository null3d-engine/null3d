// The memory figures that the engine's threads publish in the metrics buffer's header while the page
// samples, by name. Each is a 64-bit float, so a total above 4 GiB keeps its value. The sketch
// thread publishes the figures of its scene, and the thread that draws publishes what its GPU
// backend holds. Each is a plain constant, which the bundler writes into the
// code as a number; an enum would ship as an object with every name, in every thread's file.

/** The GPU bytes that every texture takes, with the free layers of their texture arrays. */
export const TextureBytes = 0;
/** The GPU bytes that textures may take: the quality setting `textureMemoryMiB` in bytes, or `Infinity`. */
export const TextureBudgetBytes = 1;
/** The largest mip levels that the texture memory budget dropped, over every texture. */
export const DroppedLevels = 2;
/** The GPU bytes that every mesh takes: the shared vertex and index buffers and morph deltas. */
export const MeshBytes = 3;
/** The GPU bytes of every texture and renderbuffer that the GPU backend holds. */
export const GpuTextureBytes = 4;
/** The GPU bytes of every buffer and query set that the GPU backend holds. */
export const GpuBufferBytes = 5;
/** The GPU bytes that meshes may take: the setting `geometryMemoryMiB` in bytes, or `Infinity`. */
export const MeshLimitBytes = 6;
/** The levels of detail that the geometry memory limit dropped, over every mesh. */
export const DroppedMeshLevels = 7;
/** The GPU bytes that the newest frame's shadow maps take, with the kept maps of still casters. */
export const ShadowBytes = 8;
/** The GPU bytes that they may take: the setting `shadowMemoryMiB` in bytes, or `Infinity`. */
export const ShadowLimitBytes = 9;
/** The pixels of the canvas's drawing buffer. */
export const Pixels = 10;
/** The most pixels that it may have: the setting `maxPixels`, or `Infinity`. */
export const PixelLimit = 11;
/** The GPU bytes that the shadow maps of the newest frame would take without their limit. */
export const ShadowWantedBytes = 12;
/** The GPU bytes of the layers of 2D texture arrays that hold a texture, without free layers. */
export const MapBytes = 13;
/** The GPU bytes of the cube textures: environment maps and cube backgrounds. */
export const CubeBytes = 14;
/** The GPU bytes of the 3D textures, such as color grading tables. */
export const VolumeBytes = 15;
/**
 * How many times the sketch thread has published its figures. It changes after the figures that it
 * counts, so a reader that sees it unchanged over a measurement knows that no frame published them.
 */
export const Publishes = 16;
/** How many times the thread that draws has published its GPU memory, as `Publishes` counts. */
export const GpuPublishes = 17;
/**
 * The GPU bytes that the meshes would take without their limit, with the stages that wait, and
 * without the room that their buffers keep to grow.
 */
export const MeshWantedBytes = 18;
/** The GPU bytes that the textures would take without their limit, and without free layers. */
export const TextureWantedBytes = 19;
/** The bytes of the finer stages of models that a view asked for and that wait for the limit's room. */
export const MeshWaitingBytes = 20;
/** The number of figures. */
export const Count = 21;
