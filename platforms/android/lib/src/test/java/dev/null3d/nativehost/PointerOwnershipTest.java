package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.List;
import org.junit.Test;

/** Checks per-pointer ownership for native overlay and label touch routing. */
public final class PointerOwnershipTest {
    @Test
    public void claimsEachPointerOnceAndKeepsItsTarget() {
        final PointerOwnership<String> ownership = new PointerOwnership<>();
        assertTrue(ownership.claim(0, "controls"));
        assertTrue(ownership.claim(1, "scene"));
        assertFalse(ownership.claim(0, "scene"));
        assertFalse(ownership.claim(2, null));
        assertEquals("controls", ownership.ownerOf(0));
        assertEquals("scene", ownership.ownerOf(1));
        assertTrue(ownership.owns(0, "controls"));
        assertFalse(ownership.owns(0, "scene"));
        assertTrue(ownership.isOwned(1));
        assertNull(ownership.ownerOf(5));
        assertEquals(
                PointerOwnership.pointerBit(0) | PointerOwnership.pointerBit(1),
                ownership.idBitsFor("controls") | ownership.idBitsFor("scene"));
        assertEquals(PointerOwnership.pointerBit(0), ownership.idBitsFor("controls"));
        assertEquals(PointerOwnership.pointerBit(1), ownership.idBitsFor("scene"));
        assertEquals(2, ownership.size());
        assertEquals(List.of(0, 1), ownership.pointerIds());
    }

    @Test
    public void releasesOnlyThePointerThatEnded() {
        final PointerOwnership<String> ownership = new PointerOwnership<>();
        ownership.claim(0, "controls");
        ownership.claim(1, "controls");
        ownership.claim(2, "scene");
        assertEquals("controls", ownership.release(0));
        assertNull(ownership.release(0));
        assertFalse(ownership.isOwned(0));
        assertTrue(ownership.owns(1, "controls"));
        assertTrue(ownership.owns(2, "scene"));
        assertEquals(PointerOwnership.pointerBit(2), ownership.idBitsFor("scene"));
        assertEquals("scene", ownership.release(2));
        assertTrue(ownership.isEmpty() == false);
        assertEquals(PointerOwnership.pointerBit(1), ownership.idBitsFor("controls"));
    }

    @Test
    public void releasesEveryPointerOfOneTargetWithoutTouchingOthers() {
        final PointerOwnership<String> ownership = new PointerOwnership<>();
        ownership.claim(0, "controls");
        ownership.claim(1, "scene");
        ownership.claim(2, "controls");
        ownership.claim(3, "scene");
        final List<Integer> released = ownership.releaseTarget("controls");
        assertEquals(2, released.size());
        assertTrue(released.contains(0));
        assertTrue(released.contains(2));
        assertFalse(ownership.isOwned(0));
        assertFalse(ownership.isOwned(2));
        assertTrue(ownership.owns(1, "scene"));
        assertTrue(ownership.owns(3, "scene"));
        assertEquals(2, ownership.size());
    }

    @Test
    public void cancelsAllPointersAndCanBeReused() {
        final PointerOwnership<String> ownership = new PointerOwnership<>();
        ownership.claim(0, "controls");
        ownership.claim(1, "scene");
        ownership.clear();
        assertTrue(ownership.isEmpty());
        assertNull(ownership.ownerOf(0));
        assertNull(ownership.ownerOf(1));
        assertTrue(ownership.claim(0, "scene"));
        assertEquals("scene", ownership.ownerOf(0));
        assertEquals(1, PointerOwnership.pointerBit(0));
        assertEquals(4, PointerOwnership.pointerBit(2));
    }
}
