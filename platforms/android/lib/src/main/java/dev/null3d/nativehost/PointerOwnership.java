package dev.null3d.nativehost;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Tracks which native view owns each touch pointer on a platform layer. Ownership is decided once
 * on a pointer down and stays with that view until the pointer goes up or is cancelled.
 */
public final class PointerOwnership<T> {
    private final Map<Integer, T> owners = new LinkedHashMap<>();

    /** The target that owns the pointer, or null when the pointer is not owned. */
    public T ownerOf(int pointerId) {
        return owners.get(pointerId);
    }

    public boolean isOwned(int pointerId) {
        return owners.containsKey(pointerId);
    }

    public boolean owns(int pointerId, T target) {
        return owners.containsKey(pointerId) && Objects.equals(owners.get(pointerId), target);
    }

    /** Claims a pointer for a target. A pointer that already has an owner is not reassigned. */
    public boolean claim(int pointerId, T target) {
        if (target == null || owners.containsKey(pointerId)) return false;
        owners.put(pointerId, target);
        return true;
    }

    /** Releases one pointer and returns its owner, or null when it was not owned. */
    public T release(int pointerId) {
        return owners.remove(pointerId);
    }

    /** Releases every pointer owned by a target and returns their pointer ids. */
    public List<Integer> releaseTarget(T target) {
        final List<Integer> released = new ArrayList<>();
        for (Map.Entry<Integer, T> entry : owners.entrySet()) {
            if (Objects.equals(entry.getValue(), target)) {
                released.add(entry.getKey());
            }
        }
        for (Integer pointerId : released) owners.remove(pointerId);
        return released;
    }

    /** The pointer ids that a target owns, as bits. */
    public int idBitsFor(T target) {
        int bits = 0;
        for (Map.Entry<Integer, T> entry : owners.entrySet()) {
            if (Objects.equals(entry.getValue(), target)) bits |= 1 << entry.getKey();
        }
        return bits;
    }

    /** The bit for one pointer id. */
    public static int pointerBit(int pointerId) {
        return 1 << pointerId;
    }

    /** The pointer ids owned now, in the order that they were claimed. */
    public List<Integer> pointerIds() {
        return new ArrayList<>(owners.keySet());
    }

    public boolean isEmpty() {
        return owners.isEmpty();
    }

    public int size() {
        return owners.size();
    }

    public void clear() {
        owners.clear();
    }
}
