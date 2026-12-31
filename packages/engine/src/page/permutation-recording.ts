// A recording run of a page: the permutation words that the thread that draws asked for, with the
// word of the build that scales the picture up, gathered from its start until the page says it has
// shown every state that it offers, then published on the page where the tool that writes a narrowed
// build's list reads them. The recording keeps the first frame's pipeline list too, with the sketch
// and start conditions that name it, so one run writes both lists. A thread that never
// answers publishes nothing, so the tool refuses to write a partial list rather than let a page fail
// at run time. The words found so far go on a
// global of their own while the page runs, so a tool can wait for a live page's set to stop growing
// without taking a partial set for the answer.

import { PERMUTATION_UPSCALE } from '../generated/gpu';
import type { PipelineList } from '../gpu/early-builds';

/** The thread that draws in this mode: a worker, the sketch worker, or the page itself. */
export type DrawingThread = 'render' | 'sketch' | 'page';

/** Where a recording publishes its words, and the stop that a live page offers its tool. */
declare global {
	interface Window {
		/** The recorded permutation words, once the drawing thread has answered. */
		__null3dPermutations?: number[];
		/** The words that the drawing thread has found so far, which grow until it answers. */
		__null3dPermutationsHeard?: number[];
		/** Ends a live page's recording, so its tool reads the words once it has driven the page. */
		__null3dStopRecording?: () => void;
		/** The first frame's pipeline list with the sketch and start conditions that name it. */
		__null3dPipelineList?: {
			/** The name that the build gave the sketch, or its address on the dev server. */
			readonly sketch: string;
			readonly conditions: string;
			readonly list: PipelineList;
		};
	}
}

/** Gathers the words of the thread that draws, and publishes them once it answers. */
export class PermutationRecording {
	private readonly words = new Set<number>();
	/** The sketch and conditions that name the first frame's pipeline list. */
	private target: { readonly sketch: string; readonly conditions: string } | undefined;
	/** The first frame's pipeline list, once the thread that draws gave it. */
	private listed: PipelineList | undefined;
	/** True once the drawing thread answered with its words. */
	private published = false;

	constructor(private readonly drawing: DrawingThread) {}

	/**
	 * Names the sketch and start conditions that the recording's pipeline list belongs to: the name
	 * that the build gave the sketch, or its address on the dev server.
	 */
	setPipelineTarget(sketch: string, conditions: string): void {
		this.target = { sketch, conditions };
		if (this.published && this.listed) this.publishPipelineList();
	}

	/** Takes the first frame's pipeline list, which the tool that records a shipped list reads. */
	list(list: PipelineList): void {
		this.listed = list;
		if (this.published) this.publishPipelineList();
	}

	private publishPipelineList(): void {
		if (!this.target || !this.listed) return;
		window.__null3dPipelineList = { ...this.target, list: this.listed };
	}

	/**
	 * Takes the drawing thread's words, which publishes them. Another thread that does not draw asks
	 * no pipelines for a variant, so its words wait for the drawing thread.
	 */
	answered(role: 'sketch' | 'render' | 'page', words: readonly number[]): void {
		for (const word of words) this.add(word);
		if (role !== this.drawing) return;
		this.published = true;
		window.__null3dPermutations = this.sorted();
		this.publishPipelineList();
	}

	/**
	 * Takes a word as the drawing thread finds it, and shows the growing set at once. The set is not
	 * the answer: a held frame's pipelines and a live page's later states add more words before the
	 * drawing thread answers.
	 */
	heard(word: number): void {
		if (this.add(word)) window.__null3dPermutationsHeard = this.sorted();
	}

	/**
	 * Adds a word, and says whether it was new. The build that scales the picture up to the canvas
	 * joins the first word. The governor lowers the render scale on phones and tablets, so a page
	 * recorded on a desktop may never ask for that build, and one list serves every device. A
	 * recording that heard no word stays empty, so its tool sees that it judged nothing.
	 */
	private add(word: number): boolean {
		const held = this.words.has(word >>> 0);
		this.words.add(word >>> 0);
		this.words.add(PERMUTATION_UPSCALE);
		return !held;
	}

	/** The words gathered so far, in order. */
	private sorted(): number[] {
		return [...this.words].sort((a, b) => a - b);
	}
}
