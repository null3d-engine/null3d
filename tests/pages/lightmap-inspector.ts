// A development-only page that shows a light map's two payloads as a bake wrote them. It reads a
// light map file from `?map=` (relative to this page), parses it with the engine's own reader at
// padding 0, draws the radiance and the direction vectors with a legend, and reports the counts
// that find a stale or missing direction: the byte size, the zero-length texels, and the share
// whose y axis points down. It also shows the development warning that the reader raises for a
// zero-length direction. The page is in tests/pages and is never part of a production engine
// bundle.
import {
	directionStats,
	type LightMapEncoding,
	readBakedLight,
	readLightMapPayloads,
} from '../../packages/engine/src/scene/baked-light';
import { halfToFloat } from '../../packages/engine/src/scene/half-float';
import { run } from './lib/result';

/** The result that the test reads. */
interface InspectorResult {
	radiance: { width: number; height: number; encoding: LightMapEncoding; bytes: number };
	direction?: {
		width: number;
		height: number;
		bytes: number;
		declaredBytes: number;
	};
	texels: number;
	zero: number;
	zeroShare: number;
	down: number;
	downShare: number;
	badCells: number;
	warnings: string[];
	error?: string;
}

const CELL = 28;

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, id: string) => {
	const found = document.getElementById(id);
	if (!found) throw new Error(`the page has no #${id}`);
	return found as HTMLElementTagNameMap[K];
};

/** The sRGB value of a linear light value, for the canvas that shows an rgba16float radiance. */
function linearToSrgb(value: number): number {
	const c = Math.min(1, Math.max(0, value));
	return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

/** Paints the radiance at one canvas pixel a texel. */
function drawRadiance(
	canvas: HTMLCanvasElement,
	width: number,
	height: number,
	encoding: LightMapEncoding,
	radiance: Uint8Array,
): void {
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('the page has no 2D canvas context');
	const image = context.createImageData(width, height);
	const view = new DataView(radiance.buffer, radiance.byteOffset, radiance.byteLength);
	for (let texel = 0; texel < width * height; texel++) {
		const at = texel * 4;
		if (encoding === 'rgb8') {
			image.data[at] = radiance[texel * 3] as number;
			image.data[at + 1] = radiance[texel * 3 + 1] as number;
			image.data[at + 2] = radiance[texel * 3 + 2] as number;
		} else {
			for (let c = 0; c < 3; c++)
				image.data[at + c] = Math.round(
					255 * linearToSrgb(halfToFloat(view.getUint16(texel * 8 + c * 2, true))),
				);
		}
		image.data[at + 3] = 255;
	}
	context.putImageData(image, 0, 0);
}

/** Paints one arrow for each direction texel, with the bad texels marked. */
function drawDirection(
	canvas: HTMLCanvasElement,
	width: number,
	height: number,
	direction: Int8Array,
): number {
	canvas.width = width * CELL;
	canvas.height = height * CELL;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('the page has no 2D canvas context');
	context.fillStyle = '#111820';
	context.fillRect(0, 0, canvas.width, canvas.height);
	let bad = 0;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const at = (y * width + x) * 3;
			const vx = direction[at] as number;
			const vy = direction[at + 1] as number;
			const vz = direction[at + 2] as number;
			const cellX = x * CELL;
			const cellY = y * CELL;
			const cx = cellX + CELL / 2;
			const cy = cellY + CELL / 2;
			const zero = vx === 0 && vy === 0 && vz === 0;
			const down = vy < 0;
			bad += zero || down ? 1 : 0;
			if (zero) {
				context.fillStyle = 'rgba(255, 0, 255, 0.22)';
				context.fillRect(cellX + 1, cellY + 1, CELL - 2, CELL - 2);
				context.strokeStyle = '#ff00ff';
				context.lineWidth = 2;
				context.beginPath();
				context.moveTo(cellX + 7, cellY + 7);
				context.lineTo(cellX + CELL - 7, cellY + CELL - 7);
				context.moveTo(cellX + CELL - 7, cellY + 7);
				context.lineTo(cellX + 7, cellY + CELL - 7);
				context.stroke();
			} else {
				const red = Math.round((vx + 127) / 2);
				const green = Math.round((vy + 127) / 2);
				const blue = Math.round((vz + 127) / 2);
				context.fillStyle = `rgba(${red}, ${green}, ${blue}, 0.18)`;
				context.fillRect(cellX + 1, cellY + 1, CELL - 2, CELL - 2);
				const along = Math.min(1, Math.hypot(vx, vy) / 127) * (CELL / 2 - 4);
				const dx = (vx / 127) * along;
				const dy = (-vy / 127) * along;
				context.strokeStyle = `rgb(${red}, ${green}, ${blue})`;
				context.lineWidth = 2;
				context.beginPath();
				context.moveTo(cx - dx, cy - dy);
				context.lineTo(cx + dx, cy + dy);
				context.stroke();
				const angle = Math.atan2(dy, dx);
				context.beginPath();
				context.moveTo(cx + dx, cy + dy);
				context.lineTo(cx + dx - 5 * Math.cos(angle - 0.5), cy + dy - 5 * Math.sin(angle - 0.5));
				context.moveTo(cx + dx, cy + dy);
				context.lineTo(cx + dx - 5 * Math.cos(angle + 0.5), cy + dy - 5 * Math.sin(angle + 0.5));
				context.stroke();
			}
			if (down) {
				context.strokeStyle = '#ff4040';
				context.lineWidth = 3;
				context.strokeRect(cellX + 1.5, cellY + 1.5, CELL - 3, CELL - 3);
			}
		}
	return bad;
}

run('lightmap-inspector', async () => {
	const params = new URLSearchParams(location.search);
	const source = new URL(params.get('map') ?? './assets/light/bad-direction.json', location.href);
	const stats = element('pre', 'stats');
	const faults = element('pre', 'faults');
	const warnings: string[] = [];
	const original = console.warn;
	console.warn = (...args: unknown[]) => {
		warnings.push(args.map(String).join(' '));
		original(...args);
	};
	try {
		const text = await (await fetch(source)).text();
		const file = readBakedLight(text, 'light-map');
		if (file.kind !== 'light-map') throw new Error('the file is not a light map');
		const radianceUrl = new URL(file.radianceFile, source);
		const directionUrl =
			file.directionFile === undefined ? undefined : new URL(file.directionFile, source);
		const [radiance, direction] = await Promise.all([
			(await fetch(radianceUrl)).arrayBuffer(),
			directionUrl === undefined ? undefined : (await fetch(directionUrl)).arrayBuffer(),
		]);
		const radianceBytes = file.width * file.height * (file.encoding === 'rgb8' ? 3 : 8);
		drawRadiance(
			element('canvas', 'radiance'),
			file.width,
			file.height,
			file.encoding,
			new Uint8Array(radiance),
		);
		element('p', 'radiance-note').textContent =
			`${file.width} x ${file.height} ${file.encoding}, ${radianceBytes} bytes`;
		const result: InspectorResult = {
			radiance: {
				width: file.width,
				height: file.height,
				encoding: file.encoding,
				bytes: radianceBytes,
			},
			texels: 0,
			zero: 0,
			zeroShare: 0,
			down: 0,
			downShare: 0,
			badCells: 0,
			warnings,
		};
		if (direction === undefined) {
			stats.textContent = 'the map has no direction payload';
		} else {
			const map = readLightMapPayloads(
				file,
				radiance,
				direction,
				[file.directionWidth, file.directionHeight],
				0,
			);
			const counts = directionStats(map.direction as Int8Array);
			const bytes = map.direction?.byteLength ?? 0;
			result.direction = {
				width: file.directionWidth,
				height: file.directionHeight,
				bytes,
				declaredBytes: file.directionWidth * file.directionHeight * 3,
			};
			result.texels = counts.texels;
			result.zero = counts.zero;
			result.zeroShare = counts.texels === 0 ? 0 : counts.zero / counts.texels;
			result.down = counts.down;
			result.downShare = counts.texels === 0 ? 0 : counts.down / counts.texels;
			result.badCells = drawDirection(
				element('canvas', 'direction'),
				file.directionWidth,
				file.directionHeight,
				map.direction as Int8Array,
			);
			stats.textContent = [
				`radiance ${file.width} x ${file.height} ${file.encoding}, ${radianceBytes} bytes`,
				`direction ${file.directionWidth} x ${file.directionHeight}, ${bytes} bytes (declared ${result.direction.declaredBytes})`,
				`zero length ${counts.zero} of ${counts.texels} (${(result.zeroShare * 100).toFixed(1)}%)`,
				`points down ${counts.down} of ${counts.texels} (${(result.downShare * 100).toFixed(1)}%)`,
			].join('\n');
			if (warnings.length > 0) faults.textContent = warnings.join('\n');
			else if (counts.zero === 0 && counts.down === 0) faults.textContent = 'no direction fault';
		}
		return { ...result };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		stats.textContent = message;
		faults.textContent = message;
		return {
			radiance: { width: 0, height: 0, encoding: 'rgb8', bytes: 0 },
			texels: 0,
			zero: 0,
			zeroShare: 0,
			down: 0,
			downShare: 0,
			badCells: 0,
			warnings,
			error: message,
		};
	} finally {
		console.warn = original;
	}
});
