// Measures what the engine's repair of the mip level blend does to a warm phone. Live Creek runs at High
// with a moving camera for ten minutes, three times on one phone: with the repair switched off, with it, and
// off again. The app rests before each run. The figure is the number of frames presented in the
// last five minutes, and the repaired run is compared with the mean of the two others.
//
//   node bench/native-h2/creek-frame/web/blend-long-run.mjs --pack <live.apk> --app <out.apk>
//   node bench/native-h2/creek-frame/web/blend-long-run.mjs --app <out.apk> --upload
//   node bench/native-h2/creek-frame/web/blend-long-run.mjs --app <out.apk> --app-url <bs://...>
//       --device <name> --os-version <v> --out <file.json> --logs <folder>
//
// Each finished run is saved at once. The output file grows with each session.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sha256, sleep, writeJson } from '../../runner/lib/util.mjs';
import { linesOf, ON_DEVICE, packApp, runApp, uploadLiveApp, withPhone } from './live-app.mjs';
import { option } from './page.mjs';

/** The line of the boot script that measures frames, in place of which the app measures each minute. */
const MEASURE = 'const result = await engine.measure(seconds, { slowMs: 50 });';
const MINUTE = 'NULL3D_LONG_MINUTE ';
const DONE = 'NULL3D_CREEK_STEADY_PROBE_OK';
const ERROR_LINE = '[error]';
const MINUTES = 10;
/** The last minutes, which the figure counts. */
const COUNTED = 5;
const REST_MS = 120_000;
/** The share by which the two plain runs may differ for the session to decide anything. */
const DRIFT = 0.05;
/** The runs in their order, by whether the engine repairs the blend. */
const ORDER = [false, true, false];
const RUN_LIMIT_MS = (MINUTES + 4) * 60_000;

/** Counts the shaders that the engine's repair has edited. */
const PRELUDE = `globalThis.__editedShaders = 0;
(${ON_DEVICE})((device) => {
	const { createShaderModule } = device;
	device.createShaderModule = (descriptor) => {
		if (descriptor.code.includes('null3d_between_levels_')) globalThis.__editedShaders++;
		return createShaderModule.call(device, descriptor);
	};
});
`;

const MINUTES_LOOP = `let result;
		for (let minute = 0; minute < ${MINUTES}; minute++) {
			result = await engine.measure(60, { slowMs: 50 });
			log('info', '${MINUTE}' + JSON.stringify({
				minute,
				frames: result.intervalMs ? result.intervalMs.count : result.frames,
				seconds: result.seconds,
				gpuMs: result.gpuMs && result.gpuMs.mean,
				slow: result.slow ? result.slow.length : null,
				drawCalls: result.drawCalls.mean,
				skippedDraws: result.skippedDraws,
				preset: engine.mode.preset,
				measured: engine.capabilities.levelBlend,
				editedShaders: globalThis.__editedShaders,
			}));
		}`;

/** The minutes that one log holds. Throws where the run cannot count, whatever its frame rate. */
function readRun(text, repaired) {
	const minutes = linesOf(text, MINUTE);
	const problems = [];
	if (minutes.length !== MINUTES) problems.push(`it has ${minutes.length} minutes`);
	if (text.includes(ERROR_LINE)) problems.push('its log holds an error');
	for (const each of minutes) {
		if (each.preset !== 'high') problems.push(`minute ${each.minute} ran at ${each.preset}`);
		if (each.measured !== 'short') problems.push(`the start check answered ${each.measured}`);
		if (each.editedShaders > 0 !== repaired)
			problems.push(`minute ${each.minute} had ${each.editedShaders} edited shaders`);
		if (each.skippedDraws !== 0)
			problems.push(`minute ${each.minute} skipped ${each.skippedDraws} draws`);
	}
	if (problems.length > 0) throw new Error(`the run does not count: ${problems.join('; ')}`);
	return minutes;
}

/** The frames that a run presented in each second of its counted minutes. */
function rateOf({ minutes }) {
	const counted = minutes.slice(-COUNTED);
	const sum = (name) => counted.reduce((total, each) => total + each[name], 0);
	return sum('frames') / sum('seconds');
}

const app = resolve(option('--app'));
if (option('--pack')) packApp(resolve(option('--pack')), app, PRELUDE, [[MEASURE, MINUTES_LOOP]]);
else if (process.argv.includes('--upload')) await uploadLiveApp(app, 'blend-long-run.apk');
else {
	const logs = resolve(option('--logs'));
	const out = resolve(option('--out'));
	mkdirSync(logs, { recursive: true });
	await withPhone(app, 'blend long run', async (phone) => {
		const runs = [];
		for (const [n, repaired] of ORDER.entries()) {
			const name = repaired ? 'repaired' : 'plain';
			// The phone's connection ends without a call, so the rest is cut into short waits.
			for (let rested = 0; rested < REST_MS; rested += 20_000) {
				await sleep(20_000);
				await phone.read();
			}
			const extras = [
				['z', 'steady_probe', 'true'],
				['i', 'steady_seconds', `${MINUTES * 60}`],
				['s', 'preset', 'high'],
				['s', 'url_options', `render-scale=1${repaired ? '' : '&level-blend=even'}`],
			];
			const text = await runApp(phone, extras, {
				done: DONE,
				limitMs: RUN_LIMIT_MS,
				logFile: resolve(logs, `${phone.name}-long-${n}-${name}.log`),
				pollMs: 20_000,
			});
			const run = { repaired, minutes: readRun(text, repaired) };
			runs.push(run);
			console.log(
				`run ${n}, ${name}: ${rateOf(run).toFixed(2)} frames a second; each minute ${run.minutes
					.map(({ frames, seconds }) => (frames / seconds).toFixed(1))
					.join(' ')}`,
			);
			const { sessions } = existsSync(out)
				? JSON.parse(readFileSync(out, 'utf8'))
				: { sessions: [] };
			const rest = sessions.filter(({ session }) => session !== phone.name);
			const appSha256 = sha256(readFileSync(app));
			writeJson(out, { sessions: [...rest, { session: phone.name, appSha256, runs }] });
		}
		const [first, repaired, last] = runs.map(rateOf);
		const plain = (first + last) / 2;
		const drift = Math.abs(first - last) / plain;
		console.log(
			`repaired over plain: ${(repaired / plain).toFixed(3)}; the plain runs differ by ${(drift * 100).toFixed(1)}%`,
		);
		if (drift > DRIFT) console.log('the session decides nothing, because the plain runs differ');
	});
}
