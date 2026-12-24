// One visit's figures from the page's probe: when each step of the start came, and where the time
// between the end of the setup and the first frame went.
export interface Visit {
	marks: { name: string; at: number; detail?: [number, number] }[];
	programs: {
		from: number;
		chars: number[];
		done: number | null;
		used: number | null;
		draw: number | null;
	}[];
	pipelines: { kind: string; from: number; done: number | null; sync?: boolean; label: string }[];
	modules: { from: number; ms: number; chars: number }[];
	uploads: { calls: number; ms: number; bytes: number; firstMs: number; lastMs: number };
	blocking: Record<string, { calls: number; ms: number }>;
	slow: { name: string; at: number; ms: number }[];
	files: { name: string; from: number; to: number; bytes: number }[];
	result?: { error?: string; tier?: string; load?: Record<string, unknown> };
}

const seconds = (ms: number | null | undefined) =>
	typeof ms === 'number' ? (ms / 1000).toFixed(2) : '-';

/** A visit's steps on one line, in seconds from navigation. */
export function summary(visit: Visit): string {
	if (visit.result?.error || !visit.marks) return `failed: ${visit.result?.error}`;
	const at = (name: string) => visit.marks.find((mark) => mark.name === name)?.at;
	const setup = at('sketch setup done') ?? 0;
	const frame = at('firstFrame') ?? 0;
	const builds = [...visit.programs, ...visit.pipelines];
	const before = builds.filter((b) => b.from < frame);
	const early = before.filter((b) => b.from < setup).length;
	const spans = before.filter((b) => (b.done ?? 0) > 0);
	const late = visit.files.filter((f) => f.to > setup && f.to <= frame && f.name.endsWith('.js'));
	const chars = visit.programs.reduce((sum, p) => sum + p.chars.reduce((a, b) => a + b, 0), 0);
	const polls = visit.marks.filter(
		(m) => m.name === 'progress pipelines' && m.at > setup && m.at < frame,
	);
	return [
		visit.result?.tier,
		`setup ${seconds(at('sketch setup'))}-${seconds(setup)}`,
		`frame ${seconds(frame)}`,
		`gap ${seconds(frame - setup)}`,
		`settled ${seconds(at('settled'))}`,
		`builds ${before.length}/${builds.length} (${early} in setup)`,
		...(chars ? [`programs used ${visit.programs.filter((p) => p.used !== null).length}`] : []),
		`build span ${seconds(Math.min(...spans.map((b) => b.from)))}-${seconds(Math.max(...spans.map((b) => b.done as number)))}`,
		`late files ${late.length}, last ${seconds(Math.max(0, ...late.map((f) => f.to)))}`,
		`uploads ${seconds(visit.uploads.ms)}`,
		...(chars ? [`GLSL ${(chars / 1e6).toFixed(2)} MB`] : []),
		`progress reports in gap ${polls.length}`,
	].join(', ');
}
