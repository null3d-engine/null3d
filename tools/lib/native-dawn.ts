// The pinned Dawn release that the shared host links for WebGPU: the binaries-158.1.0 archives
// published by react-native-skia, the same release that the A0 spikes used. Archives download once
// into a shared cache, every archive and library is verified by SHA-256, and the headers and
// platform library extract under target/native-dawn, which git ignores.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { ndkTools } from '../build-native.ts';
import { readZipEntries, readZipEntryBytes } from './native-16kb.ts';

const REPO_ROOT = join(import.meta.dirname, '../..');

/** The licence text copied from the pinned Dawn release. */
export const DAWN_LICENSE_FILE = 'native/third_party/dawn/LICENSE';
export const DAWN_LICENSE_SHA256 =
	'0493f897193af1796d5054659f45ec7d4c5af648fa67a99f01d30e55cc805abc';

/** The pinned Dawn Android archives, by ABI. */
const DAWN_ANDROID = {
	'arm64-v8a': {
		name: 'dawn-android-arm64-v8a.zip',
		sha256: '9d6ba71daeb9b10b0209d542a0579bbb55dcf9be88af1792aaa5681b92860b94',
		library: 'arm64-v8a/libwebgpu_dawn.so',
		library_sha256: '261d75c1b1844d2650c8d97419da3a2da88fff7c9cfe59c0bd5bf2738b827e4a',
	},
	x86_64: {
		name: 'dawn-android-x86_64.zip',
		sha256: '2dc9d121cd1d03b9d864daf42ea89363ac7aa9307194bfd624d13243ec744335',
		library: 'x86_64/libwebgpu_dawn.so',
		library_sha256: '532990b49040ecee655df661e071c8fbb012eb02dbd3caeefa791fac26adbc2d',
	},
} as const;

/** The pinned Dawn release and the archives a native build uses. */
export const DAWN = {
	version: '158.1.0',
	tag: 'binaries-158.1.0',
	base_url: 'https://github.com/wcandillon/react-native-skia/releases/download/binaries-158.1.0',
	source: {
		repository: 'https://dawn.googlesource.com/dawn.git',
		commit: '1716e88cc9e58398fab5d4473f7f2e858667b677',
		patches: [
			'metal-platforms.patch',
			'metal-suspend-submissions-in-background.patch',
			'vulkan-fifo-three-images-android.patch',
		],
	},
	license_file: DAWN_LICENSE_FILE,
	license_sha256: DAWN_LICENSE_SHA256,
	headers: {
		name: 'dawn-headers.zip',
		sha256: '52306f91ada60f507924ae2b377423b4630ba2610f6921771026831d1dcd7ee6',
	},
	macos: {
		name: 'dawn-apple-macos.zip',
		sha256: '79f72607b6793e299fa6668c3c589f96f90f581b28a7782b6688239607facb9b',
		library: 'libwebgpu_dawn.a',
		library_sha256: 'e8a258afaabba308eda6e7913a0d165e95d63511f51a6b23ce68238c5c151fe6',
	},
	android: DAWN_ANDROID['arm64-v8a'],
	androidAbis: DAWN_ANDROID,
} as const;

export type DawnTarget = 'macos' | 'android';
export type DawnAndroidAbi = keyof typeof DAWN_ANDROID;

/** The NDK's shared C++ runtime, which the Dawn shared library requires on Android. */
export const ANDROID_CXX_SHARED_SHA256 =
	'ab4e6c71b96b851de45a8a9bd86369e7dbc2130a44b3b4520564be94847910f2';

const ANDROID_CXX_SHARED: Readonly<Record<DawnAndroidAbi, { triple: string; sha256: string }>> = {
	'arm64-v8a': { triple: 'aarch64-linux-android', sha256: ANDROID_CXX_SHARED_SHA256 },
	x86_64: {
		triple: 'x86_64-linux-android',
		sha256: 'e4cd73c8a3607269f3be58d15c21f78bff112e27f9398d6261e5f965668f8746',
	},
};

export function androidCxxShared(abi: DawnAndroidAbi = 'arm64-v8a'): {
	path: string;
	sha256: string;
} {
	const { triple, sha256: expected } = ANDROID_CXX_SHARED[abi];
	const path = join(ndkTools(), `../sysroot/usr/lib/${triple}/libc++_shared.so`);
	if (!existsSync(path)) throw new Error(`missing the NDK shared C++ runtime: ${path}`);
	return { path, sha256: expected };
}

export interface DawnBuild {
	readonly target: DawnTarget;
	readonly include_dir: string;
	readonly library: string;
	readonly library_sha256: string;
	readonly archive: string;
	readonly archive_sha256: string;
}

/** The folder that holds the downloaded archives, shared with the A0 spikes by default. */
function archiveCache(): string {
	const configured = process.env.NULL3D_DAWN_CACHE ?? process.env.H2_DAWN_CACHE;
	if (configured) return configured;
	if (process.platform === 'darwin') return join(homedir(), 'Library/Caches/h2-dawn', DAWN.tag);
	const cacheRoot = process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache');
	return join(cacheRoot, 'h2-dawn', DAWN.tag);
}

function sha256(bytes: Uint8Array): string {
	return createHash('sha256')
		.update(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
		.digest('hex');
}

async function verifiedArchive(name: string, expected: string): Promise<string> {
	const folder = archiveCache();
	mkdirSync(folder, { recursive: true });
	const archive = join(folder, name);
	if (existsSync(archive) && sha256(readFileSync(archive)) === expected) return archive;
	const url = `${DAWN.base_url}/${name}`;
	const response = await fetch(url, { redirect: 'follow' });
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	const actual = sha256(bytes);
	if (actual !== expected) {
		throw new Error(`${name}: SHA-256 ${actual}, expected ${expected}`);
	}
	const temporary = `${archive}.download`;
	writeFileSync(temporary, bytes);
	renameSync(temporary, archive);
	return archive;
}

function extract(archive: string, into: string): void {
	const bytes = readFileSync(archive);
	for (const entry of readZipEntries(bytes)) {
		if (entry.name.endsWith('/')) continue;
		if (entry.name.startsWith('/') || entry.name.split('/').includes('..')) {
			throw new Error(`Dawn archive entry names an unsafe path: ${entry.name}`);
		}
		const out = join(into, entry.name);
		mkdirSync(dirname(out), { recursive: true });
		writeFileSync(out, readZipEntryBytes(bytes, entry));
	}
}

/** The text that ships with a package containing the Dawn WebGPU library. */
export function dawnNoticeText(
	target: DawnTarget,
	build: DawnBuild,
	abi: DawnAndroidAbi = 'arm64-v8a',
): string {
	const license = readFileSync(join(REPO_ROOT, DAWN_LICENSE_FILE), 'utf8');
	const platform = target === 'android' ? DAWN_ANDROID[abi] : DAWN.macos;
	return [
		'Dawn WebGPU implementation',
		'===========================',
		'',
		`This package includes libwebgpu_dawn built from the Dawn source revision`,
		`${DAWN.source.commit} (${DAWN.source.repository}).`,
		'',
		`Upstream release: ${DAWN.tag} from ${DAWN.base_url}`,
		`Source archive: ${platform.name} (SHA-256 ${build.archive_sha256})`,
		`Headers archive: ${DAWN.headers.name} (SHA-256 ${DAWN.headers.sha256})`,
		`Library: ${platform.library} (SHA-256 ${build.library_sha256})`,
		'',
		'Patches applied by the release:',
		...DAWN.source.patches.map((patch) => `- ${patch}`),
		'',
		'Licence: BSD-3-Clause',
		`Licence text: ${DAWN.license_file} (SHA-256 ${DAWN.license_sha256})`,
		'',
		license,
		'',
	].join('\n');
}

/** Writes the Dawn notice and build manifest beside a packaged library. */
export function writeDawnNotices(
	target: DawnTarget,
	build: DawnBuild,
	outDir: string,
	abi: DawnAndroidAbi = 'arm64-v8a',
): { notice: string; manifest: string } {
	mkdirSync(outDir, { recursive: true });
	const notice = join(outDir, 'DAWN-NOTICES.txt');
	const manifest = join(outDir, 'dawn-build-manifest.json');
	writeFileSync(notice, dawnNoticeText(target, build, abi));
	const platform = target === 'android' ? DAWN_ANDROID[abi] : DAWN.macos;
	writeFileSync(
		manifest,
		`${JSON.stringify(
			{
				name: 'Dawn',
				version: DAWN.version,
				tag: DAWN.tag,
				source: DAWN.source,
				archive: platform.name,
				archive_sha256: build.archive_sha256,
				headers: DAWN.headers,
				library: platform.library,
				library_sha256: build.library_sha256,
				license: {
					file: DAWN.license_file,
					sha256: DAWN.license_sha256,
					spdx: 'BSD-3-Clause',
				},
				notices: 'DAWN-NOTICES.txt',
			},
			null,
			'\t',
		)}\n`,
	);
	return { notice, manifest };
}

/** The folder where an Android ABI's Dawn headers and library extract. */
export function androidDawnOutputDir(abi: DawnAndroidAbi): string {
	return join(REPO_ROOT, 'target/native-dawn', `android-${abi}`);
}

/** Downloads, verifies and extracts the pinned Dawn headers and library for one platform. */
export async function prepareDawn(
	target: DawnTarget = 'macos',
	abi: DawnAndroidAbi = 'arm64-v8a',
): Promise<DawnBuild> {
	const platform = target === 'android' ? DAWN_ANDROID[abi] : DAWN.macos;
	const headers = await verifiedArchive(DAWN.headers.name, DAWN.headers.sha256);
	const libraryArchive = await verifiedArchive(platform.name, platform.sha256);
	const out =
		target === 'android'
			? androidDawnOutputDir(abi)
			: join(REPO_ROOT, 'target/native-dawn', target);
	const marker = join(out, '.verified');
	const expected = `${DAWN.headers.sha256}:${platform.sha256}`;
	const library = join(out, platform.library);
	if (
		!existsSync(marker) ||
		readFileSync(marker, 'utf8').trim() !== expected ||
		!existsSync(library)
	) {
		rmSync(out, { recursive: true, force: true });
		mkdirSync(out, { recursive: true });
		extract(headers, out);
		extract(libraryArchive, out);
		writeFileSync(marker, `${expected}\n`);
	}
	const actual = sha256(readFileSync(library));
	if (actual !== platform.library_sha256) {
		throw new Error(`${library}: SHA-256 ${actual}, expected ${platform.library_sha256}`);
	}
	const committedLicensePath = join(REPO_ROOT, DAWN_LICENSE_FILE);
	if (!existsSync(committedLicensePath)) {
		throw new Error(`missing the committed Dawn licence: ${committedLicensePath}`);
	}
	const committedLicenseHash = sha256(readFileSync(committedLicensePath));
	if (committedLicenseHash !== DAWN_LICENSE_SHA256) {
		throw new Error(
			`${committedLicensePath}: SHA-256 ${committedLicenseHash}, expected ${DAWN_LICENSE_SHA256}`,
		);
	}
	const extractedLicensePath = join(out, 'LICENSE');
	if (!existsSync(extractedLicensePath)) {
		throw new Error(`the Dawn headers archive holds no LICENSE: ${extractedLicensePath}`);
	}
	const extractedLicenseHash = sha256(readFileSync(extractedLicensePath));
	if (extractedLicenseHash !== DAWN_LICENSE_SHA256) {
		throw new Error(
			`${extractedLicensePath}: SHA-256 ${extractedLicenseHash}, expected ${DAWN_LICENSE_SHA256}`,
		);
	}
	return {
		target,
		include_dir: join(out, 'include'),
		library,
		library_sha256: platform.library_sha256,
		archive: libraryArchive,
		archive_sha256: platform.sha256,
	};
}
