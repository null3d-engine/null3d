// The tests whose SwiftShader references differ between GPU tiers, or from the real GPU, further than
// the reference check allows (tests/lib/tier-differences.ts), each with the reason that someone who
// looked at the pictures gave. `atMost` is in percentage points of the picture's pixels, a little
// above the measured figure. The check fails an entry that the references no longer need.
import type { TierDifference } from '../lib/tier-differences.ts';

export const SOFTWARE_DIFFERENCES: readonly TierDifference[] = [
	{
		tests: [
			'transparent',
			'tone-mapped',
			'tone-mapped-8-bit',
			'transmission-in-front',
			'reflection-scale-50',
		],
		atMost: 1.5,
		reason:
			'An edge lies exactly on a line of samples, and SwiftShader gives that line to the other side on another path: one line of pixels beside a panel moves, and at half scale the last two rows of a reflection.',
	},
	{
		tests: ['render-scale-75-fxaa'],
		atMost: 4.5,
		reason:
			'Rows of boxes near the horizon are thinner than a pixel, with no multisampling, and the same ties pick other boxes on WebGL2. The boxes, their colors and the near rows agree.',
	},
	{
		tests: ['s1-static'],
		atMost: 1.3,
		reason:
			'Edges thinner than a pixel all over the frame: a field of small boxes. The real GPU scatters the same single pixels a little less often.',
	},
	{
		tests: ['alpha-hash'],
		atMost: 3,
		reason:
			'Each pixel of a hashed card is drawn or dropped by a hash of its position, so the last bit of the position moves single dots. The cards and their density agree.',
	},
	{
		tests: ['physical-sky-afternoon'],
		atMost: 21,
		blockAtMost: 256,
		reason:
			'SwiftShader draws the flat cloud layer in place of the marched one (cloudSteps=0), so only the clouds and their reflections differ.',
	},
	{
		tests: ['wind-cards-later'],
		atMost: 0.5,
		blockAtMost: 240,
		reason:
			'The same flat cloud layer: only the clouds at the top of the picture differ by more than single pixels.',
	},
	{
		tests: ['proto-ao-current-quarter'],
		atMost: 37,
		blockAtMost: 256,
		reason:
			"A fault of SwiftShader's WebGL2 in a prototype page with GPU calls of its own: at quarter size its search darkens the whole back wall, which every other path draws white. No engine shader draws this page.",
	},
	{
		tests: ['transmission-maps'],
		atMost: 0.5,
		blockAtMost: 115,
		reason:
			'Inside the left sphere, which is rough, SwiftShader blurs the edge between two stripes a little otherwise. It does so on WebGPU too.',
	},

	{
		tests: ['cloth-near'],
		atMost: 11.2,
		blockAtMost: 260,
		reason:
			'SwiftShader draws the flat cloud layer in place of the marched clouds (cloudSteps=0), so the clouds in the sky differ, and its WebGL2 rounds the cloth\u2019s folds and seams differently. Together that is 10.89% of the picture, while the pieces, their positions and colors agree.',
	},
	{
		tests: ['cloud-shadows-valley'],
		atMost: 40,
		blockAtMost: 260,
		reason:
			'SwiftShader draws the flat cloud layer in place of the marched clouds (cloudSteps=0). The shapes in the sky and their reflection differ, and the flat clouds shade other parts of the slopes. Together that is 39.34% of the picture, while the shapes of the valley, the shore and the water agree.',
	},
	{
		tests: ['ktx2-background'],
		atMost: 0.5,
		blockAtMost: 260,
		reason:
			'The compressed background decodes in blocks that SwiftShader\u2019s WebGPU rounds a little differently, spreading past 12 levels in one 16 x 16 block while the picture agrees to within a third of a point.',
	},
	{
		tests: ['demo-heat-shimmer'],
		atMost: 0.6,
		reason:
			"SwiftShader's compatibility mode and WebGL2 round the heat shimmer's bent edges and tile seams a little differently from each other: 1.53% of pixels against the real GPU's own 1.01%, while the square, wall and roofs agree.",
	},
	{
		tests: ['local-exposure-bloom'],
		atMost: 2,
		reason:
			'On SwiftShader local exposure\u2019s grid and bloom round the dark room\u2019s smooth glow a little differently between WebGPU and WebGL2 (1.8 to 3.1% of pixels against 0.1 to 1.35% on the real GPU), while the glow and wall stay even.',
	},
	{
		tests: ['motion-blur-off'],
		atMost: 0.75,
		reason:
			'With blur off, SwiftShader\u2019s WebGPU and compatibility mode smooth the bar and post edges a little differently from WebGL2 (0.68 points more than the real GPU), while the scene and colors agree.',
	},
	{
		tests: ['probe-grid-live'],
		atMost: 0.55,
		reason:
			'SwiftShader\u2019s compatibility mode rounds the live probe grid\u2019s lit surface differently from WebGL2, 0.51 points past the real GPU\u2019s own tier difference.',
	},
	{
		tests: ['probe-grid-live-low'],
		atMost: 0.55,
		reason:
			'At Low, SwiftShader\u2019s compatibility mode rounds the live probe grid\u2019s lit surface differently from WebGL2, 0.53 points past the real GPU\u2019s own tier difference.',
	},
	{
		tests: ['probe-grid-live-later'],
		atMost: 0.6,
		reason:
			'SwiftShader\u2019s compatibility mode rounds the live probe grid\u2019s lit surface differently from WebGL2, 0.55 points past the real GPU\u2019s own tier difference (1.04% of pixels against 0.49%).',
	},
	{
		tests: ['settling-leaves-close'],
		atMost: 5.7,
		blockAtMost: 256,
		reason:
			'The lake mirrors the flat cloud layer on SwiftShader (cloudSteps=0) and the marched clouds on the real GPU, and SwiftShader\u2019s WebGL2 rounds the thin leaf cards and their light differently. Together that is 5.46% of the picture, while the leaves, their motion and the ground agree.',
	},
	{
		tests: ['grass-backlight'],
		atMost: 5,
		blockAtMost: 120,
		reason:
			'Thin alpha-tested grass blades at single-pixel scale: SwiftShader rasterizes the blade ties differently, so 4.61% of the picture differs from the real GPU\u2019s in single pixels (114 in the worst block), while the blades, their density and the brightness agree.',
	},
	{
		tests: ['lit-particles-fog'],
		atMost: 0.6,
		reason:
			'SwiftShader\u2019s WebGPU draws the floor\u2019s bottom edge row darker than the real GPU\u2019s, which moves that row further from compatibility mode than the real GPU\u2019s tiers differ: 1.16% of pixels against 0.59%, 0.56 points more. The puffs, their fade into the fog and the floor agree.',
	},
];
