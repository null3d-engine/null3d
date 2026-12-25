// The native page's view and UI session state. It follows the host view snapshots, keeps the
// label presenter's active view token and the message bridge's view token in step, clears label
// bindings and queued messages on detach, and releases held input before forwarding a hidden
// visibility event.

import type { NativeMessageBridge } from '../host/services/messages.native';
import type {
	HostCanvasLike,
	HostLabelBindingChange,
	HostLifecycle,
	HostUi,
	HostView,
	HostViewInfo,
} from '../host/types';
import type { NativeLabelPresenter } from './label-presenter';

export interface NativeViewSessionOptions {
	/** The adopted scene canvas whose view snapshot drives the session. */
	readonly canvas: HostCanvasLike;
	/** The host's view service. */
	readonly view: HostView;
	/** The host's UI service, which carries label bind commands. */
	readonly ui: HostUi;
	/** The label presenter to drive with the view token and bind commands. */
	readonly labels: NativeLabelPresenter;
	/** The message bridge whose view attachment follows the view token. */
	readonly messages: NativeMessageBridge;
	/** Releases held input before visibility-hidden listeners run. */
	readonly releaseInput?: () => void;
	/** Observes lifecycle visibility changes when given. */
	readonly lifecycle?: HostLifecycle;
	/** Called after the session applies each view snapshot. */
	readonly onView?: (info: HostViewInfo) => void;
	/** Called after input is released for a hidden event, or when shown. */
	readonly onVisibility?: (hidden: boolean) => void;
	/** Called after each binding change has been applied to the presenter. */
	readonly onBindingApplied?: () => void;
}

/**
 * Keeps the native page's per-view state in order across attach, detach, rotation and lifecycle
 * changes. Subscribe it before the engine or the sketch message observer needs the view token.
 */
export class NativeViewSession {
	private readonly canvas: HostCanvasLike;
	private readonly view: HostView;
	private readonly ui: HostUi;
	private readonly labels: NativeLabelPresenter;
	private readonly messages: NativeMessageBridge;
	private readonly lifecycle: HostLifecycle | undefined;
	private readonly releaseInput: (() => void) | undefined;
	private readonly onView: ((info: HostViewInfo) => void) | undefined;
	private readonly onVisibility: ((hidden: boolean) => void) | undefined;
	private readonly onBindingApplied: (() => void) | undefined;
	private current: HostViewInfo | undefined;
	private activeToken = 0;
	private hiddenState = false;
	private unsubscribeView: (() => void) | undefined;
	private unsubscribeBindings: (() => void) | undefined;
	private unsubscribeVisibility: (() => void) | undefined;
	private disposed = false;

	constructor(options: NativeViewSessionOptions) {
		this.canvas = options.canvas;
		this.view = options.view;
		this.ui = options.ui;
		this.labels = options.labels;
		this.messages = options.messages;
		this.lifecycle = options.lifecycle;
		this.releaseInput = options.releaseInput;
		this.onView = options.onView;
		this.onVisibility = options.onVisibility;
		this.onBindingApplied = options.onBindingApplied;
		this.hiddenState = options.lifecycle?.hidden() === true;
		// View registration comes first so the current view token exists before early bind commands
		// are delivered on subscribe.
		this.unsubscribeView = this.view.observe(this.canvas, (info) => this.applyView(info));
		this.unsubscribeBindings = this.ui.observeLabelBindings((change) => this.applyBinding(change));
		if (this.lifecycle !== undefined) {
			this.unsubscribeVisibility = this.lifecycle.onVisibility((hidden) =>
				this.applyVisibility(hidden),
			);
		}
	}

	/** The active view token, or 0 when no view is attached. */
	get viewToken(): number {
		return this.activeToken;
	}

	/** The latest view snapshot, when one has arrived. */
	get viewInfo(): HostViewInfo | undefined {
		return this.current;
	}

	/** True while the lifecycle reports hidden. */
	get hidden(): boolean {
		return this.hiddenState;
	}

	/** Stops observing events and clears the label sink and message bridge for teardown. */
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.unsubscribeView?.();
		this.unsubscribeView = undefined;
		this.unsubscribeBindings?.();
		this.unsubscribeBindings = undefined;
		this.unsubscribeVisibility?.();
		this.unsubscribeVisibility = undefined;
		this.labels.stop();
		this.messages.stop();
		this.activeToken = 0;
	}

	private applyView(info: HostViewInfo): void {
		if (this.disposed) return;
		const previous = this.activeToken;
		const next = info.viewToken;
		this.current = info;
		if (next !== previous) {
			if (previous !== 0) {
				this.labels.setView({ viewToken: 0, width: info.width, height: info.height });
				this.messages.detach();
			}
			if (next !== 0) {
				this.labels.setView({ viewToken: next, width: info.width, height: info.height });
				this.messages.attach(next);
			}
			this.activeToken = next;
		} else if (next !== 0) {
			this.labels.setView({ viewToken: next, width: info.width, height: info.height });
		}
		this.onView?.(info);
	}

	private applyBinding(change: HostLabelBindingChange): void {
		if (this.disposed) return;
		this.labels.applyBinding(change);
		this.onBindingApplied?.();
	}

	private applyVisibility(hidden: boolean): void {
		if (this.disposed) return;
		if (hidden && this.releaseInput !== undefined) this.releaseInput();
		this.hiddenState = hidden;
		this.onVisibility?.(hidden);
	}
}
