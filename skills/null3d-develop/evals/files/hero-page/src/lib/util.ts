// Small helpers that every module shares. Nothing here touches the DOM or the renderer.

export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (e0: number, e1: number, x: number) => {
	const t = clamp((x - e0) / (e1 - e0), 0, 1);
	return t * t * (3 - 2 * t);
};

// Frame-rate-independent easing. `remaining` is the fraction left after one second, so the
// motion feels the same at 60 Hz and at 120 Hz.
export const easeFactor = (dt: number, remaining: number) => 1 - remaining ** dt;

// Shortest turn from angle a to angle b.
export const angleLerp = (a: number, b: number, t: number) => {
	let d = (b - a) % (Math.PI * 2);
	if (d > Math.PI) d -= Math.PI * 2;
	if (d < -Math.PI) d += Math.PI * 2;
	return a + d * t;
};

// A deterministic generator (mulberry32). The same seed gives the same city on every visit,
// which is what lets the generation cache return exactly what generation returns.
export function mulberry32(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), state | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type StoreKind = 'localStorage' | 'sessionStorage';

// Storage throws in some private modes and in previews. A missing store is a normal state.
export const store = {
	get(kind: StoreKind, key: string) {
		try {
			return window[kind].getItem(key);
		} catch {
			return null;
		}
	},
	set(kind: StoreKind, key: string, value: string) {
		try {
			window[kind].setItem(key, value);
		} catch {}
	},
	remove(kind: StoreKind, key: string) {
		try {
			window[kind].removeItem(key);
		} catch {}
	},
};

const HTML_ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

// Escapes text for HTML content and for attribute values in double quotes.
export const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]);

export const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
export const fmtCompact = (n: number) =>
	n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : fmt(n);
