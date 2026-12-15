// Native device facts and media-query evaluation shared by the native host and the device service.

import type { HostDeviceFacts, NativeDeviceFacts, NativeHostHooks } from './types.ts';

/** The native host's device facts, normalized for the host and service APIs. */
export function deviceFactsFrom(hooks: NativeHostHooks): HostDeviceFacts {
	const facts: NativeDeviceFacts = hooks.deviceFacts();
	return {
		userAgent: String(facts.userAgent ?? ''),
		hardwareConcurrency: Number(facts.hardwareConcurrency ?? 0),
		...(typeof facts.deviceMemory === 'number' ? { deviceMemory: facts.deviceMemory } : {}),
		devicePixelRatio: Number(facts.devicePixelRatio ?? 1),
		screenWidth: Number(facts.screenWidth ?? 0),
		screenHeight: Number(facts.screenHeight ?? 0),
		locationHref: String(facts.locationHref ?? ''),
		crossOriginIsolated: facts.crossOriginIsolated === true,
		...(typeof facts.pointerCoarse === 'boolean' ? { pointerCoarse: facts.pointerCoarse } : {}),
		...(typeof facts.prefersReducedMotion === 'boolean'
			? { prefersReducedMotion: facts.prefersReducedMotion }
			: {}),
		...(facts.colorScheme === 'light' || facts.colorScheme === 'dark'
			? { colorScheme: facts.colorScheme }
			: {}),
	};
}

/** Evaluates the media queries that the engine asks from the native host's device facts. */
export function evaluateMediaQuery(query: string, facts: HostDeviceFacts): boolean {
	const text = query.toLowerCase();
	const predicates: boolean[] = [];
	for (const match of text.matchAll(
		/\(\s*(min|max)-(width|height)\s*:\s*([0-9]*\.?[0-9]+)px\s*\)/g,
	)) {
		const bound = match[1] as string;
		const edge = match[2] as string;
		const value = Number(match[3]);
		const actual = edge === 'width' ? facts.screenWidth : facts.screenHeight;
		predicates.push(bound === 'min' ? actual >= value : actual <= value);
	}
	if (/\(\s*pointer\s*:\s*coarse\s*\)/.test(text)) predicates.push(facts.pointerCoarse === true);
	if (/\(\s*pointer\s*:\s*fine\s*\)/.test(text)) predicates.push(facts.pointerCoarse === false);
	if (/\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/.test(text))
		predicates.push(facts.prefersReducedMotion === true);
	if (/\(\s*prefers-color-scheme\s*:\s*dark\s*\)/.test(text))
		predicates.push(facts.colorScheme === 'dark');
	if (/\(\s*prefers-color-scheme\s*:\s*light\s*\)/.test(text))
		predicates.push(facts.colorScheme === 'light');
	if (predicates.length === 0) return false;
	return predicateAll(text, predicates);
}

function predicateAll(text: string, predicates: readonly boolean[]): boolean {
	const negated = /^\s*not\s+/.test(text);
	const all = predicates.every(Boolean);
	return negated ? !all : all;
}
