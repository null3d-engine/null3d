// The GPU path that a start will draw with, as far as the page can tell before the probe worker has
// answered. Each path has a core of its own, so the core's download needs the path, and waiting for
// the whole probe would delay it.
import type { GpuPath } from '../shared/tier';
import type { GpuSwitch } from './switches';

/** What decides the path besides the browser's adapter. */
export interface PathWishes {
	/** The path that a switch or the page's option names. */
	wanted: GpuSwitch;
	/** True when an earlier start failed on WebGPU, so WebGL2 comes first. */
	webgl2First: boolean;
	/** Tells whether the build holds the shaders of a path. */
	ships: (path: GpuPath) => boolean;
	powerPreference?: 'high-performance' | 'low-power';
}

/**
 * The path whose core the page downloads first. It asks the browser for an adapter only when nothing
 * else decides. The probe worker can still turn the start to the other path, whose core then
 * downloads in its place.
 */
export async function expectedPath(
	{ wanted, webgl2First, ships, powerPreference }: PathWishes,
	gpu: GPU | undefined = globalThis.navigator?.gpu,
): Promise<GpuPath> {
	if (!ships('webgl2')) return 'webgpu';
	if (!ships('webgpu') || wanted === 'webgl2' || webgl2First) return 'webgl2';
	if (wanted !== 'auto') return 'webgpu';
	const adapter = await gpu
		?.requestAdapter({ featureLevel: 'compatibility', powerPreference })
		.catch(() => null);
	return adapter ? 'webgpu' : 'webgl2';
}
