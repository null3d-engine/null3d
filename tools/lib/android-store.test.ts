import { describe, expect, it } from 'bun:test';
import { INTERNET_PERMISSION, storeFilterProblems, usesPermission } from './android-store';

/** What `aapt2 dump badging` prints of an app that has the library's manifest. */
const BADGING = `package: name='dev.example.game' versionCode='1' versionName='0.1'
minSdkVersion:'29'
feature-group: label=''
  uses-feature-not-required: name='android.hardware.touchscreen'
  uses-feature: name='android.hardware.vulkan.version' version='4198400'
main
supports-screens: 'small' 'normal' 'large' 'xlarge'
native-code: 'arm64-v8a'
`;
const without = (line: RegExp) => BADGING.replace(line, '');

describe("the store's filters of an Android app", () => {
	it('holds for the library manifest', () => {
		expect(storeFilterProblems(BADGING)).toEqual([]);
	});

	it('needs Vulkan 1.1 as a required feature', () => {
		const problem = [expect.stringContaining('it does not ask for Vulkan 1.1')];
		expect(storeFilterProblems(without(/^ *uses-feature: .*\n/m))).toEqual(problem);
		expect(storeFilterProblems(BADGING.replace('4198400', '4194304'))).toEqual(problem);
		expect(
			storeFilterProblems(BADGING.replace('uses-feature: ', 'uses-feature-not-required: ')),
		).toEqual(problem);
	});

	it('refuses a Vulkan version that hides the app from phones that can run it', () => {
		expect(storeFilterProblems(BADGING.replace('4198400', '4206592'))).toEqual([
			expect.stringContaining('a Vulkan version after 1.1, so a store hides it'),
		]);
	});

	it('refuses a system library, a texture format and a list of screens', () => {
		const badging = BADGING.replace(
			'feature-group',
			"uses-library:'com.example.needed'\nuses-library-not-required:'com.example.maybe'\nuses-native-library:'libfoo.so'\nsupports-gl-texture:'GL_KHR_texture_compression_astc_ldr'\ncompatible-screens:'300/240'\nfeature-group",
		).replace(" 'large' 'xlarge'", '');
		expect(storeFilterProblems(badging)).toEqual([
			expect.stringContaining('the system library com.example.needed, libfoo.so,'),
			expect.stringContaining('the texture format GL_KHR_texture_compression_astc_ldr,'),
			expect.stringContaining('leaves out large, xlarge screens'),
			expect.stringContaining('lists its compatible screens'),
		]);
	});

	it('keeps a touch screen optional', () => {
		// Without the line, aapt2 prints the touch that every app needs by default.
		const badging = without(/^ *uses-feature-not-required: .*\n/m).replace(
			'main\n',
			"  uses-feature: name='android.hardware.faketouch'\n  uses-implied-feature: name='android.hardware.faketouch' reason='default feature for all apps'\nmain\n",
		);
		expect(storeFilterProblems(badging)).toEqual([
			expect.stringContaining('it does not say that a touch screen is optional'),
			expect.stringContaining('it also requires android.hardware.faketouch'),
		]);
	});

	it('sees the INTERNET permission only where a manifest declares it', () => {
		expect(usesPermission(BADGING, INTERNET_PERMISSION)).toBe(false);
		const badging = BADGING.replace(
			"minSdkVersion:'29'",
			"minSdkVersion:'29'\nuses-permission: name='android.permission.INTERNET'",
		);
		expect(usesPermission(badging, INTERNET_PERMISSION)).toBe(true);
		expect(
			usesPermission(
				'<uses-permission android:name="android.permission.INTERNET" />',
				INTERNET_PERMISSION,
			),
		).toBe(true);
		expect(
			usesPermission(
				'<uses-permission android:name="android.permission.CAMERA" />',
				INTERNET_PERMISSION,
			),
		).toBe(false);
		expect(
			usesPermission(
				"uses-permission: name='android.permission.INTERNET_VOIP'",
				INTERNET_PERMISSION,
			),
		).toBe(false);
	});

	it('refuses OpenGL ES and any feature that hides the app from more devices', () => {
		expect(
			storeFilterProblems(
				BADGING.replace(
					'main\n',
					"  uses-gl-es: '0x30000'\n  uses-feature: name='android.hardware.camera'\nmain\n",
				),
			),
		).toEqual([
			expect.stringContaining('OpenGL ES'),
			expect.stringContaining('it also requires android.hardware.camera'),
		]);
	});
});
