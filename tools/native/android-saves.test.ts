import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../..');
const read = (relative: string) => readFileSync(join(ROOT, relative), 'utf8');
const libraryManifest = read('platforms/android/lib/src/main/AndroidManifest.xml');
const appManifest = read('platforms/android/app/src/main/AndroidManifest.xml');
const liveManifest = read('platforms/android/live/src/main/AndroidManifest.xml');
const templateManifest = read('packages/cli/android-template/app/src/main/AndroidManifest.xml');
const backupRules = read('platforms/android/lib/src/main/res/xml/null3d_backup_rules.xml');
const extractionRules = read(
	'platforms/android/lib/src/main/res/xml/null3d_data_extraction_rules.xml',
);

describe('Android saved-games backup rules', () => {
	test('the library holds the rules, and each app manifest names them', () => {
		expect(libraryManifest).not.toContain('fullBackupContent');
		expect(libraryManifest).not.toContain('dataExtractionRules');
		expect(libraryManifest).not.toContain('allowBackup');
		for (const manifest of [appManifest, liveManifest, templateManifest]) {
			expect(manifest).toContain('android:fullBackupContent="@xml/null3d_backup_rules"');
			expect(manifest).toContain('android:dataExtractionRules="@xml/null3d_data_extraction_rules"');
		}
	});

	test('the rules include the saved games and only them', () => {
		expect(backupRules).toContain('<include domain="file" path="null3d-store" />');
		expect(backupRules).not.toContain('<exclude');
		expect(extractionRules).toContain('<cloud-backup>');
		expect(extractionRules).toContain('<device-transfer>');
		expect(extractionRules.match(/<include domain="file" path="null3d-store" \/>/g)).toHaveLength(
			2,
		);
		expect(extractionRules).not.toContain('<exclude');
	});
});
