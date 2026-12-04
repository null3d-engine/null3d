// The memory figures that the engine's threads publish in the metrics buffer's header while the page
// samples, by name. Each is a 64-bit float, so a total above 4 GiB keeps its value. The sketch
// thread publishes the figures of its scene, and the thread that draws publishes what its GPU
// backend holds. Each is a plain constant, which the bundler writes into the
// code as a number; an enum would ship as an object with every name, in every thread's file.

/** The GPU bytes that every texture takes, with the free layers of their texture arrays. */
export const TextureBytes = 0;
/** The GPU bytes that textures may take: the quality setting `textureMemoryMiB` in bytes. */
export const TextureBudgetBytes = 1;
/** The largest mip levels that the texture memory budget dropped, over every texture. */
export const DroppedLevels = 2;
/** The GPU bytes that every mesh takes: the shared vertex and index buffers and morph deltas. */
export const MeshBytes = 3;
/** The GPU bytes of every texture and renderbuffer that the GPU backend holds. */
export const GpuTextureBytes = 4;
/** The GPU bytes of every buffer and query set that the GPU backend holds. */
export const GpuBufferBytes = 5;
/** The GPU bytes of the layers of 2D texture arrays that hold a texture, without free layers. */
export const MapBytes = 6;
/** The GPU bytes of the cube textures: environment maps and cube backgrounds. */
export const CubeBytes = 7;
/** The GPU bytes of the 3D textures, such as color grading tables. */
export const VolumeBytes = 8;
/**
 * How many times the sketch thread has published its figures. It changes after the figures that it
 * counts, so a reader that sees it unchanged over a measurement knows that no frame published them.
 */
export const Publishes = 9;
/** How many times the thread that draws has published its GPU memory, as `Publishes` counts. */
export const GpuPublishes = 10;
/** The number of figures. */
export const Count = 11;
