// The pairs of image tests of one scene whose references may pass as each other, each with the
// measured reason. The reference check (`closeReferenceProblems` in tests/lib/images.ts) fails any
// other pair whose pictures would pass as each other, since such a pair cannot show that the
// feature which tells its tests apart draws at all, and it fails an entry here that the references
// no longer need. Figures are of the WebGPU references drawn on a Mac with an Apple GPU unless a reason says otherwise:
// "px>=4" is the share of pixels where some channel moves 4 levels of 255 or more.
import type { ClosePictures, Tier } from '../lib/images.ts';

/** One entry for each pair of `pairs`, all for one reason, on `tiers` or on every tier. */
function closePairs(
	pairs: readonly (readonly [string, string])[],
	reason: string,
	tiers?: readonly Tier[],
): ClosePictures[] {
	return pairs.map((tests) => ({ tests, reason, ...(tiers && { tiers }) }));
}

const WEBGPU: readonly Tier[] = ['webgpu'];
const HDR_TIERS: readonly Tier[] = ['webgpu', 'webgl2'];
const COMPAT: readonly Tier[] = ['compat'];

export const CLOSE_PICTURES: readonly ClosePictures[] = [
	...closePairs(
		[
			['ao-off', 'ao-default'],
			['ao-off', 'ao-wide'],
			['ao-off', 'ao-custom'],
			['ao-default', 'ao-wide'],
			['ao-default', 'ao-custom'],
			['ao-wide', 'ao-custom'],
			['ao-default', 'ao-quarter'],
			['ao-wide', 'ao-quarter'],
			['ao-quarter', 'ao-custom'],
		],
		'Ambient light alone lights the scene, so the occlusion moves each pixel a few levels: px>=4 is 2.7 to 6.9% in the creases and contact rims, by up to 17 to 42 levels.',
	),
	{
		tests: ['ao-off', 'ao-quarter'],
		reason:
			'Ambient light alone lights the scene, and compatibility mode at Medium draws the quarter-scale occlusion as softly as the wide one: px>=4 4.8% against the scene without it, by up to 44 levels on a Mac with an Apple GPU and 41 on SwiftShader, where WebGPU moves 8.2%.',
		tiers: COMPAT,
	},
	{
		tests: ['bloom-strong', 'bloom-scale-50'],
		reason:
			'Half the render scale moves only the hard edges, in 2-pixel steps (px>=4 0.5 to 0.8%, up to 24 levels); the glow covers most of the frame and must keep its look at either scale.',
	},
	{
		tests: ['clouds-volume', 'clouds-ultra'],
		reason:
			'A still view, averaged over frames, has converged by 32 steps: 48 moves the sky by at most 2 levels, over 20 to 25% of its pixels.',
	},
	{
		tests: ['colored-shadows', 'colored-shadows-low'],
		tiers: WEBGPU,
		reason:
			'Low draws the same tinted shadows with 1,024-texel cascades and FXAA where the other presets draw 2,048 texels and MSAA, so only a two-pixel line along each shadow edge moves: px>=4 4.8%, by up to 50 levels, and the mean moves 0.5 levels.',
	},
	...closePairs(
		[
			['contact-shadows', 'contact-shadows-ao'],
			['contact-shadows', 'contact-shadows-off'],
			['contact-shadows', 'contact-shadows-steps-4'],
			['contact-shadows-ao', 'contact-shadows-off'],
			['contact-shadows-ao', 'contact-shadows-steps-4'],
			['contact-shadows-steps-4', 'contact-shadows-off'],
		],
		'Contact shadows darken only the pebbles\u2019 and the tyre\u2019s contact lines and the crate\u2019s foot, under 3% of the frame: px>=4 0.9 to 2.2%, by up to 47 levels.',
		WEBGPU,
	),
	{
		tests: ['custom-cutout', 'custom-cutout-hard'],
		reason:
			'The change sits on the leaves\u2019 edges and one dithered card: px>=4 0.6%, by up to 137 levels.',
	},
	...closePairs(
		[
			['demo-hero-shadow', 'demo-hero-shadow-tile-1024'],
			['demo-hero-shadow', 'demo-hero-shadow-ultra'],
			['demo-hero-shadow-tile-1024', 'demo-hero-shadow-ultra'],
		],
		'Both tiles hold more texels than the screen has pixels over the car, so only a 1-pixel line along the shadow edge moves (px>=4 0.1%, up to 12 levels); Ultra adds its own cascades and noise on the WebGPU and WebGL2 tiers (px>=4 0.4%). On compatibility mode, which runs Medium at most, the demo draws the 2,048-texel hero tile beside three cascades of 2,048 texels and the ultra test draws the 4,096-texel tile beside the same cascades, its shadow memory raised to 96 MiB. On the software GPU the three tests draw Medium without MSAA at the 2,048-texel tile and three cascades, Low at the 1,024-texel tile and two cascades, and Low at the 4,096-texel tile and two cascades with the page shadow memory raised, so each pair differs along the shadow edges and at most at the cascades.',
	),
	{
		tests: ['environment-room', 'environment-room-hemisphere'],
		reason:
			'A diffuse light over a bright environment adds up to 8 levels on the two upper rows (px>=4 8.2%), and none on the metal row.',
	},
	...closePairs(
		[
			['moment-sorted', 'moment-layer'],
			['moment-sorted', 'moment-layer-reverse'],
		],
		'The moment layer approximates the sorted blend, and differs from it only where panes overlap: px>=4 7.1%, by up to 17 levels.',
	),
	{
		tests: ['outline-hidden', 'outline-8-bit'],
		tiers: HDR_TIERS,
		reason:
			'The 8-bit path must draw the HDR path\u2019s picture, and the test\u2019s expect proves it took that path: px>=4 1.3%, by up to 29 levels.',
	},
	{
		tests: ['physical-sky-night', 'physical-sky-night-8-bit'],
		tiers: HDR_TIERS,
		reason:
			'The 8-bit path must draw the HDR path\u2019s picture, and the test\u2019s expect proves it took that path: px>=4 0.03% on WebGPU.',
	},
	{
		tests: ['point-shadows', 'point-shadows-wide'],
		tiers: WEBGPU,
		reason:
			'The tiles\u2019 texels are about 4 times finer than the pixels, so the wider filter moves a 1-pixel line along each shadow edge: px>=4 0.1%, by up to 18 levels.',
	},
	{
		tests: ['relief-heights', 'relief-heights-no-parallax'],
		reason:
			'Only the one parallax wall changes, about 2% of the frame: px>=4 1.9%, by up to 53 levels.',
	},
	...closePairs(
		[
			['shadows', 'shadows-cascades-1'],
			['shadows', 'shadows-cascades-2'],
			['shadows', 'shadows-cascades-4'],
			['shadows', 'shadows-filter-5'],
			['shadows-cascades-1', 'shadows-cascades-2'],
			['shadows-cascades-1', 'shadows-cascades-4'],
			['shadows-cascades-1', 'shadows-custom'],
			['shadows-cascades-1', 'shadows-filter-5'],
			['shadows-cascades-2', 'shadows-cascades-4'],
			['shadows-cascades-2', 'shadows-custom'],
			['shadows-cascades-2', 'shadows-filter-5'],
			['shadows-cascades-4', 'shadows-custom'],
			['shadows-cascades-4', 'shadows-filter-5'],
			['shadows-filter-5', 'shadows-custom'],
		],
		'The cascade count and the filter change only the shadow edges: fewer cascades stretch the first over more ground and coarsen its edges, and the wider filter softens them. px>=4 is 0.7 to 2.7%, all on the edges, by up to 61 levels.',
		WEBGPU,
	),
	{
		tests: ['spot-shadows-intensity-none', 'spot-shadows-intensity-half'],
		tiers: WEBGPU,
		reason:
			'The shadows fall in the cone\u2019s dim fringe, where pixelmatch does not count a darkening of up to 37 levels: px>=4 4.6%.',
	},
	{
		tests: ['spot-shadows', 'spot-shadows-intensity-half'],
		tiers: WEBGPU,
		reason:
			'Half intensity moves the shadow only in the cone\u2019s dim fringe: px>=4 4.4%, by up to 129 levels.',
	},
	{
		tests: ['local-fog-mist', 'local-fog-noise'],
		reason:
			'Noise moves only the mist inside the box, about a ninth of the frame: the field varies the density from 0.2 to 1.8 times, which the box\u2019s 16 m depth averages, so px>=4 is 6.6 to 7.2% by up to 14 levels, and the mean moves 0.63 levels, under the 1-level limit. The shifted box separates from the unshifted one at 1.1% of pixels past the pixelmatch threshold.',
	},
	{
		tests: ['local-exposure-on', 'local-exposure-dof'],
		reason:
			'The depth of field blurs only the far street and near edges, while local exposure moves most pixels by a level or two: px>=4 1.3% on a Mac with an Apple GPU and 1.3 to 1.4% on SwiftShader, by up to 29 levels.',
	},
	{
		tests: ['terrain', 'terrain-baked-normals'],
		reason:
			'The same hills at Low with coarse baked normals, where the bake moves many pixels by a few levels: px>=4 9.3 to 9.7% on the HDR paths and 57.8% on SwiftShader compatibility mode, by up to 139 levels. The bake test\u2019s threshold of 0.02 separates a wrong bake.',
	},
	{
		tests: ['skinning-soft-shadows', 'skinning-shadows'],
		tiers: WEBGPU,
		reason:
			'The characters\u2019 sun shadows are small against the ground, so softening their edges moves only the penumbra: px>=4 0.11% on WebGPU on a Mac and SwiftShader, by up to 32 levels.',
	},
	{
		tests: ['ssr-floor', 'ssr-ao'],
		reason:
			'The occlusion darkens only the strips where the ball and the two boxes meet the floor: px>=4 1.3 to 1.4%, by up to 54 levels.',
	},
	{
		tests: ['wind-cards', 'wind-page'],
		reason:
			'The same field 0.2 s later with the ball held, so only the cards\u2019 thin edges move: px>=4 3.5%, by up to 132 levels.',
	},
];
