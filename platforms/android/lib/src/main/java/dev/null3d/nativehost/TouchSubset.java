package dev.null3d.nativehost;

import android.view.MotionEvent;

/** Builds a motion event that carries only a selected set of pointers for one touch target. */
final class TouchSubset {
    private TouchSubset() {}

    static MotionEvent create(
            MotionEvent event,
            int[] indices,
            int actionIndex,
            int action,
            boolean ownedBefore) {
        int actionPosition = -1;
        final MotionEvent.PointerProperties[] properties =
                new MotionEvent.PointerProperties[indices.length];
        final MotionEvent.PointerCoords[] coords =
                new MotionEvent.PointerCoords[indices.length];
        for (int k = 0; k < indices.length; k++) {
            final int index = indices[k];
            properties[k] = new MotionEvent.PointerProperties();
            coords[k] = new MotionEvent.PointerCoords();
            event.getPointerProperties(index, properties[k]);
            event.getPointerCoords(index, coords[k]);
            if (index == actionIndex) actionPosition = k;
        }
        final int subsetAction;
        if (action == MotionEvent.ACTION_DOWN) {
            subsetAction = MotionEvent.ACTION_DOWN;
        } else if (action == MotionEvent.ACTION_MOVE) {
            subsetAction = MotionEvent.ACTION_MOVE;
        } else if (action == MotionEvent.ACTION_POINTER_DOWN) {
            if (actionPosition < 0) {
                subsetAction = MotionEvent.ACTION_MOVE;
            } else if (indices.length == 1 && !ownedBefore) {
                subsetAction = MotionEvent.ACTION_DOWN;
            } else {
                subsetAction =
                        MotionEvent.ACTION_POINTER_DOWN
                                | (actionPosition << MotionEvent.ACTION_POINTER_INDEX_SHIFT);
            }
        } else if (action == MotionEvent.ACTION_POINTER_UP) {
            if (actionPosition < 0) {
                subsetAction = MotionEvent.ACTION_MOVE;
            } else if (indices.length == 1) {
                subsetAction = MotionEvent.ACTION_UP;
            } else {
                subsetAction =
                        MotionEvent.ACTION_POINTER_UP
                                | (actionPosition << MotionEvent.ACTION_POINTER_INDEX_SHIFT);
            }
        } else if (action == MotionEvent.ACTION_UP) {
            if (actionPosition < 0) {
                subsetAction = MotionEvent.ACTION_MOVE;
            } else if (indices.length == 1) {
                subsetAction = MotionEvent.ACTION_UP;
            } else {
                subsetAction =
                        MotionEvent.ACTION_POINTER_UP
                                | (actionPosition << MotionEvent.ACTION_POINTER_INDEX_SHIFT);
            }
        } else {
            subsetAction = action;
        }
        return MotionEvent.obtain(
                event.getDownTime(),
                event.getEventTime(),
                subsetAction,
                indices.length,
                properties,
                coords,
                event.getMetaState(),
                event.getButtonState(),
                event.getXPrecision(),
                event.getYPrecision(),
                event.getDeviceId(),
                event.getEdgeFlags(),
                event.getSource(),
                event.getFlags());
    }
}
