import { expect, test } from 'bun:test';
import { canvasSettings, showsExtended } from './extended-canvas';
import { fromHalfRows } from './extended-readback';

const device = {} as GPUDevice;
/** A canvas whose browser reads the settings that `reads` names, as WebIDL converts a dictionary. */
const canvas = (reads: (settings: GPUCanvasConfiguration) => void) =>
	({ configure: reads }) as unknown as GPUCanvasContext;

test('a browser that reads the tone mapping shows light past white', () => {
	expect(
		showsExtended(
			canvas((settings) => void settings.toneMapping?.mode),
			device,
		),
	).toBe(true);
	expect(
		showsExtended(
			canvas((settings) => void settings.format),
			device,
		),
	).toBe(false);
	expect(
		showsExtended(
			canvas(() => {
				throw new TypeError('the format is not a canvas format');
			}),
			device,
		),
	).toBe(false);
});

test('a canvas for light past white asks the browser to show it, and any other stays as it was', () => {
	const plain = { device, format: 'bgra8unorm', alphaMode: 'opaque' } as const;
	expect(canvasSettings(device, 'bgra8unorm', false, 1)).toEqual(plain);
	expect(canvasSettings(device, 'bgra8unorm', true, 4)).toEqual({
		device,
		format: 'rgba16float',
		alphaMode: 'premultiplied',
		toneMapping: { mode: 'extended' },
	});
});

test('a readback of half floats keeps the hue of light past white, and gives its brightest channel', () => {
	// Two rows of one pixel, each padded to 16 bytes: 0.5, 1, 2 and 1, then 0, 1.5, 0.25 and 4.
	const halves = new Uint16Array(16);
	halves.set([0x3800, 0x3c00, 0x4000, 0x3c00], 0);
	halves.set([0x0000, 0x3e00, 0x3400, 0x4400], 8);
	const { pixels, brightest } = fromHalfRows(new Uint8Array(halves.buffer), 16, 1, 2);
	expect([...pixels]).toEqual([64, 128, 255, 255, 0, 255, 43, 255]);
	// The alpha of 4 is no light.
	expect(brightest).toBe(2);
});
