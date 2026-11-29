// Checks of the 4096 texture page, shared by the Playwright tests and the device runner: the
// device takes the size, the texture keeps every mip level in the format that its compressed
// families give, its GPU bytes match the engine's count, the upload spreads over frames, and a
// frame of its 2-texel checker shows both tones with a sharp step.
import type { ReportedMode } from './engine-checks.ts';
import { deviceFamilies, expectedFormats, textureBytes } from './ktx2-checks.ts';

/** The page's result. */
export interface Texture4096Result {
	mode: ReportedMode;
	/** The WebGPU features and WebGL2 extensions that the device reported. */
	features: string[];
	texture: {
		width: number;
		height: number;
		format: string;
		colorSpace: string;
		bytes: number;
		decodedBytes: number;
	};
	uploadFrames: number;
	maxSize: number;
	memoryBytes: number;
	decodedBytes: number;
	draw: {
		width: number;
		height: number;
		dark: number;
		light: number;
		maxStep: number;
		transitions: number;
	};
}

/**
 * What is wrong with the page's result; empty when nothing is. `expectedFormat` overrides the
 * format that the device's families give, for a page that limits them to one family.
 */
export function texture4096Problems(result: Texture4096Result, expectedFormat?: string): string[] {
	const problems: string[] = [];
	const { texture, draw } = result;
	if (result.maxSize !== 4096)
		problems.push(`the device takes ${result.maxSize}-texel textures, not 4096`);
	if (texture.width !== 4096 || texture.height !== 4096)
		problems.push(`the texture is ${texture.width} x ${texture.height}, not 4096 x 4096`);
	if (texture.colorSpace !== 'srgb')
		problems.push(`the texture is ${texture.colorSpace}, not srgb`);
	const webgl2 = result.features.some((name) => /^(WEBGL|EXT)_/.test(name));
	const families = deviceFamilies(result.features);
	// The fixture is opaque, so a device with ETC2 alone takes its RGB format, not the one with alpha.
	const formats = expectedFormats(families, webgl2);
	const expected =
		expectedFormat ?? (formats.uastc === 'etc2-rgba8unorm' ? 'etc2-rgb8unorm' : formats.uastc);
	if (texture.format !== expected)
		problems.push(
			`the texture is ${texture.format}, and ${families.join(' and ') || 'no family'} gives ${expected}`,
		);
	const bytes = textureBytes(texture.format, 4096, 4096, 13);
	if (texture.decodedBytes !== bytes)
		problems.push(
			`the texture estimates ${texture.decodedBytes} bytes, not the ${bytes} of its 13 levels`,
		);
	// The estimate matches the measured allocation when the budget drops no level.
	if (texture.bytes !== texture.decodedBytes)
		problems.push(
			`the texture takes ${texture.bytes} bytes, not its ${texture.decodedBytes} estimate`,
		);
	if (result.memoryBytes < texture.bytes)
		problems.push(`the scene takes ${result.memoryBytes} bytes, less than its texture`);
	if (result.decodedBytes < texture.decodedBytes)
		problems.push(`the scene estimates ${result.decodedBytes} bytes, less than its texture`);
	if (result.uploadFrames < 2)
		problems.push(`the upload took ${result.uploadFrames} frames, not several`);
	if (draw.dark <= draw.width * 0.2 || draw.light <= draw.width * 0.2)
		problems.push(
			`the checker row has ${draw.dark} dark and ${draw.light} light of ${draw.width} pixels`,
		);
	if (draw.maxStep <= 128)
		problems.push(`the largest step between neighbors is ${draw.maxStep}, not a sharp one`);
	// A 4096 checker shows 23 cells across this view; a 2048 one shows twice as many, and an
	// enlarged 2048 one half as many.
	if (draw.transitions < 18 || draw.transitions > 30)
		problems.push(
			`the row crosses ${draw.transitions} cells, not the 23 that a 4096 checker shows`,
		);
	return problems;
}
