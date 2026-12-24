// An OpenEXR file of 32-bit floats with no compression, which holds each pixel's light exactly. Tests
// use it to compare an environment from a file with one from the same pixels. The header holds only
// the attributes that the engine's reader and the asset tool need.

/** Makes the file of an image of linear light, three numbers per pixel, the top row first. */
export function floatExr(
	width: number,
	height: number,
	light: Float32Array,
): Uint8Array<ArrayBuffer> {
	const text = new TextEncoder();
	const int = (...values: number[]) => new Uint8Array(Int32Array.from(values).buffer);
	const attribute = (name: string, type: string, value: Uint8Array) => [
		text.encode(`${name}\0${type}\0`),
		int(value.length),
		value,
	];
	// Each channel: its name, the type number of floats, four bytes of flags, and no subsampling.
	const channels = ['B', 'G', 'R'].flatMap((name) => [text.encode(`${name}\0`), int(2, 0, 1, 1)]);
	const window = int(0, 0, width - 1, height - 1);
	const header = joined([
		Uint8Array.of(0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0),
		...attribute('channels', 'chlist', joined([...channels, Uint8Array.of(0)])),
		...attribute('compression', 'compression', Uint8Array.of(0)),
		...attribute('dataWindow', 'box2i', window),
		...attribute('displayWindow', 'box2i', window),
		Uint8Array.of(0),
	]);
	const rowBytes = 3 * 4 * width;
	const offsets = new BigUint64Array(height);
	const rows: Uint8Array[] = [];
	for (let y = 0; y < height; y++) {
		offsets[y] = BigInt(header.length + 8 * height + y * (8 + rowBytes));
		const row = new Float32Array(3 * width);
		for (let x = 0; x < width; x++)
			for (let channel = 0; channel < 3; channel++)
				row[channel * width + x] = light[3 * (y * width + x) + 2 - channel] as number;
		rows.push(int(y, rowBytes), new Uint8Array(row.buffer));
	}
	return joined([header, new Uint8Array(offsets.buffer), ...rows]);
}

/** The parts' bytes, one after another. */
function joined(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}
