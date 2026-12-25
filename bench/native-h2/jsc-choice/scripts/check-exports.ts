// Checks that libjsc.so exports exactly the C API functions declared by the public headers,
// and no internal symbol that happens to start with JS.
//
//   bun scripts/check-exports.ts [--library <libjsc.so>] [--headers <dir>] [--ndk-tools <dir>]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const root = join(import.meta.dir, '..');
const { values } = parseArgs({
	options: {
		library: { type: 'string' },
		headers: { type: 'string' },
		'map-file': { type: 'string' },
		'ndk-tools': { type: 'string' },
	},
});
const sdk = process.env.ANDROID_HOME ?? `${process.env.HOME}/Library/Android/sdk`;
const ndk = process.env.ANDROID_NDK_HOME ?? join(sdk, 'ndk/28.2.13676358');
let ndkTools = values['ndk-tools'];
if (!ndkTools) {
	const prebuilt = join(ndk, 'toolchains/llvm/prebuilt');
	const host = existsSync(prebuilt)
		? readdirSync(prebuilt).find((name) => existsSync(join(prebuilt, name, 'bin/llvm-nm')))
		: undefined;
	if (host) ndkTools = join(prebuilt, host, 'bin');
}
if (!ndkTools) throw new Error('llvm-nm not found; pass --ndk-tools or set ANDROID_NDK_HOME');
const library = values.library ?? join(root, 'engines/webkit2545/jniLibs/arm64-v8a/libjsc.so');
const headers = values.headers ?? join(root, 'engines/webkit2545/include/JavaScriptCore');
const mapFile = values['map-file'] ?? join(root, 'scripts/jsc-api.map');

const mapText = readFileSync(mapFile, 'utf8');
const mapped = new Set(
	mapText
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.endsWith(';') && !line.startsWith('local:'))
		.map((line) => line.replace(/;$/, ''))
		.filter((line) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(line)),
);

const declared = new Set<string>();
for (const file of readdirSync(headers).filter((name) => name.endsWith('.h'))) {
	let text = readFileSync(join(headers, file), 'utf8');
	text = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');
	for (const match of text.matchAll(/\b(JS[A-Za-z0-9_]+)\s*\(/g)) {
		const name = match[1] as string;
		if (!name.startsWith('JSC_') && name !== 'JSObjectRef' && name !== 'JSValueRef') {
			declared.add(name);
		}
	}
}
if (/\bkJSClassDefinitionEmpty\b/.test(readFileSync(join(headers, 'JSObjectRef.h'), 'utf8'))) {
	declared.add('kJSClassDefinitionEmpty');
}

const nm = Bun.spawnSync([join(ndkTools, 'llvm-nm'), '-D', '--defined-only', library]);
if (nm.exitCode !== 0) throw new Error(`llvm-nm failed: ${nm.stderr}`);
const exported = new Set(
	nm.stdout
		.toString()
		.split('\n')
		.map((line) => line.trim().split(/\s+/).at(-1))
		.filter((name): name is string => Boolean(name)),
);

const errors: string[] = [];
for (const name of mapped) {
	if (!declared.has(name)) errors.push(`${name} is in the map but not declared by the headers`);
	if (!exported.has(name)) errors.push(`${name} is declared but not exported`);
}
for (const name of exported) {
	if (!mapped.has(name)) errors.push(`${name} is exported but not in the public API map`);
}
for (const name of declared) {
	if (!mapped.has(name)) errors.push(`${name} is declared but missing from the public API map`);
}
if (errors.length > 0) {
	for (const error of errors) console.error(error);
	process.exit(1);
}
console.log(`exports match the public API headers: ${exported.size} symbols`);
