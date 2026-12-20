// Checks how the live Creek app starts on a phone, as to the engine's repair of the mip level blend:
// the two values that the start check of the blend reads, its time, the time that the edit of
// the shader texts takes, and one hash over the texts that the GPU gets. Two apps, one from before a change
// and one with it, give one hash where the change leaves the phone's shaders alone.
//
// After each start, the app changes the preset from Low to High, and the texts and the edits of that change
// are counted too.
//
//   node bench/native-h2/creek-frame/web/start-check.mjs --pack <live.apk> --app <out.apk>
//   node bench/native-h2/creek-frame/web/start-check.mjs --app <out.apk> --upload
//   node bench/native-h2/creek-frame/web/start-check.mjs --app <out.apk> --app-url <bs://...>
//       --device <name> --os-version <v> --out <file.json> [--starts <n>] [--logs <folder>]
//   node bench/native-h2/creek-frame/web/start-check.mjs --app <out.apk> --serial <adb serial>
//       --out <file.json> [--starts <n>] [--logs <folder>]
//
// The output file grows with each session. An app whose sketch cannot change the preset, as one from before
// the change, reports its start alone.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sha256, writeJson } from '../../runner/lib/util.mjs';
import {
	linesOf,
	median,
	ON_DEVICE,
	packApp,
	runApp,
	uploadLiveApp,
	WATCH_EDITS,
	withPhone,
} from './live-app.mjs';
import { option } from './page.mjs';

/** The line of the boot script that measures frames, in place of which the app reports its start. */
const MEASURE = 'const result = await engine.measure(seconds, { slowMs: 50 });';
const REPORT = 'NULL3D_START_CHECK ';
const PLANNED = 'NULL3D_START_PLANNED_ERROR';
const ERROR_LINE = '[error]';
const DONE = 'NULL3D_CREEK_STEADY_PROBE_OK';
const RUN_LIMIT_MS = 180_000;
const starts = Number(option('--starts', '10'));

const PRELUDE = `(() => {
	if (!globalThis.__null3dSteadyProbe) return;
	const now = () => globalThis.__null3dHost.now();
	const startedAt = now();
	const edits = (${WATCH_EDITS})(now);
	const texts = [];
	const checks = [];
	let gpu;
	const wrapDevice = (device) => {
		gpu = device;
		const { createTexture, createBuffer, createShaderModule } = device;
		// The start check makes one texture of two levels first, and reads one buffer last.
		let check;
		device.createTexture = (descriptor) => {
			const [width, height] = Array.isArray(descriptor.size) ? descriptor.size : [];
			if (width === 2 && height === 2 && descriptor.mipLevelCount === 2 && !check)
				check = { from: now() };
			return createTexture.call(device, descriptor);
		};
		device.createBuffer = (descriptor) => {
			const buffer = createBuffer.call(device, descriptor);
			if (check?.drawn && descriptor.size === 256) {
				const current = check;
				check = undefined;
				const getMappedRange = buffer.getMappedRange;
				buffer.getMappedRange = (...range) => {
					const bytes = getMappedRange.apply(buffer, range);
					const texels = new Uint8Array(bytes);
					checks.push({ ms: now() - current.from, read: [texels[0], texels[4]] });
					return bytes;
				};
			}
			return buffer;
		};
		device.createShaderModule = (descriptor) => {
			edits.plainOf(descriptor.code);
			texts.push(descriptor.code);
			if (check && descriptor.code.includes('0.4 + 0.2 * floor(at.x)')) check.drawn = true;
			return createShaderModule.call(device, descriptor);
		};
	};
	/** One number over some texts in any order, so that the order of the builds does not change it. */
	const hashOf = (codes) => {
		let sum = 0n;
		for (const code of new Set(codes)) {
			let a = 0x811c9dc5;
			let b = 0x1b873593;
			for (let at = 0; at < code.length; at++) {
				const unit = code.charCodeAt(at);
				a = Math.imul(a ^ unit, 0x01000193);
				b = Math.imul(b ^ unit, 0x5bd1e995) + (b >>> 15);
			}
			sum += (BigInt(a >>> 0) << 32n) | BigInt(b >>> 0);
		}
		return BigInt.asUintN(64, sum).toString(16).padStart(16, '0');
	};
	const take = () => {
		const codes = texts.splice(0);
		const found = { ...edits.found };
		Object.assign(edits.found, { texts: 0, changed: 0, unpaired: 0, ms: 0 });
		return { modules: codes.length, distinct: new Set(codes).size, hash: hashOf(codes), edits: found };
	};
	globalThis.__reportStart = async (engine, hooks, log) => {
		const wait = (ms) => new Promise((resolve) => hooks.setTimeout(resolve, ms));
		const loadedMs = now() - startedAt;
		const start = take();
		const answer = engine.capabilities.levelBlend ?? null;
		const { setPreset } = globalThis.__null3dCreekProbe ?? {};
		let change = null;
		if (setPreset) {
			const from = now();
			await setPreset('high');
			const ms = now() - from;
			// Pipelines of the new preset can come after it, so the frames go on for a while.
			await wait(5000);
			change = { ms, preset: engine.mode.preset, ...take() };
		}
		log('info', '${REPORT}' + JSON.stringify({ answer, checks, loadedMs, start, change }));
		log('info', '${PLANNED}');
		gpu.createBuffer({ size: 16, usage: 1 | 2 });
		await wait(500);
		return engine.measure(1, { slowMs: 50 });
	};
	(${ON_DEVICE})(wrapDevice);
})();
`;

const app = resolve(option('--app'));
if (option('--pack')) {
	const report = 'const result = await globalThis.__reportStart(engine, hooks, log);';
	packApp(resolve(option('--pack')), app, PRELUDE, [[MEASURE, report]]);
} else if (process.argv.includes('--upload')) await uploadLiveApp(app, 'start-check.apk');
else {
	const logs = option('--logs');
	if (logs) mkdirSync(resolve(logs), { recursive: true });
	const out = resolve(option('--out'));
	await withPhone(app, 'start check', async (phone) => {
		const found = [];
		for (let n = 0; n < starts; n++) {
			const logFile = logs && resolve(logs, `${phone.name}-start-${n}.log`);
			const extras = [
				['z', 'steady_probe', 'true'],
				['i', 'steady_seconds', '1'],
				['s', 'preset', 'low'],
			];
			const text = await runApp(phone, extras, {
				done: DONE,
				limitMs: RUN_LIMIT_MS,
				logFile,
				planned: PLANNED,
			});
			const [before, after = ''] = text.split(PLANNED);
			const [report] = linesOf(text, REPORT);
			if (!report) throw new Error(`start ${n} gave no report`);
			report.errors = before.split('\n').filter((line) => line.includes(ERROR_LINE)).length;
			report.hearsErrors = after.includes(ERROR_LINE);
			report.warnings = before
				.split('\n')
				.filter((line) => line.includes('mip level blend')).length;
			console.log(`start ${n}: ${JSON.stringify(report)}`);
			found.push(report);
			// Each start is saved at once, so a session that ends early keeps what it gave.
			const { sessions } = existsSync(out)
				? JSON.parse(readFileSync(out, 'utf8'))
				: { sessions: [] };
			const rest = sessions.filter(({ session }) => session !== phone.name);
			writeJson(out, {
				sessions: [
					...rest,
					{
						session: phone.name,
						device: option('--device', phone.name),
						appSha256: sha256(readFileSync(app)),
						starts: found,
					},
				],
			});
		}
		const times = found.flatMap(({ checks }) => checks.map(({ ms }) => ms));
		if (times.length > 0)
			console.log(
				`start check: median ${median(times).toFixed(2)} ms, longest ${Math.max(...times).toFixed(2)} ms`,
			);
		const of = (read) => {
			const values = found.map(read).filter((value) => value !== undefined);
			return values.length > 0 ? `${median(values).toFixed(1)} ms` : 'not measured';
		};
		console.log(
			`medians: the scene loaded after ${of(({ loadedMs }) => loadedMs)}, the edits took ${of(({ start }) => start.edits.ms)} of it, and ${of(({ change }) => change?.edits.ms)} in the change to High`,
		);
		console.log(`answers: ${found.map(({ answer }) => answer).join(' ')}`);
		console.log(
			`hashes of the start: ${[...new Set(found.map(({ start }) => start.hash))].join(' ')}`,
		);
	});
}
