// The canvas format and settings that show light brighter than white.

/** The canvas format that holds light brighter than white. */
export const EXTENDED_FORMAT = 'rgba16float' satisfies GPUTextureFormat;

/**
 * True when this browser's canvas shows light brighter than white. A browser that knows the setting
 * reads it as it configures the canvas, and one that does not never touches it.
 */
export function showsExtended(context: GPUCanvasContext, device: GPUDevice): boolean {
	let read = false;
	const toneMapping = {
		get mode(): GPUCanvasToneMappingMode {
			read = true;
			return 'extended';
		},
	};
	try {
		context.configure({ device, format: EXTENDED_FORMAT, toneMapping });
	} catch {
		return false;
	}
	return read;
}
