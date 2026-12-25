// Small lamps on black whose glow the bloom steadiness test measures. The view shows one pixel of the
// canvas as one unit, `?rows=` units high. With `?dots` it holds a grid of lamps of one pixel, each a
// different part of a texel of bloom's levels away from the texels' centers, and only the level of
// 128 texels glows. `?bright=` draws that grid with round lamps of that radius in pixels, which give
// off `?light=` times white and lie at different parts of a pixel. `?discs=` draws the grid with
// discs that grow from one to the next and give off so many times white, with a glow of the same
// strength for any light. `?patches=` draws it with one patch that gives off so many times white at its
// brightest, whose light changes from pixel to pixel, at different parts of a pixel. Without any of these, one round lamp with a soft rim stands in
// the middle, or at `?across=` and `?down=` from the top left as shares of the view, or with
// `?corners` in each corner. It takes a fixed share of the view, and bloom keeps its default weights.
// `?effect=` shows only what a custom effect reads of that level of the chain, and `?flat` fills the
// view with white. `?scale=` fixes the render scale. A page's message 'scale' changes it and lets it drop to
// a half, as the adaptive scale may. `?size=64` takes Low's bloomSize.
//
// The module uses no type annotations: an address whose last value holds a dot, such as scale=0.5,
// makes the dev server read the module as JavaScript.
import { defineSketch } from '@null3d/engine';
import {
	DISC_LIGHT,
	DOT_LIGHT,
	discPlaces,
	discRadius,
	dotPlaces,
	LAMP_RADIUS,
	PATCH_HALF,
	shiftOf,
} from '../../lib/bloom-dots';

const params = new URL(import.meta.url).searchParams;
const rows = Number(params.get('rows'));
const scale = Number(params.get('scale') ?? 1);

// The lamp's light falls to zero at its rim, so its whole light stays as the pixels grow.
const softLamp = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let away = length(input.uv * 2.0 - 1.0);
    let light = max(1.0 - away * away, 0.0);
    s.baseColor = vec3f(0.0);
    s.emissive *= light * light;
    return s;
}
`;

// Light from 0.3 to 1 of the patch's brightest, which runs smoothly from the value of one pixel-wide
// cell to the next.
const cloudLight = /* wgsl */ `
fn cell(at: vec2f) -> f32 {
    return 0.3 + 0.7 * fract(sin(dot(at, vec2f(12.9898, 78.233))) * 437.5453);
}
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let at = input.uv * 40.0;
    let low = floor(at);
    let part = at - low;
    let top = mix(cell(low), cell(low + vec2f(1.0, 0.0)), part.x);
    let bottom = mix(cell(low + vec2f(0.0, 1.0)), cell(low + vec2f(1.0, 1.0)), part.x);
    s.baseColor = vec3f(0.0);
    s.emissive *= mix(top, bottom, part.y);
    return s;
}
`;

const glowAlone = /* wgsl */ `
fn effect(input: EffectInput) -> vec4f {
    return vec4f(effectBloom(input.uv), 1.0);
}
`;

export default defineSketch(({ scene, materials, geometry, post, quality, page }) => {
	quality.set({ minRenderScale: scale, maxRenderScale: scale, governor: false });
	page.onMessage((name, value) => {
		if (name === 'scale' && typeof value === 'number')
			quality.set({ minRenderScale: 0.5, maxRenderScale: value });
	});
	quality.set({ bloomSize: params.get('size') === '64' ? 64 : 512 });
	const bright = Number(params.get('bright') ?? 0);
	const discs = Number(params.get('discs') ?? 0);
	const patches = Number(params.get('patches') ?? 0);
	const dots = params.has('dots') || patches + bright + discs > 0;
	const effect = params.get('effect');
	// Each view's glow stays below white, and its far parts well above a pixel's last step. The glow is
	// off the picture where an effect shows its level alone.
	let intensity = 3;
	if (effect) intensity = 1e-4;
	else if (discs) intensity = (0.03 * DISC_LIGHT) / Math.min(discs, 1.5 * DISC_LIGHT);
	else if (patches) intensity = 0.01;
	else if (bright) intensity = 0.1;
	else if (dots) intensity = 4;
	post.set({
		toneMapping: 'none',
		bloom: {
			blend: 'add',
			intensity,
			...(dots && { weights: [0, 0, 1] }),
		},
	});
	if (effect) post.addEffect({ wgsl: glowAlone, bloomLevel: Number(effect) });
	scene.setBackground(params.has('flat') ? '#ffffff' : '#000000');
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			height: rows,
			position: [0, 0, rows],
			target: [0, 0, 0],
			near: 1,
			far: 2 * rows,
		}),
	);
	if (params.has('flat')) return;
	if (!dots) {
		const side = 2 * LAMP_RADIUS * rows;
		const mesh = geometry.box({ width: side, height: side, depth: 1 });
		const material = materials.shader({
			wgsl: softLamp,
			emissive: '#ffffff',
			// A single level spreads the lamp's light less than the whole chain does.
			emissiveIntensity: effect ? DOT_LIGHT : 3 * DOT_LIGHT,
		});
		const [low, high] = [0.03, 0.97];
		const places = params.has('corners')
			? [low, high].flatMap((down) => [low, high].map((across) => ({ across, down })))
			: [{ across: Number(params.get('across') ?? 0.5), down: Number(params.get('down') ?? 0.5) }];
		for (const { across, down } of places)
			scene.createMesh({
				mesh,
				material,
				position: [(across - 0.5) * rows, (0.5 - down) * rows, 0],
			});
		return;
	}
	const light = {
		color: '#000000',
		roughness: 1,
		emissive: '#ffffff',
		emissiveIntensity: discs || (bright ? Number(params.get('light')) : DOT_LIGHT),
	};
	const material = patches
		? materials.shader({
				wgsl: cloudLight,
				emissive: '#ffffff',
				emissiveIntensity: patches,
			})
		: materials.standard(light);
	const ball = (radius = 1) => geometry.sphere({ radius, widthSegments: 32, heightSegments: 16 });
	const side = patches ? 2 * PATCH_HALF : 1;
	const shared = bright ? ball(bright) : geometry.box({ width: side, height: side, depth: 1 });
	(discs ? discPlaces() : dotPlaces(rows)).forEach(([x, y], k) => {
		const [right, down] = bright || patches ? shiftOf(k) : [0, 0];
		scene.createMesh({
			mesh: discs ? ball(discRadius(k)) : shared,
			material,
			position: [x + 0.5 + right - rows / 2, rows / 2 - y - 0.5 - down, 0],
		});
	});
});
