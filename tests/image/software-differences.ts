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
		tests: ['s1-static', 'demo-contact-shadows'],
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
		tests: ['demo-spot-cookies'],
		atMost: 0.6,
		blockAtMost: 256,
		reason:
			"The WebGPU and compatibility mode references are stale: CI drew them before the hall's objects cast and received shadows (#844). SwiftShader draws the shadows on every path today. Remove this entry when CI has drawn both again.",
	},
	{
		tests: [
			'contact-shadows',
			'contact-shadows-ao',
			'contact-shadows-off',
			'contact-shadows-steps-4',
			'morph',
			'morph-closeup',
			'time-of-day-blue-hour',
		],
		atMost: 0.5,
		blockAtMost: 256,
		reason:
			"The WebGPU references are stale: the shaded sides of the objects have another light than SwiftShader draws today. Today's pictures agree with the real GPU's, or for the time of day with SwiftShader's own WebGL2. Remove each test when CI has drawn it again.",
	},
];
