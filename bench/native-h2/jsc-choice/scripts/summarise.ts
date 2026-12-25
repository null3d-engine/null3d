// biome-ignore-all lint/suspicious/noExplicitAny: the apps write free-form JSON
// Prints the Markdown tables of one result file that run.ts wrote.
//
//   bun scripts/summarise.ts results/<label>.json
//
// Each cell gives the median of the runs' own medians, then the lowest and the highest run.
import { readFileSync } from 'node:fs';

interface Run {
	test: string;
	engine: string;
	jit: boolean;
	load: number;
	outcome: string;
	crash?: string[];
	error?: string[];
	result?: any;
}

const { label, device, runs }: { label: string; device: any; runs: Run[] } = JSON.parse(
	readFileSync(process.argv[2] as string, 'utf8'),
);
const unique = <T>(values: T[]) => [...new Set(values)];
const engines = unique(runs.map((run) => run.engine)).sort();

function spread(values: number[]): string {
	if (values.length === 0) return '-';
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	const median =
		sorted.length % 2 === 1
			? (sorted[middle] as number)
			: ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
	const show = (value: number) => Number(value.toPrecision(3)).toString();
	return `${show(median)} (${show(sorted[0] as number)} to ${show(sorted.at(-1) as number)})`;
}

/** One row per measure, one column per engine and JIT setting. */
function table(test: string, measures: Record<string, (result: any) => number | undefined>) {
	const own = runs.filter((run) => run.test === test);
	if (own.length === 0) return;
	const columns = engines.flatMap((engine) => [true, false].map((jit) => ({ engine, jit })));
	const loads = own.map((run) => run.load);
	console.log(`\n## ${test}\n\nHost load ${spread(loads)}.\n`);
	console.log(
		`| | ${columns.map(({ engine, jit }) => `${engine} ${jit ? 'JIT' : 'no JIT'}`).join(' | ')} |`,
	);
	console.log(`| --- |${' ---: |'.repeat(columns.length)}`);
	const row = (name: string, cell: (runs: Run[]) => string) => {
		const cells = columns.map(({ engine, jit }) =>
			cell(own.filter((run) => run.engine === engine && run.jit === jit)),
		);
		console.log(`| ${name} | ${cells.join(' | ')} |`);
	};
	row(
		'Runs with a result, of those started',
		(cell) => `${cell.filter((run) => run.result).length} of ${cell.length}`,
	);
	row('Runs that ended in a crash', (cell) => `${cell.filter((run) => run.crash).length}`);
	for (const [name, read] of Object.entries(measures)) {
		row(name, (cell) =>
			spread(cell.flatMap((run) => (run.result ? (read(run.result) ?? []) : []))),
		);
	}
	const faults = unique(
		own.flatMap((run) =>
			run.crash || run.error
				? [
						`${run.engine}: ${[...(run.error ?? []), ...(run.crash ?? [])].join(' / ').slice(0, 300)}`,
					]
				: [],
		),
	);
	for (const fault of faults.slice(0, 8)) console.log(`\n- ${fault}`);
}

/** Lists each answer that the runs of an engine gave, so one differing run stands out. */
function answers(test: string, read: (result: any) => unknown) {
	for (const engine of engines) {
		const own = runs.filter((run) => run.test === test && run.engine === engine && run.result);
		const seen = unique(own.map((run) => JSON.stringify(read(run.result))));
		if (seen.length > 0)
			console.log(`\n- ${test} ${engine}, ${own.length} runs: ${seen.join(' ; ')}`);
	}
}

const milliseconds = (modes: string[]) =>
	Object.fromEntries(modes.map((mode) => [`${mode}, ms`, (result: any) => result.medianMs[mode]]));

console.log(`# ${label}\n\n${device.fingerprint}, page size ${device.pageSize}.`);
table('probe', {
	'context, ms': (result) => result.contextMs,
	'memory for a context, KiB': (result) => result.pssContextKib,
	'executable memory, KiB': (result) => result.executableKib,
	'typed array loop, ms': (result) => result.script.timing?.typedArrayLoopMs,
	'object loop, ms': (result) => result.script.timing?.objectLoopMs,
});
table('bridge', {
	'wrap 16 MiB, lowest, ns': (result) => result.wrapMinNs?.at(-1),
	'views per frame, ns': (result) => result.frameNs,
	'wrap after growth, ns': (result) => result.growthWrapMedianNs,
});
for (const test of ['replay', 'replay-canonical'])
	table(test, milliseconds(['js', 'nativeHook', 'nativeObjects', 'nativePacked']));
for (const test of ['scene', 'scene-canonical'])
	table(test, milliseconds(['ts', 'ts-faithful', 'ts-faithful-replay']));

console.log('\n## Checks');
answers('probe', ({ script, api, moduleScript, dynamicImport, promiseRanAfterScript }) => ({
	missing: Object.fromEntries(
		Object.entries<any>({ ...script, timing: {} }).map(([group, entries]) => [
			group,
			Object.keys(entries).filter((name) => entries[name] !== 'yes'),
		]),
	),
	api: Object.keys(api).filter((name) => !api[name]),
	moduleScript,
	dynamicImport,
	promiseRanAfterScript,
}));
answers('bridge', ({ passed, total, failed, growthKeepsPointer, shared }) => ({
	passed,
	total,
	failed,
	growthKeepsPointer,
	shared: shared && { ...shared, pointer: undefined },
}));
for (const test of ['replay', 'replay-canonical', 'scene', 'scene-canonical'])
	answers(test, (result) => result.checks);
