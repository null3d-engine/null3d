// Extracts the WGSL the replay's setup pipelines need from the engine's
// generated shader build. The replay bundle stubs shader modules; this tool
// takes the real `lit`, `final` and `mipmap` programs instead.
//
//   node extract-shaders.cjs [--out <path>]
//
// The generated file is ignored by git. Run `bun run shaders` first when it is
// missing.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const here = __dirname;
const spikeRoot = path.resolve(here, '..');
const repoRoot = path.resolve(spikeRoot, '..', '..', '..');

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at === -1 ? fallback : process.argv[at + 1];
}

const generated = path.resolve(
  option('--generated', path.join(repoRoot, 'packages', 'engine', 'src', 'generated', 'shaders-wgsl.js'))
);
const outPath = path.resolve(option('--out', path.join(spikeRoot, 'build', 'trace', 'h2-shaders.json')));

if (!fs.existsSync(generated)) {
  console.error(`error: the generated WGSL is missing at ${generated}`);
  console.error('run first: bun run shaders');
  process.exit(1);
}

(async () => {
  const module = await import(pathToFileURL(generated).href);
  const shaders = module.SHADERS;
  const wanted = ['lit', 'final', 'mipmap'];
  const out = {};
  for (const key of wanted) {
    const variant = shaders?.[key]?.webgpu;
    if (variant?.wgsl?.source === undefined) {
      console.error(`error: ${key} has no webgpu WGSL in ${generated}`);
      process.exit(1);
    }
    out[key] = {
      source: variant.wgsl.source,
      pipelines: variant.wgsl.pipelines ?? {}
    };
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(out)}\n`);
  console.log(JSON.stringify({
    path: path.relative(spikeRoot, outPath),
    bytes: fs.statSync(outPath).size,
    shaders: Object.fromEntries(Object.entries(out).map(([key, value]) => [key, {
      sourceBytes: value.source.length,
      pipelines: Object.keys(value.pipelines)
    }]))
  }, null, 2));
})();
