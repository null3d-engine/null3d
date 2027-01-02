// Runs a plan of the device runner on TestMu AI's real phones, tablets and desktops,
// with no setup in a browser: it opens the tunnel, picks a tier of the device cloud list, checks
// each device against TestMu's lists and the account's limits, then starts the device runner, which
// opens a session per device and ends it when the device's turn ends. Devices
// whose browsers may lack core WebGPU run in a run of their own, with --allow-no-webgpu.
// The tunnel program must be on this computer, and the checkout needs the dev server's certificate,
// as the device guide's TestMu section says. From the repository root:
//   bun run devices:cloud --tier A
//   bun run devices:cloud --tier A,B --parallel 2 --plan smoke
//   bun run devices:cloud --only tmiphone17-safari,tmpixel10-chrome
//   bun run devices:cloud --only tmpixel10-chrome -- --only capabilities,restarts-pipelined
//   bun run devices:cloud --tier B --check
//   bun run devices:cloud --tier A --part 2/3
// Options:
//   --tier <list>     the tiers to run, A, B or A,B; A by default
//   --only <names>    only these runners of the list, from any tier
//   --parallel <n>    at most n sessions at once, one by default
//   --part <i>/<n>    only the i-th of n parts of the picked devices, each a run of its own, so a
//                     long tier runs as several shorter commands
//   --plan <name>     the device runner's plan, smoke by default
//   --check           check the credentials, the limits and the devices, print the runs, and stop
//   -- <options>      options after -- go to the device runner as they are
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLOUD_DEVICES, type CloudDevice, type CloudTier } from './lib/cloud-devices.ts';
import { deviceText } from './lib/cloud-sessions.ts';
import { readShard, runName, SHARD_FORMAT, type Shard } from './lib/runs.ts';
import { HTTPS_PORT, STOP_SIGNALS } from './lib/server.ts';
import {
	deviceProblems,
	parallelSessions,
	readCredentials,
	TUNNEL_VARIABLE,
	testMuApi,
	type Usage,
} from './lib/testmu.ts';

const USAGE =
	'usage: bun run devices:cloud [--tier A|B|A,B] [--only <runners>] [--part <i>/<n>] [--parallel <n>] [--plan <name>] [--check] [-- <device runner options>]';

const TIERS: readonly CloudTier[] = ['A', 'B'];

export interface CloudOptions {
	tiers: CloudTier[];
	only?: string[];
	/** The one part of the picked devices to run, when given. */
	part?: Shard;
	parallel?: number;
	plan: string;
	check: boolean;
	/** Options that go to the device runner as they are. */
	passOn: string[];
}

export function parseCloudArgs(args: readonly string[]): CloudOptions {
	const options: CloudOptions = { tiers: ['A'], plan: 'smoke', check: false, passOn: [] };
	const list = (value: string | undefined) => (value ?? '').split(',').filter(Boolean);
	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		if (arg === '--') {
			options.passOn = args.slice(i + 1);
			break;
		}
		if (arg === '--tier') {
			const tiers = list(args[++i]?.toUpperCase());
			if (tiers.length === 0 || tiers.some((tier) => !TIERS.includes(tier as CloudTier)))
				throw new Error(`--tier: use ${TIERS.join(', ')} or both, as A,B\n${USAGE}`);
			options.tiers = tiers as CloudTier[];
		} else if (arg === '--only') options.only = list(args[++i]);
		else if (arg === '--part') {
			const part = readShard(args[++i]);
			if (!part) throw new Error(`--part: use ${SHARD_FORMAT}\n${USAGE}`);
			options.part = part;
		} else if (arg === '--parallel') {
			const n = Number(args[++i]);
			if (!(Number.isSafeInteger(n) && n >= 1))
				throw new Error(`--parallel: use a whole number of at least 1\n${USAGE}`);
			options.parallel = n;
		} else if (arg === '--plan') options.plan = args[++i] ?? '';
		else if (arg === '--check') options.check = true;
		else
			throw new Error(`unknown option ${arg}; put the device runner's options after --\n${USAGE}`);
	}
	if (options.only?.length === 0) throw new Error(`--only: name some runners\n${USAGE}`);
	if (!options.plan) throw new Error(`--plan: name a plan\n${USAGE}`);
	return options;
}

/**
 * The devices that the options pick, in the list's order: those --only names, or the tiers'. With
 * --part, only that part of them: the parts follow the list's order, and their sizes differ by at
 * most one device.
 */
export function pickDevices(
	options: Pick<CloudOptions, 'tiers' | 'only' | 'part'>,
	devices: readonly CloudDevice[] = CLOUD_DEVICES,
): CloudDevice[] {
	const unknown = (options.only ?? []).filter((name) => !devices.some((d) => d.runner === name));
	if (unknown.length > 0)
		throw new Error(
			`the device cloud list (tests/lib/cloud-devices.ts) has no runner ${unknown.join(', ')}`,
		);
	const picked = devices.filter((device) =>
		options.only ? options.only.includes(device.runner) : options.tiers.includes(device.tier),
	);
	if (!options.part) return picked;
	const { index, count } = options.part;
	const edge = (i: number) => Math.floor((i * picked.length) / count);
	return picked.slice(edge(index - 1), edge(index));
}

/** One run of the device runner: devices that share the --allow-no-webgpu setting. */
export interface CloudRun {
	allowNoWebgpu: boolean;
	devices: CloudDevice[];
}

/**
 * The runs for these devices: those that must have core WebGPU first, then those that may lack
 * it, since the device runner's --allow-no-webgpu applies to a whole run.
 */
export function cloudRuns(devices: readonly CloudDevice[]): CloudRun[] {
	return [false, true]
		.map((allowNoWebgpu) => ({
			allowNoWebgpu,
			devices: devices.filter((device) => (device.allowNoWebgpu === true) === allowNoWebgpu),
		}))
		.filter((run) => run.devices.length > 0);
}

/** The device runner's arguments for one run. */
export function runnerArgs(
	run: CloudRun,
	options: Pick<CloudOptions, 'plan' | 'passOn'>,
	parallel: number,
	build: string,
): string[] {
	return [
		join(import.meta.dirname, 'real-browsers.ts'),
		'--plan',
		options.plan,
		...(run.allowNoWebgpu ? ['--allow-no-webgpu'] : []),
		'--cloud',
		run.devices.map((device) => device.runner).join(','),
		'--parallel',
		String(parallel),
		'--cloud-build',
		build,
		...options.passOn,
	];
}

/** The account's use and the devices, as lines to print before the runs. */
function planText(usage: Usage, parallel: number, runs: readonly CloudRun[]): string {
	const lines = [
		`TestMu: ${usage.running} of ${usage.max_concurrency} parallel web sessions in use; this run opens at most ${parallel} at once.`,
	];
	for (const run of runs) {
		lines.push(
			run.allowNoWebgpu ? 'Run with --allow-no-webgpu:' : 'Run where core WebGPU must work:',
		);
		for (const device of run.devices)
			lines.push(
				`  ${device.runner}: ${deviceText(device)}${device.standIn ? ` (stands in: ${device.standIn})` : ''}`,
			);
	}
	return lines.join('\n');
}

/**
 * Runs the device runner, and returns its exit code. Each stop signal that this process gets goes
 * on to the device runner, which ends its sessions before it exits, and `onStop` hears it. So a
 * stop sent to this process alone ends the sessions as Ctrl-C does, and this process waits for that.
 */
export function runRunner(
	args: readonly string[],
	onStop: () => void,
	command = 'bun',
): Promise<number> {
	return new Promise((resolve) => {
		const child = spawn(command, args, { stdio: 'inherit' });
		const stop = (signal: NodeJS.Signals) => {
			onStop();
			child.kill(signal);
		};
		for (const signal of STOP_SIGNALS) process.on(signal, stop);
		child.once('exit', (code, signal) => {
			for (const name of STOP_SIGNALS) process.off(name, stop);
			resolve(code ?? (signal ? 130 : 1));
		});
	});
}

/** The folder of the tunnel program, and the script that opens the tunnel around a command. */
const TUNNEL_FOLDER = join(homedir(), '.testmu-tunnel');
const TUNNEL_SCRIPT = join(import.meta.dirname, '..', 'tools', 'testmu-tunnel.sh');

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const options = parseCloudArgs(args);
	const devices = pickDevices(options);
	if (devices.length === 0) throw new Error(`no devices picked\n${USAGE}`);
	const credentials = readCredentials();
	// Without an open tunnel, the command runs itself again inside one.
	if (!options.check && !process.env[TUNNEL_VARIABLE]) {
		const inside = [TUNNEL_FOLDER, String(HTTPS_PORT), 'bun', import.meta.filename, ...args];
		process.exit(await runRunner(inside, () => {}, TUNNEL_SCRIPT));
	}
	const api = testMuApi(credentials);
	const [usage, listed] = await Promise.all([api.usage(), api.listed()]);
	const problems = deviceProblems(devices, listed);
	if (problems.length > 0)
		throw new Error(
			`TestMu lacks these devices; fix tests/lib/cloud-devices.ts, or leave them out with --only:\n${problems.join('\n')}`,
		);
	const parallel = parallelSessions(usage, options.parallel);
	const runs = cloudRuns(devices);
	console.log(planText(usage, parallel, runs));
	if (options.check) return;
	const build = `null3D ${runName(options.plan)}`;
	console.log(`Build on TestMu's dashboard: ${build}\n`);
	let interrupted = false;
	const stopped = () => {
		interrupted = true;
	};
	let failed = 0;
	for (const run of runs) {
		if (interrupted) break;
		const code = await runRunner(runnerArgs(run, options, parallel, build), stopped);
		if (code !== 0) failed++;
	}
	process.exit(interrupted ? 130 : failed > 0 ? 1 : 0);
}

if (import.meta.main) {
	main().catch((e) => {
		console.error(`error: ${(e as Error).message}`);
		process.exit(1);
	});
}
