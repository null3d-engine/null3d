// The neon street's pictures, drawn in code on canvases in the sketch worker: the signs' words as
// neon tubes, the posters on its walls, and the paint and puddles that its decals lay on the road.
import type { SketchContext, Texture } from '@null3d/engine';

/** One sign: blade signs hang out from the wall and read top to bottom; flat ones read across. */
export interface SignArt {
	word: string;
	blade: boolean;
}

/** The size of a blade sign's tile and a flat sign's tile in the atlas, in texels. */
const BLADE = [128, 384] as const;
const FLAT = [512, 128] as const;
const ATLAS = 1024;

/**
 * Draws every sign's word in one atlas: the sharp tube in red and its soft glow in green, so one
 * texture serves any colour and a tap can change a sign's colour with no new texture. Returns the
 * texture and each sign's rectangle in it, as u0, v0, u1, v1.
 */
export function signAtlas(textures: SketchContext['textures'], signs: readonly SignArt[]): { texture: Texture; rects: Float32Array } {
	const canvas = new OffscreenCanvas(ATLAS, ATLAS);
	const g = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
	g.fillStyle = '#000';
	g.fillRect(0, 0, ATLAS, ATLAS);
	const rects = new Float32Array(signs.length * 4);
	let x = 0;
	let y = 0;
	let row = 0;
	signs.forEach((sign, i) => {
		const [w, h] = sign.blade ? BLADE : FLAT;
		if (x + w > ATLAS) {
			x = 0;
			y += row;
			row = 0;
		}
		row = Math.max(row, h);
		g.save();
		g.translate(x, y);
		g.beginPath();
		g.rect(0, 0, w, h);
		g.clip();
		g.filter = 'blur(7px)';
		tubes(g, sign, w, h, 'rgb(0,255,0)', 12);
		g.filter = 'none';
		g.globalCompositeOperation = 'lighter';
		tubes(g, sign, w, h, 'rgb(255,0,0)', 3.5);
		g.restore();
		// The canvas's last row is v = 0, so a tile's top edge is its larger v.
		rects.set([x / ATLAS, 1 - (y + h) / ATLAS, (x + w) / ATLAS, 1 - y / ATLAS], i * 4);
		x += w;
	});
	return { texture: textures.fromCanvas(canvas, { colorSpace: 'linear', anisotropy: 4 }), rects };
}

/** Strokes a sign's frame and word, or the logo's cube, as tubes of one width. */
function tubes(g: OffscreenCanvasRenderingContext2D, sign: SignArt, w: number, h: number, style: string, width: number) {
	g.strokeStyle = style;
	g.lineWidth = width;
	g.lineJoin = 'round';
	g.lineCap = 'round';
	g.beginPath();
	g.roundRect(8, 8, w - 16, h - 16, 14);
	g.stroke();
	if (sign.word === 'CUBE') {
		const cx = w / 2;
		const cy = h / 2;
		const s = 40;
		g.beginPath();
		g.moveTo(cx, cy - s);
		g.lineTo(cx + s * 0.87, cy - s / 2);
		g.lineTo(cx + s * 0.87, cy + s / 2);
		g.lineTo(cx, cy + s);
		g.lineTo(cx - s * 0.87, cy + s / 2);
		g.lineTo(cx - s * 0.87, cy - s / 2);
		g.closePath();
		g.moveTo(cx, cy);
		g.lineTo(cx, cy + s);
		g.moveTo(cx, cy);
		g.lineTo(cx + s * 0.87, cy - s / 2);
		g.moveTo(cx, cy);
		g.lineTo(cx - s * 0.87, cy - s / 2);
		g.stroke();
		return;
	}
	g.font = `bold ${sign.blade ? 64 : 76}px sans-serif`;
	g.textAlign = 'center';
	g.textBaseline = 'middle';
	if (sign.blade) {
		const step = (h - 60) / sign.word.length;
		for (let i = 0; i < sign.word.length; i++) g.strokeText(sign.word[i], w / 2, 34 + step * (i + 0.5));
	} else g.strokeText(sign.word, w / 2, h / 2 + 4);
}

/** The posters pasted on the street's walls: bills for gigs and films, each a canvas of its own. */
const POSTERS = [
	{ top: 'NIGHT', bottom: 'MARKET', ink: '#ff3fa4', paper: '#f1e6cf', shape: 0 },
	{ top: 'NEON', bottom: 'DREAMS', ink: '#3ff0ff', paper: '#1b1530', shape: 1 },
	{ top: 'LIVE', bottom: 'TONIGHT', ink: '#ffb030', paper: '#2a0f18', shape: 2 },
	{ top: 'RAIN', bottom: 'CITY', ink: '#9a6bff', paper: '#e9eef2', shape: 3 },
] as const;
export const POSTER_KINDS = POSTERS.length;

/** A poster's picture: a bold shape and two words, worn at the edges. */
export function posterTexture(textures: SketchContext['textures'], kind: number, seed: number): Texture {
	const p = POSTERS[kind % POSTERS.length];
	const w = 256;
	const h = 360;
	const canvas = new OffscreenCanvas(w, h);
	const g = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
	g.fillStyle = p.paper;
	g.fillRect(8, 8, w - 16, h - 16);
	g.fillStyle = p.ink;
	g.strokeStyle = p.ink;
	g.lineWidth = 10;
	if (p.shape === 0) {
		g.beginPath();
		g.arc(w / 2, 150, 70, 0, Math.PI * 2);
		g.fill();
	} else if (p.shape === 1) {
		for (let i = 0; i < 6; i++) {
			g.beginPath();
			g.arc(w / 2, 150, 20 + i * 14, Math.PI, 0);
			g.stroke();
		}
	} else if (p.shape === 2) {
		g.beginPath();
		g.moveTo(w / 2, 70);
		g.lineTo(w / 2 + 80, 220);
		g.lineTo(w / 2 - 80, 220);
		g.closePath();
		g.fill();
	} else {
		for (let i = 0; i < 9; i++) g.fillRect(40 + i * 20, 90 + ((i * 37) % 60), 10, 130 - ((i * 37) % 60));
	}
	g.textAlign = 'center';
	g.font = 'bold 44px sans-serif';
	g.fillText(p.top, w / 2, 280);
	g.font = 'bold 30px sans-serif';
	g.fillText(p.bottom, w / 2, 322);
	// Torn, rain-soaked edges: bites out of the paper's border.
	g.globalCompositeOperation = 'destination-out';
	let s = seed * 9301 + 49297;
	const rand = () => {
		s = (s * 9301 + 49297) % 233280;
		return s / 233280;
	};
	for (let i = 0; i < 40; i++) {
		const edge = Math.floor(rand() * 4);
		const t = rand();
		const x = edge === 0 ? t * w : edge === 1 ? w - 4 : edge === 2 ? t * w : 4;
		const y = edge === 0 ? 4 : edge === 1 ? t * h : edge === 2 ? h - 4 : t * h;
		g.beginPath();
		g.arc(x, y, 4 + rand() * 12, 0, Math.PI * 2);
		g.fill();
	}
	return textures.fromCanvas(canvas, { anisotropy: 4 });
}

/** A zebra crossing's stripes across a white-painted band, as alpha. */
export function stripeTexture(textures: SketchContext['textures']): Texture {
	const w = 64;
	const h = 8;
	const data = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const at = (y * w + x) * 4;
			const on = (x % 16) < 9 ? 1 : 0;
			data[at] = data[at + 1] = data[at + 2] = 235;
			data[at + 3] = Math.round(on * 220);
		}
	return textures.fromData({ width: w, height: h, data, colorSpace: 'srgb', mipmaps: true });
}

/** A soft, uneven blob for a puddle, as alpha. */
export function puddleTexture(textures: SketchContext['textures']): Texture {
	const n = 64;
	const data = new Uint8Array(n * n * 4);
	for (let y = 0; y < n; y++)
		for (let x = 0; x < n; x++) {
			const u = (x / (n - 1)) * 2 - 1;
			const v = (y / (n - 1)) * 2 - 1;
			const a = Math.atan2(v, u);
			const r = Math.hypot(u, v) / (0.78 + 0.12 * Math.sin(a * 3 + 1) + 0.06 * Math.sin(a * 7));
			const alpha = 1 - Math.min(1, Math.max(0, (r - 0.8) / 0.2));
			const at = (y * n + x) * 4;
			data[at] = data[at + 1] = data[at + 2] = 255;
			data[at + 3] = Math.round(alpha * 255);
		}
	return textures.fromData({ width: n, height: n, data, colorSpace: 'srgb', mipmaps: true });
}

/** Words painted on the road, such as SLOW, tall and narrow as a driver reads them. */
export function roadWordTexture(textures: SketchContext['textures'], word: string): Texture {
	const w = 128;
	const h = 384;
	const canvas = new OffscreenCanvas(w, h);
	const g = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
	g.fillStyle = 'rgba(235, 232, 220, 0.9)';
	// Road words stretch along the way a driver reads them, so each letter is tall and narrow.
	g.save();
	g.scale(1, 2.4);
	g.textAlign = 'center';
	g.font = 'bold 54px sans-serif';
	for (let i = 0; i < word.length; i++) g.fillText(word[i], w / 2, 40 + i * 30);
	g.restore();
	return textures.fromCanvas(canvas, { anisotropy: 8 });
}
