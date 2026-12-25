// Records what built one libjsc.so and the hashes of its outputs. build-webkit.sh runs it after
// the build, and copies its JSON into the engine folder.
//
//   bun scripts/manifest.ts --work <dir> --out <file> --abis a,b ...
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { JSC_BUILD_FILES } from '../../../../tools/lib/jsc-build.ts';

function sha256(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function output(command: string[]): string {
	const result = Bun.spawnSync(command);
	if (result.exitCode !== 0) return 'unavailable';
	return result.stdout.toString().trim();
}

const { values } = parseArgs({
	options: {
		out: { type: 'string' },
		abis: { type: 'string' },
		'api-level': { type: 'string' },
		ndk: { type: 'string' },
		'ndk-tools': { type: 'string' },
		'cmake-tools': { type: 'string' },
		root: { type: 'string' },
		'webkit-url': { type: 'string' },
		'webkit-version': { type: 'string' },
		'webkit-sha256': { type: 'string' },
		'icu-url': { type: 'string' },
		'icu-version': { type: 'string' },
		'icu-source-sha256': { type: 'string' },
		'icu-data-sha256': { type: 'string' },
		marker: { type: 'string' },
		'c-flags': { type: 'string' },
		'cxx-flags': { type: 'string' },
		'icu-c-flags': { type: 'string' },
		'icu-cxx-flags': { type: 'string' },
		'linker-flags': { type: 'string' },
		'prefix-maps': { type: 'string' },
	},
});
const required = (name: keyof typeof values): string => {
	const value = values[name];
	if (!value) throw new Error(`missing --${String(name)}`);
	return value;
};

const root = required('root');
const out = required('out');
const ndk = required('ndk');
const ndkTools = required('ndk-tools');
const cmakeTools = required('cmake-tools');
const abis = required('abis').split(',').filter(Boolean);

const ndkProperties = readFileSync(join(ndk, 'source.properties'), 'utf8');
const property = (name: string) =>
	ndkProperties.match(new RegExp(`^${name} = (.*)$`, 'm'))?.[1]?.trim() ?? '';
const hostName = output(['uname', '-sm']);
let swVersText = '';
try {
	const swVers = Bun.spawnSync(['sw_vers']);
	if (swVers.exitCode === 0) {
		swVersText = swVers.stdout
			.toString()
			.split('\n')
			.filter(Boolean)
			.map((line) => line.replace(/^.*:\s*/, ''))
			.join(' ');
	}
} catch {
	// sw_vers exists on macOS only; other builders keep the uname description.
}
const hostDescription = swVersText === '' ? hostName : `${swVersText} ${hostName}`;

const outputs = Object.fromEntries(
	abis.map((abi) => {
		const path = join(root, 'engines', 'webkit2545', 'jniLibs', abi, 'libjsc.so');
		return [abi, { file: `${abi}/libjsc.so`, bytes: statSync(path).size, sha256: sha256(path) }];
	}),
);

const manifest = {
	engine: 'webkit2545',
	inputs: {
		webkit: {
			version: required('webkit-version'),
			url: required('webkit-url'),
			sha256: required('webkit-sha256'),
		},
		icu: {
			version: required('icu-version'),
			url: required('icu-url'),
			sourceSha256: required('icu-source-sha256'),
			dataSha256: required('icu-data-sha256'),
		},
		patch: {
			file: 'scripts/webkit-android.patch',
			sha256: sha256(join(root, 'scripts/webkit-android.patch')),
		},
		apiMap: { file: 'scripts/jsc-api.map', sha256: sha256(join(root, 'scripts/jsc-api.map')) },
		icuDataFilter: {
			file: 'scripts/icu-data-filter.json',
			sha256: sha256(join(root, 'scripts/icu-data-filter.json')),
		},
		scripts: Object.fromEntries(
			JSC_BUILD_FILES.map((file) => [file, { file, sha256: sha256(join(root, file)) }]),
		),
		marker: required('marker'),
	},
	build: {
		apiLevel: Number(required('api-level')),
		abis,
		configuration: 'Release',
		cFlags: required('c-flags'),
		cxxFlags: required('cxx-flags'),
		icuCFlags: required('icu-c-flags'),
		icuCxxFlags: required('icu-cxx-flags'),
		linkerFlags: required('linker-flags'),
		filePrefixMaps: required('prefix-maps').split(' '),
		soname: 'libjsc.so',
	},
	tools: {
		host: hostDescription,
		ndk: `${property('Pkg.Revision')} (${property('Pkg.ReleaseName')})`,
		clang: output([join(ndkTools, 'clang'), '--version']).split('\n')[0],
		cmake: output([join(cmakeTools, 'cmake'), '--version']).split('\n')[0],
		ninja: output([join(cmakeTools, 'ninja'), '--version']),
		perl: output(['perl', '-e', 'print "perl $^V"']).split('\n')[0],
		python: output(['python3', '--version']).split('\n')[0],
		ruby: output(['ruby', '--version']).split('\n')[0],
		gperf: output(['gperf', '--version']).split('\n')[0],
		patch: output(['patch', '--version']).split('\n')[0],
		tar: output(['tar', '--version']).split('\n')[0],
	},
	outputs,
};

// Biome keeps short string arrays on one line, and the manifest holds only those arrays.
const json = JSON.stringify(manifest, null, '\t').replace(
	/\[\n((?:\t+"[^"]+",?\n)+)\t+\]/g,
	(_, items: string) =>
		`[${items
			.trim()
			.split('\n')
			.map((item) => item.trim().replace(/,$/, ''))
			.join(', ')}]`,
);
writeFileSync(out, `${json}\n`);
console.log(`wrote ${out}`);
