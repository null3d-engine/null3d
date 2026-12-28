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
			'Edges thinner than a pixel all over the frame: a field of small boxes, and bamboo leaves against the sky. The real GPU scatters the same single pixels a little less often.',
	},
	{
		tests: ['alpha-hash'],
		atMost: 3,
		reason:
			'Each pixel of a hashed card is drawn or dropped by a hash of its position, so the last bit of the position moves single dots. The cards and their density agree.',
	},
	{
		tests: ['physical-sky-afternoon'],
		atMost: 16,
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
		atMost: 5.3,
		blockAtMost: 260,
		reason:
			'SwiftShader\u2019s WebGL2 rounds the cloth pieces\u2019 folds and seams differently from the real GPU on 5.24% of the picture, while the pieces, their positions and colors agree.',
	},
	{
		tests: ['cloud-shadows-valley'],
		atMost: 36,
		blockAtMost: 260,
		reason:
			'SwiftShader draws the flat cloud layer in place of the marched clouds (cloudSteps=0), so the cumulus shapes in the sky and their reflection differ; the valley, shore and water agree.',
	},
	{
		tests: ['ktx2-background'],
		atMost: 0.5,
		blockAtMost: 260,
		reason:
			'The compressed background decodes in blocks that SwiftShader\u2019s WebGPU rounds a little differently, spreading past 12 levels in one 16 x 16 block while the picture agrees to within a third of a point.',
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
		tests: ['settling-leaves-close'],
		atMost: 2.7,
		blockAtMost: 230,
		reason:
			'SwiftShader\u2019s WebGL2 rounds the thin settling leaf cards and their light differently from the real GPU (2.59% of pixels), while the leaves, their motion and the ground agree.',
	},
	{
		tests: ['clouds-layers-sea', 'clouds-near-tower'],
		atMost: 1,
		reason:
			'SwiftShader marches these cloud layers with fewer steps on the software GPU, so its paths round the thin cloud edges a little differently (at most 0.65 points past the real GPU), while the clouds and their reflections agree.',
	},
	{
		tests: ['demo-sea-of-cloud'],
		atMost: 1,
		reason:
			'SwiftShader marches the volumetric clouds with fewer steps, so its WebGPU and WebGL2 paths round the cloud edges a little differently (about 0.79 points past the real GPU), while the sea, sky and timelapse agree.',
	},
	{
		tests: ['mirror-clouds-drift', 'mirror-clouds-turn'],
		atMost: 1.2,
		reason:
			'SwiftShader marches the mirrored cloud layers with fewer steps, so its paths round the moving cloud edges a little differently (at most 1.02 points past the real GPU), while the tower, mirror and water agree.',
	},
];
