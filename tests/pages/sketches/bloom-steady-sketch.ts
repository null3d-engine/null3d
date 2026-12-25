// Small lamps on black whose glow the bloom steadiness test measures. The view shows one pixel of the
// canvas as one unit, `?rows=` units high. With `?dots` it holds a grid of lamps of one pixel, each a
// different part of a texel of bloom's levels away from the texels' centers, and only the level of
// 128 texels glows. `?bright=` draws that grid with round lamps of that radius in pixels, which give
// off as much light as a sun and lie at different parts of a pixel. Without either, one round lamp
// with a soft rim stands in the middle, of a fixed share of the view, and bloom keeps its default
// weights. `?scale=` fixes the render scale, which a page's message 'scale' changes, and `?size=64`
// takes Low's bloomSize.
//
// The module uses no type annotations: an address whose last value holds a dot, such as scale=0.5,
// makes the dev server read the module as JavaScript.
import { defineSketch } from '@null3d/engine';
import { BRIGHT_LIGHT, DOT_LIGHT, dotPlaces, LAMP_RADIUS, shiftOf } from '../../lib/bloom-dots';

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

export default defineSketch(({ scene, materials, geometry, post, quality, page }) => {
	quality.set({ minRenderScale: scale, maxRenderScale: scale, governor: false });
	page.onMessage((name, value) => {
		if (name === 'scale' && typeof value === 'number')
			quality.set({ minRenderScale: value, maxRenderScale: value });
	});
	quality.set({ bloomSize: params.get('size') === '64' ? 64 : 512 });
	const bright = Number(params.get('bright') ?? 0);
	const dots = params.has('dots') || bright > 0;
	post.set({
		toneMapping: 'none',
		bloom: {
			blend: 'add',
			// The lone lamp's glow stays below white, and its far parts well above a pixel's last step.
			intensity: bright ? 0.1 : dots ? 4 : 3,
			...(dots && { weights: [0, 0, 1] }),
		},
	});
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			height: rows,
			position: [0, 0, rows],
			target: [0, 0, 0],
			near: 1,
			far: 2 * rows,
		}),
	);
	if (!dots) {
		const side = 2 * LAMP_RADIUS * rows;
		scene.createMesh({
			mesh: geometry.box({ width: side, height: side, depth: 1 }),
			material: materials.shader({
				wgsl: softLamp,
				emissive: '#ffffff',
				emissiveIntensity: 3 * DOT_LIGHT,
			}),
			position: [0, 0, 0],
		});
		return;
	}
	const material = materials.standard({
		color: '#000000',
		roughness: 1,
		emissive: '#ffffff',
		emissiveIntensity: bright ? BRIGHT_LIGHT : DOT_LIGHT,
	});
	const mesh = bright
		? geometry.sphere({ radius: bright, widthSegments: 32, heightSegments: 16 })
		: geometry.box({ width: 1, height: 1, depth: 1 });
	dotPlaces(rows).forEach(([x, y], k) => {
		const [right, down] = bright ? shiftOf(k) : [0, 0];
		scene.createMesh({
			mesh,
			material,
			position: [x + 0.5 + right - rows / 2, rows / 2 - y - 0.5 - down, 0],
		});
	});
});
