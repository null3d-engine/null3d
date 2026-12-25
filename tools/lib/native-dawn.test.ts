import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	DAWN,
	DAWN_LICENSE_FILE,
	DAWN_LICENSE_SHA256,
	dawnNoticeText,
	writeDawnNotices,
} from './native-dawn.ts';

const ROOT = join(import.meta.dir, '../..');

describe('Dawn provenance', () => {
	test('keeps the pinned Dawn licence text in the repository', () => {
		const bytes = readFileSync(join(ROOT, DAWN_LICENSE_FILE));
		const actual = createHash('sha256').update(bytes).digest('hex');
		expect(actual).toBe(DAWN_LICENSE_SHA256);
		expect(bytes.toString('utf8')).toContain('The Dawn & Tint Authors');
		expect(bytes.toString('utf8')).toContain('Redistribution and use');
	});

	test('emits the source revision, patches and licence with the package notice', () => {
		const notice = dawnNoticeText('android', {
			target: 'android',
			include_dir: '',
			library: '/tmp/libwebgpu_dawn.so',
			library_sha256: DAWN.android.library_sha256,
			archive: '/tmp/dawn.zip',
			archive_sha256: DAWN.android.sha256,
		});
		expect(notice).toContain(DAWN.source.commit);
		expect(notice).toContain(DAWN.source.repository);
		expect(notice).toContain(DAWN.android.sha256);
		expect(notice).toContain(DAWN.android.library_sha256);
		for (const patch of DAWN.source.patches) expect(notice).toContain(patch);
		expect(notice).toContain(DAWN_LICENSE_SHA256.slice(0, 8));
		expect(notice).toContain('BSD-3-Clause');
	});

	test('names the x86_64 Android archive and library for that ABI', () => {
		const x86 = DAWN.androidAbis.x86_64;
		const notice = dawnNoticeText(
			'android',
			{
				target: 'android',
				include_dir: '',
				library: '/tmp/libwebgpu_dawn.so',
				library_sha256: x86.library_sha256,
				archive: '/tmp/dawn-x86_64.zip',
				archive_sha256: x86.sha256,
			},
			'x86_64',
		);
		expect(notice).toContain(x86.name);
		expect(notice).toContain(x86.sha256);
		expect(notice).toContain(x86.library_sha256);
	});

	test('writes the notice and manifest files beside the package output', () => {
		const folder = mkdtempSync(join(tmpdir(), 'null3d-dawn-notices-'));
		try {
			const build = {
				target: 'android' as const,
				include_dir: '',
				library: '/tmp/libwebgpu_dawn.so',
				library_sha256: DAWN.android.library_sha256,
				archive: '/tmp/dawn.zip',
				archive_sha256: DAWN.android.sha256,
			};
			const written = writeDawnNotices('android', build, folder);
			const notice = readFileSync(written.notice, 'utf8');
			expect(notice).toBe(dawnNoticeText('android', build));
			const manifest = JSON.parse(readFileSync(written.manifest, 'utf8')) as Record<
				string,
				unknown
			>;
			expect(manifest.name).toBe('Dawn');
			expect(manifest.version).toBe(DAWN.version);
			expect(manifest.tag).toBe(DAWN.tag);
			expect(manifest.archive_sha256).toBe(DAWN.android.sha256);
			expect(manifest.library_sha256).toBe(DAWN.android.library_sha256);
			expect(manifest.notices).toBe('DAWN-NOTICES.txt');
			expect((manifest.source as { commit?: string }).commit).toBe(DAWN.source.commit);
			expect((manifest.license as { spdx?: string }).spdx).toBe('BSD-3-Clause');
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});
});
