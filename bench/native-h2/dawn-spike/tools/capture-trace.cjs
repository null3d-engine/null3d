// Captures one steady frame of the v2 packed calls and pairs every resource
// slot with a canonical numeric handle. The bundle and its results are not
// modified. The tool runs the bundle in packed mode for the field words and in
// object mode for the resource identities, aligns the two call sequences, and
// writes an ABI v3 trace:
//
//   header: "H2PT", version 3, setup calls, frame calls, total calls,
//           packed fields per frame, packed bytes per frame
//   call:   op, payload word count, packed view, handle count, handles,
//           aux count, aux
//
// Handles are canonical ids allocated in create order during the setup and the
// measured frame. The warm-up frames are skipped so their creates do not
// consume ids. A resource object is bound to the oldest unbound create of its
// kind whose descriptor fields match; labels disambiguate where the mock
// exposes them. The manifest records matches, unmatched objects and the
// per-op handle slot count.
//
//   node capture-trace.cjs [--bundle <path>] [--out <path>]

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

function capturePacked(warmup) {
  const calls = [];
  globalThis.__h2NativeCallPacked = (op, view) => {
    const payloadWords = view[1] >>> 0;
    const words = new Uint32Array(2 + payloadWords);
    words.set(view.subarray(0, 2 + payloadWords));
    calls.push({ op: op >>> 0, payloadWords, words });
    return (payloadWords + 2) * 4;
  };
  const result = api.run({ frames: 1, warmup, repeats: 1, runtime: 'trace', mode: 'nativePacked' });
  return { result, calls };
}

function captureObject(warmup) {
  const calls = [];
  globalThis.__h2NativeCallObject = (op, ...args) => {
    calls.push({ op: op >>> 0, args });
    return 0;
  };
  const result = api.run({ frames: 1, warmup, repeats: 1, runtime: 'trace-object', mode: 'nativeObjects' });
  return { result, calls };
}

function histogram(calls) {
  const counts = {};
  for (const call of calls) counts[call.op] = (counts[call.op] ?? 0) + 1;
  return counts;
}

function sameCall(a, b) {
  if (a.op !== b.op || a.payloadWords !== b.payloadWords) return false;
  if (a.words.length !== b.words.length) return false;
  for (let index = 0; index < a.words.length; index++)
    if (a.words[index] !== b.words[index]) return false;
  return true;
}

function bufferFields(buffer) {
  return buffer == null ? {} : { size: buffer.size ?? 0, usage: buffer.usage ?? 0 };
}

function textureFields(texture) {
  if (texture == null) {
    return {};
  }
  if (texture.__view === true) {
    return {
      width: texture.width ?? 0,
      height: texture.height ?? 0,
      format: String(texture.format ?? ""),
      sampleCount: texture.sampleCount ?? 1,
      viewDimension: String(texture.dimension ?? "2d")
    };
  }
  return {
    width: texture.width ?? 0,
    height: texture.height ?? 0,
    depthOrArrayLayers: texture.depthOrArrayLayers ?? 1,
    format: String(texture.format ?? ""),
    sampleCount: texture.sampleCount ?? 1
  };
}

function viewDimensionMatches(create, view) {
  if (create.width !== view.width || create.height !== view.height ||
      String(create.format) !== String(view.format) ||
      create.sampleCount !== view.sampleCount) {
    return false;
  }
  if (view.viewDimension === "3d") return create.textureDimension === "3d";
  return create.textureDimension !== "3d";
}

function fieldsMatch(fields, other) {
  if (fields == null || other == null) return true;
  if (fields.viewDimension !== undefined) {
    return viewDimensionMatches(other, fields);
  }
  if (fields.textureDimension !== undefined) {
    if (fields.width !== other.width || fields.height !== other.height ||
        String(fields.format) !== String(other.format) ||
        fields.sampleCount !== other.sampleCount ||
        fields.textureDimension !== other.textureDimension) {
      return false;
    }
    if (fields.depthOrArrayLayers !== undefined && other.depthOrArrayLayers !== undefined &&
        fields.depthOrArrayLayers !== other.depthOrArrayLayers) {
      return false;
    }
    return true;
  }
  for (const key of Object.keys(fields)) {
    if (fields[key] !== other[key]) return false;
  }
  return true;
}

function labelMatches(a, b) {
  return a === undefined || b === undefined || a === b;
}

class IdAllocator {
  constructor() {
    this.next = 1;
    this.pending = {
      buffer: [], texture: [], sampler: [], bgl: [], pl: [], shader: [],
      renderPipeline: [], computePipeline: [], bindGroup: [], commandEncoder: [],
      commandBuffer: [], renderBundle: []
    };
    this.objects = {};
    this.matched = 0;
    this.unmatchedFields = 0;
    this.synthetic = 0;
    this.neverBound = 0;
    this.stats = {
      matched: {}, fallback: {}, synthetic: {}, neverBound: {}, sharedObjects: {}
    };
  }

  bump(section, kind) {
    this.stats[section][kind] = (this.stats[section][kind] ?? 0) + 1;
  }

  create(kind, fields = {}, label = undefined) {
    const id = this.next++;
    this.pending[kind].push({ id, fields, label, bound: false });
    return id;
  }

  assign(object, kind, fields = {}, label = undefined) {
    if (object == null || (typeof object !== "object" && typeof object !== "function")) return 0;
    if (this.objects[kind] === undefined) this.objects[kind] = new WeakMap();
    const map = this.objects[kind];
    if (map.has(object)) {
      this.bump("sharedObjects", kind);
      return map.get(object);
    }
    const list = this.pending[kind];
    let match = null;
    for (const candidate of list) {
      if (candidate.bound) continue;
      if (!fieldsMatch(fields, candidate.fields)) continue;
      if (!labelMatches(label, candidate.label)) continue;
      match = candidate;
      break;
    }
    if (match !== null) {
      match.bound = true;
      this.matched++;
      this.bump("matched", kind);
      map.set(object, match.id);
      return match.id;
    }
    for (const candidate of list) {
      if (candidate.bound) continue;
      candidate.bound = true;
      this.unmatchedFields++;
      this.bump("fallback", kind);
      map.set(object, candidate.id);
      return candidate.id;
    }
    const id = this.next++;
    this.synthetic++;
    this.bump("synthetic", kind);
    map.set(object, id);
    return id;
  }

  findTexture(fields) {
    for (const candidate of this.pending.texture) {
      if (!fieldsMatch(fields, candidate.fields)) continue;
      return candidate.id;
    }
    return 0;
  }

  finish() {
    for (const [kind, list] of Object.entries(this.pending)) {
      for (const candidate of list) {
        if (!candidate.bound) {
          this.neverBound++;
          this.bump("neverBound", kind);
        }
      }
    }
  }
}

function resourceKind(resource) {
  if (resource == null) return "sampler";
  if (resource.buffer !== undefined) return "buffer";
  if (resource.width !== undefined || resource.__view === true) return "texture";
  return "sampler";
}

function bindGroupLayoutKind(entry) {
  if (entry?.buffer !== undefined) return 0;
  if (entry?.texture !== undefined) return 1;
  if (entry?.sampler !== undefined) return 2;
  if (entry?.storageTexture !== undefined) return 3;
  return 4;
}

function packedString(words, at) {
  const length = words[at++];
  let text = "";
  for (let index = 0; index < length; index++) text += String.fromCharCode(words[at++]);
  return { text, at };
}

// The packed run and the object run describe render passes differently: the
// packed run can draw into a depth-only pass while the object run reports a
// colour pass. Build the pass handles from the packed fields and match the
// textures by the fields the packed run carries.
function packedRenderPassHandles(words, ids) {
  let at = 2;
  const count = words[at++];
  const handles = [];
  for (let k = 0; k < count; k++) {
    const width = words[at++];
    const height = words[at++];
    const format = packedString(words, at);
    at = format.at;
    const sampleCount = words[at++];
    handles.push(ids.findTexture({ width, height, format: format.text, sampleCount }));
    const resolvePresent = words[at++] !== 0;
    if (resolvePresent) {
      handles.push(ids.findTexture({
        width, height, format: format.text, sampleCount: 1
      }));
    } else {
      handles.push(0);
    }
    at = packedString(words, at).at;  // load op
    at = packedString(words, at).at;  // store op
    at += 8;  // four f64 clear values
  }
  const hasDepth = words[at++] !== 0;
  if (hasDepth) {
    const width = words[at++];
    const height = words[at++];
    const format = packedString(words, at);
    at = format.at;
    const sampleCount = words[at++];
    handles.push(ids.findTexture({ width, height, format: format.text, sampleCount }));
    at = packedString(words, at).at;  // depth load op
    at = packedString(words, at).at;  // depth store op
    at += 2;  // depth clear value
    const stencilLoad = words[at++];
    if (stencilLoad) at = packedString(words, at).at;
    const stencilStore = words[at++];
    if (stencilStore) at = packedString(words, at).at;
    at += 1;  // stencil clear value
  } else {
    handles.push(0);
  }
  const hasTimestamp = words[at++] !== 0;
  if (hasTimestamp) {
    at += 1;  // query set presence
    at += 2;  // begin and end write indices
  }
  handles.push(0);  // timestamp query set, not created in this trace
  const labelPresent = words[at++];
  if (labelPresent) at = packedString(words, at).at;
  at += 1;  // occlusion query set presence
  handles.push(0);  // occlusion query set, not created in this trace
  return { handles };
}

function processCall(call, ids, packedCall) {
  const { op, args } = call;
  const handles = [];
  const aux = [];
  const add = (value) => handles.push(value >>> 0);
  const assign = (object, kind, fields, label) => add(ids.assign(object, kind, fields, label));

  switch (op) {
    case 1: {
      const d = args[0];
      add(ids.create("buffer", bufferFields(d), d?.label));
      break;
    }
    case 2: {
      const d = args[0];
      add(ids.create("texture", {
        width: d?.size?.[0] ?? 0,
        height: d?.size?.[1] ?? 0,
        depthOrArrayLayers: d?.size?.[2] ?? 1,
        format: String(d?.format ?? ""),
        sampleCount: d?.sampleCount ?? 1,
        textureDimension: String(d?.dimension ?? "2d")
      }, d?.label));
      break;
    }
    case 3: {
      const d = args[0];
      add(ids.create("sampler", { compare: d?.compare !== undefined }, d?.label));
      break;
    }
    case 4: {
      const d = args[0];
      add(ids.create("bindGroup", {}, d?.label));
      assign(d?.layout, "bgl");
      for (const entry of d?.entries ?? []) {
        const resource = entry?.resource;
        const kind = resourceKind(resource);
        if (kind === "buffer") assign(resource.buffer, "buffer", bufferFields(resource.buffer));
        else if (kind === "texture") assign(resource, "texture", textureFields(resource), resource.label);
        else assign(resource, "sampler", {}, resource?.label);
      }
      break;
    }
    case 5: {
      const d = args[0];
      add(ids.create("bgl"));
      for (const entry of d?.entries ?? []) aux.push(bindGroupLayoutKind(entry));
      break;
    }
    case 6: {
      const d = args[0];
      add(ids.create("pl", {}, d?.label));
      for (const layout of d?.bindGroupLayouts ?? []) assign(layout, "bgl");
      break;
    }
    case 7: {
      const d = args[0];
      add(ids.create("shader", {}, d?.label));
      break;
    }
    case 8:
    case 9: {
      const d = args[0];
      add(ids.create("renderPipeline", {}, d?.label));
      assign(d?.layout, "pl");
      assign(d?.vertex?.module, "shader");
      if (d?.fragment !== undefined) assign(d.fragment.module, "shader");
      else add(0);
      break;
    }
    case 10:
    case 11: {
      const d = args[0];
      add(ids.create("computePipeline", {}, d?.label));
      assign(d?.layout, "pl");
      assign(d?.compute?.module, "shader");
      break;
    }
    case 12: {
      add(ids.create("commandEncoder"));
      break;
    }
    case 13:
    case 24:
    case 37:
    case 50:
    case 63:
      break;
    case 20: {
      for (const buffer of args[0] ?? []) assign(buffer, "commandBuffer");
      break;
    }
    case 21: {
      assign(args[0], "buffer", bufferFields(args[0]));
      break;
    }
    case 22: {
      assign(args[0]?.texture, "texture", textureFields(args[0]?.texture));
      break;
    }
    case 23: {
      assign(args[1]?.texture, "texture", textureFields(args[1]?.texture));
      break;
    }
    case 30: {
      if (packedCall?.op === 30) {
        const built = packedRenderPassHandles(packedCall.words, ids);
        for (const value of built.handles) add(value);
        break;
      }
      for (const attachment of args[0]?.colorAttachments ?? []) {
        assign(attachment?.view, "texture", textureFields(attachment?.view));
        if (attachment?.resolveTarget !== undefined) {
          assign(attachment.resolveTarget, "texture", textureFields(attachment.resolveTarget));
        } else {
          add(0);
        }
      }
      if (args[0]?.depthStencilAttachment !== undefined)
        assign(args[0].depthStencilAttachment.view, "texture", textureFields(args[0].depthStencilAttachment.view));
      else add(0);
      add(0);  // timestamp query set, not created in this trace
      add(0);  // occlusion query set, not created in this trace
      break;
    }
    case 31: {
      add(0);  // timestamp query set, not created in this trace
      break;
    }
    case 32: {
      assign(args[0], "buffer", bufferFields(args[0]));
      assign(args[2], "buffer", bufferFields(args[2]));
      break;
    }
    case 33: {
      assign(args[0]?.texture, "texture", textureFields(args[0]?.texture));
      assign(args[1]?.buffer, "buffer", bufferFields(args[1]?.buffer));
      break;
    }
    case 34: {
      assign(args[0]?.texture, "texture", textureFields(args[0]?.texture));
      assign(args[1]?.texture, "texture", textureFields(args[1]?.texture));
      break;
    }
    case 35: {
      assign(args[0]?.buffer, "buffer", bufferFields(args[0]?.buffer));
      assign(args[1]?.texture, "texture", textureFields(args[1]?.texture));
      break;
    }
    case 36: {
      assign(args[0], "buffer", bufferFields(args[0]));
      break;
    }
    case 40: {
      assign(args[0], "renderPipeline", {}, args[0]?.label);
      break;
    }
    case 41:
    case 61: {
      assign(args[1], "bindGroup");
      break;
    }
    case 42: {
      assign(args[1], "buffer", bufferFields(args[1]));
      break;
    }
    case 43: {
      assign(args[0], "buffer", bufferFields(args[0]));
      break;
    }
    case 44:
    case 45:
    case 46:
    case 47:
    case 62:
      break;
    case 48: {
      assign(args[0], "buffer", bufferFields(args[0]));
      break;
    }
    case 49: {
      for (const bundle of args[0] ?? []) assign(bundle, "renderBundle");
      break;
    }
    case 60: {
      assign(args[0], "computePipeline", {}, args[0]?.label);
      break;
    }
    default:
      throw new Error(`no handle rule for op ${op}`);
  }
  return { handles, aux };
}

function payloadBytes(calls) {
  let total = 0;
  for (const call of calls) total += (call.payloadWords + 2) * 4;
  return total;
}

function recordBytes(calls, handles) {
  let total = 0;
  for (let index = 0; index < calls.length; index++) {
    total += (calls[index].payloadWords + 2) * 4;
    total += 4 + handles[index].handles.length * 4;
    total += 4 + handles[index].aux.length * 4;
  }
  return total;
}

const coldPacked = capturePacked(0);
const warmPacked = capturePacked(5);
const warmPackedRepeat = capturePacked(5);
const coldObject = captureObject(0);
const warmObject = captureObject(5);
const warmObjectRepeat = captureObject(5);

const frameCalls = Math.round(warmPacked.result.nativeCallsPerFrame);
const setupListCalls = coldPacked.calls.length - Math.round(coldPacked.result.nativeCallsPerFrame);
if (setupListCalls < 1) throw new Error("the cold run did not record a setup list");
if (frameCalls !== 1455) throw new Error(`the steady frame made ${frameCalls} calls, expected 1455`);
if (warmPacked.calls.length !== warmObject.calls.length)
  throw new Error(`packed and object runs differ in call count: ${warmPacked.calls.length} vs ${warmObject.calls.length}`);
if (coldPacked.calls.length !== coldObject.calls.length)
  throw new Error(`cold packed and object runs differ in call count: ${coldPacked.calls.length} vs ${coldObject.calls.length}`);
if (setupListCalls !== Math.round(coldObject.calls.length - coldObject.result.nativeCallsPerFrame))
  throw new Error("the object cold run has a different setup size");

const totalCalls = warmPacked.calls.length;
const frameStart = totalCalls - frameCalls;
// The resource prefix is the setup list plus the warm-up frames. The steady
// frame reuses buffers and other resources created during warm-up, so their
// create ops must be in the trace.
const prefixCalls = frameStart;
if (prefixCalls <= setupListCalls) throw new Error("the warm-up frames were not captured");

const ids = new IdAllocator();
const prefixHandles = [];
for (let index = 0; index < prefixCalls; index++) {
  if (warmPacked.calls[index].op !== warmObject.calls[index].op)
    throw new Error(`prefix op mismatch at call ${index}`);
  prefixHandles.push(processCall(warmObject.calls[index], ids, warmPacked.calls[index]));
}
const frameHandles = [];
for (let index = frameStart; index < totalCalls; index++) {
  if (warmPacked.calls[index].op !== warmObject.calls[index].op)
    throw new Error(`frame op mismatch at call ${index - frameStart}`);
  frameHandles.push(processCall(warmObject.calls[index], ids, warmPacked.calls[index]));
}

// The repeat run must produce the same handle lists. Object ids are per run,
// but canonical ids depend only on create order and descriptor matching.
const repeatIds = new IdAllocator();
for (let index = 0; index < prefixCalls; index++) processCall(warmObjectRepeat.calls[index], repeatIds, warmPackedRepeat.calls[index]);
const repeatFrame = [];
for (let index = frameStart; index < totalCalls; index++)
  repeatFrame.push(processCall(warmObjectRepeat.calls[index], repeatIds, warmPackedRepeat.calls[index]));
const signature = (list) => JSON.stringify(list.map((entry) => [entry.handles, entry.aux]));
if (signature(frameHandles) !== signature(repeatFrame))
  throw new Error("the frame handle lists do not repeat across runs");
ids.finish();

const prefixPacked = warmPacked.calls.slice(0, prefixCalls);
const framePacked = warmPacked.calls.slice(frameStart);
for (let index = 0; index < framePacked.length; index++) {
  if (!sameCall(framePacked[index], warmPackedRepeat.calls[frameStart + index]))
    throw new Error(`the frame does not repeat at call ${index}`);
}

const payloadFrameBytes = payloadBytes(framePacked);
const payloadFrameFields = warmPacked.result.nativeFieldCount;
if (payloadFrameBytes !== 54876)
  throw new Error(`the captured frame transfers ${payloadFrameBytes} packed bytes, expected 54876`);
if (payloadFrameFields !== 9647)
  throw new Error(`the steady frame reads ${payloadFrameFields} packed fields, expected 9647`);

const allPacked = [...prefixPacked, ...framePacked];
const allHandles = [...prefixHandles, ...frameHandles];
const handleWords = allHandles.reduce((sum, entry) => sum + entry.handles.length + entry.aux.length, 0);
const headerWords = 8;
const buffer = Buffer.alloc(headerWords * 4 + recordBytes(allPacked, allHandles));
let at = 0;
const u32 = (value) => {
  buffer.writeUInt32LE(value >>> 0, at);
  at += 4;
};
buffer.write("H2PT", 0, 4, "ascii");
at = 4;
u32(4);
u32(prefixPacked.length);
u32(framePacked.length);
u32(allPacked.length);
u32(payloadFrameFields);
u32(payloadFrameBytes);
u32(handleWords);

for (let index = 0; index < allPacked.length; index++) {
  const call = allPacked[index];
  for (let word = 0; word < call.words.length; word++) u32(call.words[word]);
  u32(allHandles[index].handles.length);
  for (const handle of allHandles[index].handles) u32(handle);
  u32(allHandles[index].aux.length);
  for (const kind of allHandles[index].aux) u32(kind);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, buffer);

const bundleBytes = fs.readFileSync(bundlePath);
const traceBytes = fs.readFileSync(outPath);
const manifest = {
  capturedAt: new Date().toISOString(),
  abi: {
    version: 4,
    handlePolicy:
      "create order in the setup and the measured frame; object fields and labels match a resource to the oldest unbound create of its kind; FIFO otherwise",
    warmupFramesSkippedForIds: 5
  },
  bundle: {
    path: path.relative(spikeRoot, bundlePath),
    bytes: bundleBytes.length,
    sha256: createHash("sha256").update(bundleBytes).digest("hex")
  },
  result: {
    frames: warmPacked.result.frames,
    warmup: warmPacked.result.warmup,
    commandCount: warmPacked.result.commandCount,
    nativeCallsPerFrame: warmPacked.result.nativeCallsPerFrame,
    nativeBytesPerFrame: warmPacked.result.nativeBytesPerFrame,
    gpuCallsPerFrame: warmPacked.result.gpuCallsPerFrame
  },
  trace: {
    path: path.relative(spikeRoot, outPath),
    bytes: traceBytes.length,
    sha256: createHash("sha256").update(traceBytes).digest("hex"),
    setupCalls: prefixPacked.length,
    setupListCalls,
    warmupCalls: prefixPacked.length - setupListCalls,
    frameCalls: framePacked.length,
    framePayloadBytes: payloadFrameBytes,
    framePayloadFields: payloadFrameFields,
    handleWords,
    setupOps: histogram(prefixPacked),
    frameOps: histogram(framePacked),
    frameRepeated: true,
    handleListsRepeated: true
  },
  handles: {
    nextId: ids.next,
    matchedByFields: ids.matched,
    matchedByKindFallback: ids.unmatchedFields,
    synthetic: ids.synthetic,
    neverBoundCreates: ids.neverBound,
    byKind: ids.stats
  }
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

console.log(JSON.stringify({ abi: manifest.abi, trace: manifest.trace, handles: manifest.handles }, null, 2));
console.log(`wrote ${outPath}`);
