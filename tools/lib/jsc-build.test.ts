import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyJscBuild } from './jsc-build.ts';

const ROOT = join(import.meta.dir, '../..');
const JSC = join(ROOT, 'bench/native-h2/jsc-choice');

function sha(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function pinnedFile(file: string): { file: string; sha256: string } {
	return { file, sha256: sha(readFileSync(join(JSC, file))) };
}

function manifestFor(
	library: Buffer,
	options: { host?: string; abi?: 'arm64-v8a' | 'x86_64'; ndk?: string } = {},
): Record<string, unknown> {
	const abi = options.abi ?? 'x86_64';
	return {
		engine: 'webkit2545',
		inputs: {
			webkit: {
				version: '2.54.5',
				url: 'https://webkitgtk.org/releases/webkitgtk-2.54.5.tar.xz',
				sha256: '006a84c92c71a7f168d4dce7db8b3cbe7bd92fe6cb5c87565cdbfd56aedbd7b1',
			},
			icu: {
				version: '79.1',
				url: 'https://github.com/unicode-org/icu/releases/download/release-79.1',
				sourceSha256: '06fa63ecb521048f8082f12ad988f6b678d90cbd88aafce24cbc94902b191d99',
				dataSha256: 'b3a430009bb5fab77b1a4b98fab85cc8f887e26d4e4166121724298ae14d7224',
			},
			patch: pinnedFile('scripts/webkit-android.patch'),
			apiMap: pinnedFile('scripts/jsc-api.map'),
			icuDataFilter: pinnedFile('scripts/icu-data-filter.json'),
			marker: 'input-marker',
		},
		build: {
			apiLevel: 29,
			abis: [abi],
			configuration: 'Release',
			cFlags: '-g0 <prefix maps>',
			cxxFlags: '-g0 -DU_STATIC_IMPLEMENTATION=1 <prefix maps>',
			icuCFlags: '-O2 -fPIC -ffunction-sections -fdata-sections <prefix maps>',
			icuCxxFlags: '-O2 -fPIC -ffunction-sections -fdata-sections <prefix maps>',
			linkerFlags:
				'-Wl,-z,max-page-size=16384 -Wl,--gc-sections -Wl,--no-undefined -Wl,--version-script=<root>/scripts/jsc-api.map',
			filePrefixMaps: ['<work>=/webkit', '<ndk>=/ndk', '<root>=/jsc-choice'],
			soname: 'libjsc.so',
		},
		tools: {
			host: options.host ?? 'Linux x86_64',
			ndk: options.ndk ?? '28.2.13676358 (r28c)',
			clang: 'Android (13624864) clang version 19.0.1',
			cmake: 'cmake version 3.22.1-g37088a8',
			ninja: '1.10.2',
			perl: 'perl v5.34.1',
			python: 'Python 3.11.10',
			ruby: 'ruby 3.2.2',
			gperf: 'GNU gperf 3.1',
			patch: 'patch 2.7.6',
			tar: 'tar 1.34',
		},
		outputs: {
			[abi]: {
				file: `${abi}/libjsc.so`,
				bytes: library.length,
				sha256: sha(library),
			},
		},
	};
}

function check(
	manifest: Record<string, unknown>,
	bytes = Buffer.from('not an ELF file'),
	checkAlignment = false,
): ReturnType<typeof verifyJscBuild> {
	const folder = mkdtempSync(join(tmpdir(), 'null3d-jsc-'));
	try {
		const library = join(folder, 'libjsc.so');
		const manifestPath = join(folder, 'build-manifest.json');
		writeFileSync(library, bytes);
		writeFileSync(manifestPath, JSON.stringify(manifest));
		return verifyJscBuild({
			root: ROOT,
			abi: 'x86_64',
			library,
			manifestPath,
			checkAlignment,
		});
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

describe('libjsc build verification', () => {
	const bytes = Buffer.from('not an ELF file');

	test('accepts an unpinned Linux build whose manifest and inputs match', () => {
		const verified = check(manifestFor(bytes));
		expect(verified.builderOs).toBe('linux');
		expect(verified.pinned).toBe(false);
		expect(verified.sha256).toBe(sha(bytes));
	});

	test('rejects a macOS build whose bytes differ from the pinned hash', () => {
		expect(() => check(manifestFor(bytes, { host: 'macOS 26.7.3 Darwin arm64' }))).toThrow(
			/expected the pinned darwin/,
		);
	});

	test('rejects changed inputs, build flags, tools and output hashes', () => {
		const changedInput = manifestFor(bytes) as { inputs: { webkit: { version: string } } };
		changedInput.inputs.webkit.version = '2.54.4';
		expect(() => check(changedInput)).toThrow(/webkit inputs/);

		const changedFlags = manifestFor(bytes) as { build: { cxxFlags: string } };
		changedFlags.build.cxxFlags = '-O0';
		expect(() => check(changedFlags)).toThrow(/C\+\+ flags/);

		const changedNdk = manifestFor(bytes, { ndk: '27.0.0 (old)' });
		expect(() => check(changedNdk)).toThrow(/NDK/);

		const changedHost = manifestFor(bytes, { host: 'Windows 11' });
		expect(() => check(changedHost)).toThrow(/unsupported host/);

		const changedOutput = manifestFor(bytes) as {
			outputs: { x86_64: { sha256: string } };
		};
		changedOutput.outputs.x86_64.sha256 = '0'.repeat(64);
		expect(() => check(changedOutput)).toThrow(/output SHA-256/);
	});

	test('checks 16 KB alignment by default', () => {
		expect(() => check(manifestFor(bytes), bytes, true)).toThrow(/not an ELF/);
	});
});
