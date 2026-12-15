package dev.null3d.nativehost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.List;
import java.util.Map;
import org.junit.Test;

public final class StrictJsonTest {
    @Test
    public void parsesStrictJsonValues() {
        assertEquals(null, StrictJson.parse("null"));
        assertEquals(Boolean.TRUE, StrictJson.parse("true"));
        assertEquals(Boolean.FALSE, StrictJson.parse(" false "));
        assertEquals(123.0, StrictJson.parse("123"));
        assertEquals(-1250.0, StrictJson.parse("-12.5e2"));
        assertEquals("hé\n\u2713", StrictJson.parse("\"hé\\n\\u2713\""));
        assertEquals("😀", StrictJson.parse("\"\\uD83D\\uDE00\""));
        final Object parsed = StrictJson.parse("{\"a\":1,\"b\":[true,null,{\"c\":\"d\"}]}");
        assertTrue(parsed instanceof Map);
        final Map<?, ?> object = (Map<?, ?>) parsed;
        assertEquals(1.0, object.get("a"));
        assertEquals(3, ((List<?>) object.get("b")).size());
        assertEquals("d", ((Map<?, ?>) ((List<?>) object.get("b")).get(2)).get("c"));
    }

    @Test
    public void rejectsMalformedAndUnsafeJson() {
        final String[] invalid = {
            "{\"a\":1,\"a\":2}",
            "{\"a\":1}x",
            "",
            "01",
            "+1",
            "1.",
            "1e",
            "\"\\x\"",
            "\"\\uD800\"",
            "\"\\uDC00\"",
            "\"a\nb\"",
            "NaN",
            "1e400",
            "[1,]",
            "{\"a\":1,}",
        };
        for (String text : invalid) {
            try {
                StrictJson.parse(text);
                fail("accepted " + text);
            } catch (IllegalArgumentException expected) {
                assertFalse(expected.getMessage().isEmpty());
            }
        }
        try {
            StrictJson.parse("\"\\uD800\"");
            fail("accepted lone surrogate");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("lone high surrogate"));
        }
        try {
            StrictJson.parse("{\"a\":1,\"a\":2}");
            fail("accepted duplicate key");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("duplicate object key"));
        }
    }

    @Test
    public void enforcesDepthAndSizeBounds() {
        StrictJson.parse("[".repeat(32) + "0" + "]".repeat(32));
        try {
            StrictJson.parse("[".repeat(33) + "0" + "]".repeat(33));
            fail("accepted depth 33");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("deeper than 32"));
        }
        final String body = "\"a\":" + "1".repeat(StrictJson.MAX_MESSAGE_BYTES);
        try {
            StrictJson.parse("{" + body + "}");
            fail("accepted oversized payload");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("exceeds"));
        }
    }

    @Test
    public void validatesMessageNamesAndReservedNames() {
        assertEquals(5, StrictJson.validateMessageName("score"));
        assertEquals(3, StrictJson.validateMessageName("hé"));
        StrictJson.validateMessage("score", "{\"value\":3}");
        final String[] invalid = {
            "",
            "__null3dAnything",
            "null3d:feature-stats",
            "null3d:video-frame",
            "null3d:video-follow",
            "null3d:resident-wait",
        };
        for (String name : invalid) {
            try {
                StrictJson.validateMessageName(name);
                fail("accepted message name " + name);
            } catch (IllegalArgumentException expected) {
                assertFalse(expected.getMessage().isEmpty());
            }
        }
        assertTrue(StrictJson.isReservedMessageName("__null3dInternal"));
        assertTrue(StrictJson.isReservedMessageName("null3d:video-frame"));
        assertFalse(StrictJson.isReservedMessageName("score"));
        try {
            StrictJson.validateMessageName("a".repeat(129));
            fail("accepted oversized name");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("128 UTF-8 bytes"));
        }
        try {
            StrictJson.validateMessage("score", "{\"value\":NaN}");
            fail("accepted invalid payload");
        } catch (IllegalArgumentException expected) {
            assertFalse(expected.getMessage().isEmpty());
        }
    }
}
