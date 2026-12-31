// GPU particle systems for null3D sketches: emitters with shapes, rates, bursts and sub-emitters
// that fill the engine's particle buffers, and particle textures made in code. The GPU moves each
// particle in closed form, so no pass simulates them, and the same systems run on WebGPU and WebGL2.
import { checkAddonVersion } from '@null3d/engine/version';
import { VERSION } from './version';

checkAddonVersion('@null3d/particles', VERSION);

export type { HeatShimmer, HeatShimmerOptions, HotAir } from './heat';
export { createHeatShimmer } from './heat';
export type { LeafOutline, LeafShape } from './leaf-mesh';
export type {
	LaidLeaf,
	LeafCrown,
	LeafGround,
	LeafStone,
	LeafWater,
	LeafWind,
	Leaves,
	LeavesOptions,
} from './leaves';
export { createLeaves } from './leaves';
export type {
	EmitterShape,
	ParticleBurst,
	ParticleLights,
	ParticleRange,
	ParticleSystemOptions,
	SubEmitter,
} from './system';
export { createParticles, ParticleSystem } from './system';
export type { ParticleTexture, ParticleTextureOptions } from './textures';
export { particleTextures } from './textures';
