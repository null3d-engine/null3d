package dev.null3d.nativehost;

/**
 * Receives UI bridge calls from the native host. Methods may be called from the JavaScript thread;
 * a view implementation posts them to its UI thread and ignores calls for a stale view token.
 */
public interface NativeUiBridge {
    /** Delivers one validated sketch message as raw name and JSON text. */
    void onUiMessage(String name, String json);

    /** Delivers one full-state label snapshot for a view. */
    void onLabelFrame(int viewToken, int bindingEpoch, int presentedFrame, byte[] bytes);

    /** Clears the label state of a view. */
    void clearLabels(int viewToken);

    /** Delivers the result of an asynchronous sketch start to its view. */
    void onStartResult(int token, boolean ok, String error);

    /**
     * Tells the view that the running engine stopped without a stopSketch request. The text names the
     * failure that ended it, and is empty when the sketch ended by itself. It also says whether the
     * engine stopped because the scene was too heavy for this GPU.
     */
    void onSketchStopped(String failure, boolean tooHeavy);
}
