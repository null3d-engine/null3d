// Captures one steady frame of the v2 packed calls from the benchmark bundle.
// The bundle and the benchmark are not modified: a host hook records the words
// it receives, then the tool writes them as a binary trace for the iOS app.
//
//   node capture-trace.cjs [--bundle <path>] [--out <path>]
//
// The setup list comes from a cold run. The frame comes from a run after five
// warm-up frames, where the per-frame call count and packed bytes match the
// steady frame in the binding note. The tool runs the bundle twice and rejects
// a capture whose frame does not repeat exactly.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const here = __dirname;
const spikeRoot = path.resolve(here, '..');

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at === -1 ? fallback : process.argv[at + 1];
}

const bundlePath = path.resolve(option('--bundle', path.join(spikeRoot, '..', 'replay', 'replay-bench.js')));
const outPath = path.resolve(option('--out', path.join(spikeRoot, 'build', 'trace', 'h2-steady-frame.trace')));
const manifestPath = `${outPath}.json`;

if (!fs.existsSync(bundlePath)) {
  console.error(`error: the replay bundle is missing at ${bundlePath}`);
  console.error('build it first: bun bench/native-h2/tools/build-replay.ts');
  process.exit(1);
}

require(bundlePath);
const api = globalThis.Null3DReplayBench;
if (!api || typeof api.run !== 'function') {
  console.error('error: the bundle did not publish Null3DReplayBench.run');
  process.exit(1);
}

function captureRun(warmup) {
  const calls = [];
  globalThis.__h2NativeCallPacked = (op, view) => {
    const payloadWords = view[1] >>> 0;
    const words = new Uint32Array(2 + payloadWords);
    words.set(view.subarray(0, 2 + payloadWords));
    calls.push({ op: op >>> 0, payloadWords, words });
    return (payloadWords + 2) * 4;
  };
  const result = api.run({ frames: 1, warmup, repeats: 1, runtime: 'trace', mode: 'nativePacked' });
  return { result, calls, frameCalls: Math.round(result.nativeCallsPerFrame) };
}

function histogram(calls) {
  const counts = {};
  for (const call of calls) counts[call.op] = (counts[call.op] ?? 0) + 1;
  return counts;
}

function payloadBytes(calls) {
  let total = 0;
  for (const call of calls) total += (call.payloadWords + 2) * 4;
  return total;
}

function sameCall(a, b) {
  if (a.op !== b.op || a.payloadWords !== b.payloadWords) return false;
  if (a.words.length !== b.words.length) return false;
  for (let index = 0; index < a.words.length; index++)
    if (a.words[index] !== b.words[index]) return false;
  return true;
}

const cold = captureRun(0);
const warm = captureRun(5);
const repeat = captureRun(5);

const setupCount = cold.calls.length - cold.frameCalls;
if (setupCount < 1) throw new Error('the cold run did not record a setup list');
if (cold.frameCalls === warm.frameCalls)
  throw new Error('the cold frame and the warm frame made the same number of calls; warm-up did not settle the frame');

const setup = cold.calls.slice(0, setupCount);
const frame = warm.calls.slice(warm.calls.length - warm.frameCalls);

if (warm.frameCalls !== 1455)
  throw new Error(`the steady frame made ${warm.frameCalls} calls, expected 1455`);
if (repeat.frameCalls !== warm.frameCalls)
  throw new Error('the two warm runs made different numbers of calls');
for (let index = 0; index < setup.length; index++) {
  if (!sameCall(setup[index], warm.calls[index]))
    throw new Error(`the setup differs at call ${index}`);
}
for (let index = 0; index < frame.length; index++) {
  if (!sameCall(frame[index], repeat.calls[repeat.calls.length - repeat.frameCalls + index]))
    throw new Error(`the frame does not repeat at call ${index}`);
}

const frameBytes = payloadBytes(frame);
if (frameBytes !== 54876)
  throw new Error(`the captured frame transfers ${frameBytes} bytes, expected 54876`);
const frameFields = warm.result.nativeFieldCount;
if (frameFields !== 9647)
  throw new Error(`the steady frame reads ${frameFields} fields, expected 9647`);

const headerWords = 7;
const totalCalls = setup.length + frame.length;
const allCalls = [...setup, ...frame];
const buffer = Buffer.alloc(headerWords * 4 + payloadBytes(allCalls));
let at = 0;
const u32 = (value) => {
  buffer.writeUInt32LE(value >>> 0, at);
  at += 4;
};
buffer.write('H2PT', 0, 4, 'ascii');
at = 4;
u32(2);
u32(setup.length);
u32(frame.length);
u32(totalCalls);
u32(frameFields);
u32(frameBytes);

for (const call of allCalls) {
  for (let index = 0; index < call.words.length; index++) u32(call.words[index]);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, buffer);

const bundleBytes = fs.readFileSync(bundlePath);
const traceBytes = fs.readFileSync(outPath);
const manifest = {
  capturedAt: new Date().toISOString(),
  bundle: {
    path: path.relative(spikeRoot, bundlePath),
    bytes: bundleBytes.length,
    sha256: createHash('sha256').update(bundleBytes).digest('hex')
  },
  result: {
    frames: warm.result.frames,
    warmup: warm.result.warmup,
    commandCount: warm.result.commandCount,
    nativeCallsPerFrame: warm.result.nativeCallsPerFrame,
    nativeBytesPerFrame: warm.result.nativeBytesPerFrame,
    gpuCallsPerFrame: warm.result.gpuCallsPerFrame
  },
  trace: {
    path: path.relative(spikeRoot, outPath),
    bytes: traceBytes.length,
    sha256: createHash('sha256').update(traceBytes).digest('hex'),
    setupCalls: setup.length,
    frameCalls: frame.length,
    coldFrameCalls: cold.frameCalls,
    framePayloadBytes: frameBytes,
    frameFields,
    setupOps: histogram(setup),
    frameOps: histogram(frame),
    frameRepeated: true
  }
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

console.log(JSON.stringify(manifest.trace, null, 2));
console.log(`wrote ${outPath}`);
