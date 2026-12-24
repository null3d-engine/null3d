// Lets a page set the quality settings of a sketch: at the start and during play.
import type { SketchContext } from '@null3d/engine';

/**
 * Starts a sketch with the quality settings that the `quality` switch of its address `url` holds as
 * JSON. The page's 'quality' message sets others during play, and the sketch posts 'settled' once
 * their pipelines are built.
 */
export function followQuality(
	{ page, quality, scene }: Pick<SketchContext, 'page' | 'quality' | 'scene'>,
	url: string,
): void {
	const start = new URL(url).searchParams.get('quality');
	if (start) quality.set(JSON.parse(start));
	page.onMessage((message, settings) => {
		if (message !== 'quality') return;
		quality.set(settings as Parameters<typeof quality.set>[0]);
		void scene.warmUp().then(() => page.post('settled', null));
	});
}
