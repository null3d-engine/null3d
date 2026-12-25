import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANDROID_ABIS, ANDROID_TARGETS, parseAndroidAbi } from '../build-native.ts';
import { androidDawnOutputDir } from './native-dawn.ts';

const ROOT = join(import.meta.dir, '../..');
const gradle = readFileSync(join(ROOT, 'platforms/android/lib/build.gradle'), 'utf8');
const cmake = readFileSync(join(ROOT, 'platforms/android/lib/src/main/cpp/CMakeLists.txt'), 'utf8');

describe('Android ABI selection', () => {
	test('keeps Arm as the default and accepts each supported ABI', () => {
		expect(parseAndroidAbi()).toBe('arm64-v8a');
		expect(parseAndroidAbi('')).toBe('arm64-v8a');
		expect(parseAndroidAbi('arm64-v8a')).toBe('arm64-v8a');
		expect(parseAndroidAbi('x86_64')).toBe('x86_64');
		expect(() => parseAndroidAbi('armeabi-v7a')).toThrow(/unknown Android ABI/);
		expect(() => parseAndroidAbi('x86')).toThrow(/unknown Android ABI/);
	});

	test('maps each ABI to its Rust target', () => {
		expect(ANDROID_TARGETS['arm64-v8a']).toBe('aarch64-linux-android');
		expect(ANDROID_TARGETS.x86_64).toBe('x86_64-linux-android');
	});
});

describe('Android native default paths', () => {
	test('Gradle and CMake agree on each ABI path layout', () => {
		expect(gradle).toContain(`target/native-decoders/build/android-\${abi}/libnull3d_decoders.a`);
		expect(gradle).toContain(`target/native-dawn/android-\${abi}/\${abi}/libwebgpu_dawn.so`);
		expect(gradle).toContain(`target/native-dawn/android-\${abi}/include`);
		expect(gradle).toContain(`target/\${rustTarget}/release/libnull3d_native.so`);
		expect(gradle).toContain('bench/native-h2/jsc-choice/engines/webkit2545');
		expect(cmake).toContain(
			`target/native-decoders/build/android-\${ANDROID_ABI}/libnull3d_decoders.a`,
		);
		expect(cmake).toContain(
			`target/native-dawn/android-\${ANDROID_ABI}/\${ANDROID_ABI}/libwebgpu_dawn.so`,
		);
		expect(cmake).toContain(`target/native-dawn/android-\${ANDROID_ABI}/include`);
		expect(cmake).toContain(`target/\${NULL3D_RUST_TARGET}/release/libnull3d_native.so`);
		expect(cmake).toContain('bench/native-h2/jsc-choice/engines/webkit2545');
		expect(gradle).not.toContain('target/native-dawn/android/include');
		expect(cmake).not.toContain('target/native-dawn/android/include');
	});

	test('the Dawn extraction folder agrees with the include path that Gradle and CMake name', () => {
		const gradleDawn = `target/native-dawn/android-\${abi}`;
		const cmakeDawn = `target/native-dawn/android-\${ANDROID_ABI}`;
		expect(gradle).toContain(`${gradleDawn}/include`);
		expect(gradle).toContain(`${gradleDawn}/\${abi}/libwebgpu_dawn.so`);
		expect(cmake).toContain(`${cmakeDawn}/include`);
		expect(cmake).toContain(`${cmakeDawn}/\${ANDROID_ABI}/libwebgpu_dawn.so`);
		for (const abi of ANDROID_ABIS) {
			const relative = androidDawnOutputDir(abi)
				.slice(ROOT.length + 1)
				.split('\\')
				.join('/');
			expect(relative).toBe(`target/native-dawn/android-${abi}`);
			expect(gradleDawn.replace(`\${abi}`, abi)).toBe(relative);
			expect(cmakeDawn.replace(`\${ANDROID_ABI}`, abi)).toBe(relative);
		}
	});
});
