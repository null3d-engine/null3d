import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DAWN, DAWN_LICENSE_FILE, DAWN_LICENSE_SHA256, dawnNoticeText } from './native-dawn.ts';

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
});
