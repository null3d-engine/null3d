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

/**
 * The settings of a scene's canvas: the browser's own `format`, or for a `brightest` value past 1
 * the format and the tone mapping that show light brighter than white. A transparent canvas
 * composites with premultiplied alpha; any other ignores alpha.
 */
export function canvasSettings(
	device: GPUDevice,
	format: GPUTextureFormat,
	transparent: boolean,
	brightest: number,
): GPUCanvasConfiguration {
	const alphaMode = transparent ? 'premultiplied' : 'opaque';
	if (brightest <= 1) return { device, format, alphaMode };
	return { device, format: EXTENDED_FORMAT, alphaMode, toneMapping: { mode: 'extended' } };
}
