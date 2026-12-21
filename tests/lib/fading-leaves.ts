// What a phone's driver has to accept in the shader of the demos' plants, where it cuts out leaves
// and fades them between two levels of detail. Adreno 619 and 642L drivers refused a form of it whose
// two drop commands followed each other after the light (.dev/driver-bugs.md). The fading-leaves page
// builds it as the engine does and reports the driver's answer. The shader compiler's test compares
// each new form with the last one that the page saw accepted. It counts the drop commands, which is
// a careful check: the place of the two commands was the cause, and one command cannot form a pair.

/** The parts of a shader that the two checks count. */
export interface ShaderParts {
	/** Commands that drop a pixel. */
	drops: number;
	loops: number;
	/** The length is for the report alone: a longer shader of the same parts passes. */
	characters: number;
}

/** Counts the parts of a WGSL text as the shader compiler writes it. */
export const shaderParts = (wgsl: string): ShaderParts => ({
	drops: wgsl.split('discard;').length - 1,
	loops: wgsl.split('loop {').length - 1,
	characters: wgsl.length,
});

/** The shader as the page last saw it accepted on an Adreno 619 and a 642L, and the runs that did. */
export const ACCEPTED_LEAVES: ShaderParts & { run: string } = {
	run: 'the Galaxy Tab A9+ with Chrome 152 and the OnePlus Nord CE 3 with Chrome 149, December 2026',
	drops: 1,
	loops: 13,
	characters: 116_050,
};

/** What to do about a shader with more drop commands or loops than the accepted one, or nothing. */
export function newPartsProblem(
	wgsl: string,
	accepted: ShaderParts & { run: string } = ACCEPTED_LEAVES,
): string | undefined {
	const now = shaderParts(wgsl);
	const more = [
		...(now.drops > accepted.drops
			? [`${now.drops} commands that drop a pixel instead of ${accepted.drops}`]
			: []),
		...(now.loops > accepted.loops ? [`${now.loops} loops instead of ${accepted.loops}`] : []),
	];
	if (more.length === 0) return undefined;
	return `the plants' shader that cuts out and fades leaves has ${more.join(' and ')}, so an Adreno 619 phone may refuse it and draw no leaves. Run the fading-leaves page on such a phone: bun run devices:cloud --only bsgalaxytaba9plus-chrome --plan fading-leaves. When the page says "accepted", write its run and its counts into ACCEPTED_LEAVES in tests/lib/fading-leaves.ts. The text has ${now.characters} characters, and the accepted one ${accepted.characters}`;
}

/** One build of the shader as the engine asked the driver for it. */
export interface LeavesBuild extends ShaderParts {
	label: string;
	/** A fingerprint of the WGSL text, to compare a phone's text with the shader compiler's. */
	sha256: string;
	/** The driver's own words when it refused the build. */
	refused?: string;
}

export interface FadingLeavesResult {
	tier?: string;
	/** "accepted" when the driver built every one, and "refused" when it did not. */
	answer: 'accepted' | 'refused' | 'not built';
	builds: LeavesBuild[];
	/** The failures that the engine reported to the page. */
	failures: string[];
}

/** What went wrong on the page, or nothing when the driver built the shader. */
export function fadingLeavesProblems({ builds, failures }: FadingLeavesResult): string[] {
	return [
		...(builds.length === 0 ? ['the page built no shader that cuts out and fades leaves'] : []),
		...builds.flatMap(({ label, refused }) =>
			refused === undefined ? [] : [`the driver refused ${label}: ${refused}`],
		),
		...failures.map((failure) => `the engine reported: ${failure}`),
	];
}

/** The driver's answer and the counts of each build, for the run's notes. */
export const fadingLeavesNote = ({ answer, builds }: FadingLeavesResult): string =>
	`${answer}: ${builds.map(({ drops, loops, characters, sha256 }) => `${drops} drop commands, ${loops} loops, ${characters} characters, SHA-256 ${sha256}`).join('; ')}`;
