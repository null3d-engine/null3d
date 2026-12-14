// Writes NOTICES.txt and SOURCE-OFFER.txt beside a built libjsc.so. build-webkit.sh runs it.
// Every linked component has licence texts beside its source; this script refuses to finish if one
// of those files is missing.
//
//   bun scripts/notices.ts --work <dir> --out <dir> --ndk <dir>
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

interface LicenceFile {
	label: string;
	path: string;
	display?: string;
}

interface Component {
	name: string;
	description: string;
	files: LicenceFile[];
	note?: string;
}

const root = join(import.meta.dir, '..');
const { values } = parseArgs({
	options: {
		work: { type: 'string' },
		out: { type: 'string' },
		ndk: { type: 'string' },
		'sdk-root': { type: 'string' },
	},
});
const work = values.work ?? join(root, 'downloads/webkit2545');
const out = values.out ?? join(root, 'engines/webkit2545');
const sdkRoot =
	values['sdk-root'] ??
	process.env.ANDROID_HOME ??
	process.env.ANDROID_SDK_ROOT ??
	`${process.env.HOME}/Library/Android/sdk`;
const ndk = values.ndk ?? process.env.ANDROID_NDK_HOME ?? join(sdkRoot, 'ndk/28.2.13676358');
const manifestPath = join(out, 'build-manifest.json');
if (!existsSync(manifestPath)) throw new Error(`missing ${manifestPath}; run manifest.ts first`);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
	inputs: {
		webkit: { version: string; url: string; sha256: string };
		icu: { version: string; url: string; sourceSha256: string; dataSha256: string };
		patch: { file: string; sha256: string };
		apiMap: { file: string; sha256: string };
		icuDataFilter: { file: string; sha256: string };
	};
	outputs: Record<string, { file: string; bytes: number; sha256: string }>;
};

const prebuilt = join(ndk, 'toolchains/llvm/prebuilt');
const ndkNoticeDirectory = existsSync(prebuilt)
	? readdirSync(prebuilt).find((name) => existsSync(join(prebuilt, name, 'NOTICE')))
	: undefined;
if (!ndkNoticeDirectory) throw new Error(`no NDK NOTICE under ${prebuilt}`);

const webkit = 'webkitgtk-2.54.5';
const jsCore = `${webkit}/Source/JavaScriptCore`;
const wtf = `${webkit}/Source/WTF`;
const components: Component[] = [
	{
		name: 'WebKit: JavaScriptCore, WTF, bmalloc and libpas',
		description: `JavaScript engine, C API, runtime and memory allocator from WebKitGTK ${manifest.inputs.webkit.version}`,
		files: [
			{ label: 'LGPL, version 2 or later', path: `${jsCore}/COPYING.LIB` },
			{ label: 'WebKit BSD licence', path: `${webkit}/Source/WebCore/LICENSE-APPLE` },
		],
		note: 'Individual source files carry their own copyright and licence notices. The exact source is offered below and in SOURCE-OFFER.txt.',
	},
	{
		name: 'WebKit disassembler (ARM64 Binja)',
		description: 'ARM64 disassembler implementation linked into JavaScriptCore',
		files: [
			{ label: 'Apache License 2.0', path: `${jsCore}/disassembler/ARM64/LICENSE-binja.txt` },
		],
	},
	{
		name: 'Zydis and Zycore',
		description: 'Disassembler library linked into JavaScriptCore',
		files: [
			{ label: 'Zydis licence', path: `${jsCore}/disassembler/zydis/LICENSE-zydis.txt` },
			{ label: 'Zycore licence', path: `${jsCore}/disassembler/zydis/LICENSE-zycore.txt` },
		],
	},
	{
		name: 'International Components for Unicode (ICU)',
		description: `Unicode and internationalisation library, version ${manifest.inputs.icu.version}, linked statically with English locale data`,
		files: [{ label: 'Unicode License V3 and third-party notices', path: 'icu/LICENSE' }],
	},
	{
		name: 'simdutf',
		description: 'SIMD UTF conversion routines linked into WTF',
		files: [{ label: 'MIT licence', path: `${wtf}/wtf/simdutf/LICENSE-simdutf.txt` }],
	},
	{
		name: 'fast_float',
		description: 'Floating-point parsing routines linked into WTF',
		files: [{ label: 'Apache License 2.0', path: `${wtf}/wtf/fast_float/LICENSE` }],
	},
	{
		name: 'double-conversion (dtoa)',
		description: 'Number conversion routines linked into WTF',
		files: [{ label: 'BSD licence', path: `${wtf}/wtf/dtoa/LICENSE` }],
	},
	{
		name: 'Dragonbox',
		description: 'Floating-point formatting routines linked into WTF',
		files: [{ label: 'Apache License 2.0', path: `${wtf}/LICENSE-dragonbox.txt` }],
	},
	{
		name: 'SIMDe',
		description: 'SIMD helper headers used by WTF and JavaScriptCore',
		files: [{ label: 'MIT licence', path: `${wtf}/LICENSE-simde.txt` }],
	},
	{
		name: 'LLVM profiling utilities',
		description: 'Headers derived from LLVM used by WTF profiling',
		files: [{ label: 'Apache License 2.0 with LLVM Exceptions', path: `${wtf}/LICENSE-LLVM.txt` }],
	},
	{
		name: 'libc++ headers',
		description: 'C++ standard library headers carried with WTF',
		files: [{ label: 'NCSA and MIT licences', path: `${wtf}/LICENSE-libc++.txt` }],
	},
	{
		name: 'Android NDK runtime',
		description:
			'Statically linked libc++, libc++abi, compiler-rt builtins and libatomic from Android NDK 28.2.13676358',
		files: [
			{
				label: 'LLVM Project, libc++, libc++abi and compiler-rt licences',
				path: join(prebuilt, ndkNoticeDirectory, 'NOTICE'),
				display: `android-ndk/toolchains/llvm/prebuilt/${ndkNoticeDirectory}/NOTICE`,
			},
		],
	},
];
const notLinked =
	'WebKit Core, WebKit, WebInspectorUI, mimalloc and temporal_rs/icu4x are in the WebKitGTK 2.54.5 source tree but are not linked into this library.';

function readLicence(file: LicenceFile): string {
	const path = file.path.startsWith('/') ? file.path : join(work, file.path);
	if (!existsSync(path)) throw new Error(`missing licence file ${file.path}`);
	const text = readFileSync(path, 'utf8').trimEnd();
	if (text.length === 0) throw new Error(`empty licence file ${file.path}`);
	return text;
}

const lines: string[] = [];
lines.push('THIRD-PARTY SOFTWARE NOTICES FOR libjsc.so');
lines.push('===========================================');
lines.push('');
lines.push('This file lists the third-party components linked into libjsc.so and includes their');
lines.push('licence texts. Ship this file with every app that contains libjsc.so, and follow');
lines.push('SOURCE-OFFER.txt for the source and replaceability duties.');
lines.push('');
lines.push(`WebKitGTK release: ${manifest.inputs.webkit.version}`);
lines.push(`WebKitGTK source: ${manifest.inputs.webkit.url}`);
lines.push(`WebKitGTK SHA-256: ${manifest.inputs.webkit.sha256}`);
lines.push(`ICU release: ${manifest.inputs.icu.version}`);
lines.push('');
lines.push('Built libraries:');
for (const [abi, entry] of Object.entries(manifest.outputs)) {
	lines.push(`  ${abi}: ${entry.file}, ${entry.bytes} bytes, SHA-256 ${entry.sha256}`);
}
lines.push('');
lines.push('Linked components:');
for (const component of components) {
	lines.push(`- ${component.name}: ${component.description}`);
	for (const file of component.files)
		lines.push(`  Licence: ${file.label} (${file.display ?? file.path})`);
	if (component.note) lines.push(`  ${component.note}`);
}
lines.push('');
lines.push(notLinked);
lines.push('');
const seen = new Set<string>();
for (const component of components) {
	for (const file of component.files) {
		const text = readLicence(file);
		const hash = createHash('sha256').update(text).digest('hex');
		lines.push('');
		lines.push('==============================================================================');
		lines.push(`${component.name}: ${file.label}`);
		lines.push(`Source file: ${file.display ?? file.path}`);
		lines.push('==============================================================================');
		lines.push('');
		if (seen.has(hash)) {
			lines.push('The licence text is identical to the one printed above for the same licence.');
		} else {
			seen.add(hash);
			lines.push(text);
		}
	}
}
lines.push('');
function writeNotice(name: string, content: string[]): void {
	const text = content
		.join('\n')
		.replace(/[ \t]+$/gm, '')
		.replace(/\n+$/, '');
	writeFileSync(join(out, name), `${text}\n`);
}

writeNotice('NOTICES.txt', lines);

const sourceLines = [
	'SOURCE OFFER AND APP TERMS FOR libjsc.so',
	'=======================================',
	'',
	'This file is practical guidance drawn from the licence texts. It is not legal advice.',
	'The library contains WebKit JavaScriptCore under the LGPL, version 2 or later, ICU under the',
	'Unicode License V3, and the other components listed in NOTICES.txt.',
	'',
	'Exact corresponding source',
	'--------------------------',
	`WebKitGTK ${manifest.inputs.webkit.version}: ${manifest.inputs.webkit.url}`,
	`  SHA-256 ${manifest.inputs.webkit.sha256}`,
	`ICU ${manifest.inputs.icu.version} source: ${manifest.inputs.icu.url}/icu4c-${manifest.inputs.icu.version}-sources.tgz`,
	`  SHA-256 ${manifest.inputs.icu.sourceSha256}`,
	`ICU ${manifest.inputs.icu.version} data: ${manifest.inputs.icu.url}/icu4c-${manifest.inputs.icu.version}-data.zip`,
	`  SHA-256 ${manifest.inputs.icu.dataSha256}`,
	`Our patch: bench/native-h2/jsc-choice/${manifest.inputs.patch.file}`,
	`  SHA-256 ${manifest.inputs.patch.sha256}`,
	`Our API export map: bench/native-h2/jsc-choice/${manifest.inputs.apiMap.file}`,
	`  SHA-256 ${manifest.inputs.apiMap.sha256}`,
	`Our ICU data filter: bench/native-h2/jsc-choice/${manifest.inputs.icuDataFilter.file}`,
	`  SHA-256 ${manifest.inputs.icuDataFilter.sha256}`,
	'Our build script and manifest: bench/native-h2/jsc-choice/scripts/build-webkit.sh and',
	'  engines/webkit2545/build-manifest.json beside the built library.',
	'',
	'What every app that ships libjsc.so must do',
	'-------------------------------------------',
	'1. Include NOTICES.txt in the app, for example on a legal notices screen, and make it readable',
	'   without network access.',
	'2. Give every recipient of the app access to the exact corresponding source above. A written',
	'   offer that stays valid for at least three years, or an accompanying source archive, meets',
	'   the LGPL. Include any changes you make to WebKit, ICU or the build scripts under the same',
	'   licences. Keep the offer updated when you replace the library with a newer WebKit release.',
	'3. Keep libjsc.so a separate replaceable shared library. Never link it into libnull3d_native.so',
	'   or another library. Its SONAME is libjsc.so, and apps load it by that name.',
	'4. An Android app is signed, so a user cannot simply drop in another .so. Tell users how to',
	'   rebuild the app with a different libjsc.so and re-sign it with their own key. A short',
	'   description of the build commands, the patched source and the APK signing step is enough',
	'   when the source offer gives the rest.',
	'5. Your app terms must allow reverse engineering for debugging modifications to libjsc.so,',
	'   and must not forbid rebuilding or replacing it. Suggested wording:',
	'',
	'   <APP NAME> includes the JavaScriptCore library under the GNU Lesser General Public',
	'   License, version 2 or later. You may modify and replace that library for your own use.',
	'   The corresponding source is available at <SOURCE OFFER URL OR CONTACT>. <APP NAME> does',
	'   not restrict reverse engineering that is needed to debug such modifications.',
	'',
	'How to rebuild and replace the library',
	'--------------------------------------',
	'1. Fetch the pinned WebKitGTK and ICU files listed above, or run',
	'   bench/native-h2/jsc-choice/scripts/fetch-engines.sh and then',
	'   bench/native-h2/jsc-choice/scripts/build-webkit.sh.',
	'2. Make your change in the extracted WebKit or ICU source, record its hashes, and run the',
	'   build script again. It writes a new build-manifest.json and fresh NOTICES.txt and',
	'   SOURCE-OFFER.txt beside the libraries.',
	'3. Replace lib/<abi>/libjsc.so in the app APK, check the APK with',
	'   bench/native-h2/jsc-choice/scripts/check-alignment.ts, then align and sign the APK again',
	'   with your own key. Install and test the rebuilt app.',
	'',
	"The app also uses Dawn and null3D's own native libraries; their notices and licences are a",
	'separate matter for the null3D Android library.',
	'',
];
writeNotice('SOURCE-OFFER.txt', sourceLines);
console.log(`wrote ${join(out, 'NOTICES.txt')} and ${join(out, 'SOURCE-OFFER.txt')}`);
