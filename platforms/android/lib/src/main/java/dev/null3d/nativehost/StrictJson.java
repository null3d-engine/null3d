package dev.null3d.nativehost;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Strict JSON and message-name validation for the native UI bridge. It mirrors the TypeScript
 * strict parser: one top-level value, no duplicate keys, finite numbers, valid UTF-16 strings,
 * bounded nesting and UTF-8 payload size, and reserved engine message names.
 */
public final class StrictJson {
    public static final int MAX_MESSAGE_DEPTH = 32;
    public static final int MAX_MESSAGE_BYTES = 1024 * 1024;
    public static final int MAX_MESSAGE_NAME_BYTES = 128;

    private static final Set<String> RESERVED_NAMES = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList(
                    "null3d:feature-stats",
                    "null3d:video-frame",
                    "null3d:video-follow",
                    "null3d:resident-wait")));

    private StrictJson() {}

    /** Parses one strict JSON value. Numbers become Double and objects LinkedHashMap. */
    public static Object parse(String text) {
        if (text == null) throw new IllegalArgumentException("JSON text must be a string.");
        if (text.isEmpty()) throw error("empty JSON value", 0);
        if (utf8Length(text) > MAX_MESSAGE_BYTES) {
            throw error("JSON payload exceeds " + MAX_MESSAGE_BYTES + " UTF-8 bytes", 0);
        }
        return new Parser(text).parse();
    }

    /** Validates one JSON payload. */
    public static void validatePayload(String text) {
        parse(text);
    }

    /** True when a message name is reserved for the engine or its internal traffic. */
    public static boolean isReservedMessageName(String name) {
        if (name == null) return false;
        if (name.startsWith("__null3d")) return true;
        return RESERVED_NAMES.contains(name);
    }

    /** Validates a message name: non-empty, at most 128 UTF-8 bytes, not reserved. */
    public static int validateMessageName(String name) {
        if (name == null) throw new IllegalArgumentException("a message name must be a string.");
        if (name.isEmpty()) throw new IllegalArgumentException("a message name must not be empty.");
        final int bytes = utf8Length(name);
        if (bytes > MAX_MESSAGE_NAME_BYTES) {
            throw new IllegalArgumentException(
                    "a message name may take at most "
                            + MAX_MESSAGE_NAME_BYTES
                            + " UTF-8 bytes, not "
                            + bytes
                            + ".");
        }
        if (isReservedMessageName(name)) {
            throw new IllegalArgumentException(
                    "the message name \"" + name + "\" is reserved by the engine.");
        }
        return bytes;
    }

    /** Validates both halves of one raw UI message. */
    public static void validateMessage(String name, String json) {
        validateMessageName(name);
        validatePayload(json);
    }

    /** UTF-8 byte length of a string, rejecting lone UTF-16 surrogates. */
    public static int utf8Length(String text) {
        int bytes = 0;
        for (int i = 0; i < text.length(); i++) {
            final int unit = text.charAt(i);
            if (unit < 0x80) {
                bytes += 1;
            } else if (unit < 0x800) {
                bytes += 2;
            } else if (unit >= 0xd800 && unit <= 0xdbff) {
                if (i + 1 >= text.length()) {
                    throw new IllegalArgumentException("lone high surrogate at position " + i);
                }
                final int next = text.charAt(i + 1);
                if (next < 0xdc00 || next > 0xdfff) {
                    throw new IllegalArgumentException("lone high surrogate at position " + i);
                }
                bytes += 4;
                i++;
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
                throw new IllegalArgumentException("lone low surrogate at position " + i);
            } else {
                bytes += 3;
            }
        }
        return bytes;
    }

    private static IllegalArgumentException error(String reason, int position) {
        return new IllegalArgumentException(reason + " at position " + position);
    }

    private static final class Parser {
        private final String text;
        private int index;

        Parser(String text) {
            this.text = text;
        }

        Object parse() {
            skipWhitespace();
            if (index >= text.length()) throw error("empty JSON value", index);
            final Object value = parseValue(0);
            skipWhitespace();
            if (index != text.length()) throw error("unexpected trailing data", index);
            return value;
        }

        private void skipWhitespace() {
            while (index < text.length()) {
                final char ch = text.charAt(index);
                if (ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r') index++;
                else break;
            }
        }

        private Object parseValue(int depth) {
            if (index >= text.length()) throw error("unexpected end of input", index);
            final char ch = text.charAt(index);
            if (ch == '{') return parseObject(depth + 1);
            if (ch == '[') return parseArray(depth + 1);
            if (ch == '"') return parseString();
            if (ch == 't') return parseLiteral("true", Boolean.TRUE);
            if (ch == 'f') return parseLiteral("false", Boolean.FALSE);
            if (ch == 'n') return parseLiteral("null", null);
            if (ch == '-' || (ch >= '0' && ch <= '9')) return parseNumber();
            throw error("unexpected character", index);
        }

        private Object parseLiteral(String word, Object value) {
            if (!text.startsWith(word, index)) throw error("invalid literal", index);
            index += word.length();
            return value;
        }

        private Map<String, Object> parseObject(int depth) {
            if (depth > MAX_MESSAGE_DEPTH) {
                throw error("JSON nesting is deeper than " + MAX_MESSAGE_DEPTH, index);
            }
            index++;
            skipWhitespace();
            final Map<String, Object> result = new LinkedHashMap<>();
            final Set<String> keys = new HashSet<>();
            if (index < text.length() && text.charAt(index) == '}') {
                index++;
                return result;
            }
            for (;;) {
                skipWhitespace();
                if (index >= text.length() || text.charAt(index) != '"') {
                    throw error("expected a quoted object key", index);
                }
                final String key = parseString();
                if (!keys.add(key)) {
                    throw error("duplicate object key \"" + key + "\"", index);
                }
                skipWhitespace();
                if (index >= text.length() || text.charAt(index) != ':') {
                    throw error("expected \":\"", index);
                }
                index++;
                skipWhitespace();
                result.put(key, parseValue(depth));
                skipWhitespace();
                if (index >= text.length()) throw error("expected \",\" or \"}\"", index);
                final char next = text.charAt(index);
                if (next == ',') {
                    index++;
                    continue;
                }
                if (next == '}') {
                    index++;
                    return result;
                }
                throw error("expected \",\" or \"}\"", index);
            }
        }

        private List<Object> parseArray(int depth) {
            if (depth > MAX_MESSAGE_DEPTH) {
                throw error("JSON nesting is deeper than " + MAX_MESSAGE_DEPTH, index);
            }
            index++;
            skipWhitespace();
            final List<Object> result = new ArrayList<>();
            if (index < text.length() && text.charAt(index) == ']') {
                index++;
                return result;
            }
            for (;;) {
                skipWhitespace();
                result.add(parseValue(depth));
                skipWhitespace();
                if (index >= text.length()) throw error("expected \",\" or \"]\"", index);
                final char next = text.charAt(index);
                if (next == ',') {
                    index++;
                    continue;
                }
                if (next == ']') {
                    index++;
                    return result;
                }
                throw error("expected \",\" or \"]\"", index);
            }
        }

        private String parseString() {
            index++;
            final StringBuilder result = new StringBuilder();
            int pendingHigh = -1;
            while (index < text.length()) {
                final int unit = text.charAt(index);
                if (unit == '"') {
                    if (pendingHigh >= 0) throw error("lone high surrogate in string", index);
                    index++;
                    return result.toString();
                }
                if (unit == '\\') {
                    final int escapeAt = index;
                    index++;
                    if (index >= text.length()) throw error("unterminated escape", index);
                    final char escape = text.charAt(index);
                    index++;
                    switch (escape) {
                        case '"':
                            appendUnit(result, 0x22, pendingHigh, escapeAt);
                            pendingHigh = -1;
                            break;
                        case '\\':
                            appendUnit(result, 0x5c, pendingHigh, escapeAt);
                            pendingHigh = -1;
                            break;
                        case '/':
                            appendUnit(result, 0x2f, pendingHigh, escapeAt);
                            pendingHigh = -1;
                            break;
                        case 'b':
                            appendUnit(result, 0x08, pendingHigh, escapeAt);
                            pendingHigh = -1;
                            break;
                        case 'f':
                            appendUnit(result, 0x0c, pendingHigh, escapeAt);
                            pendingHigh = -1;
                            break;
                        case 'n':
                            appendUnit(result, 0x0a, pendingHigh, escapeAt);
                            pendingHigh = -1;
                            break;
                        case 'r':
                            appendUnit(result, 0x0d, pendingHigh, escapeAt);
                            pendingHigh = -1;
                            break;
                        case 't':
                            appendUnit(result, 0x09, pendingHigh, escapeAt);
                            pendingHigh = -1;
                            break;
                        case 'u': {
                            if (index + 4 > text.length()) throw error("short unicode escape", index);
                            final String hex = text.substring(index, index + 4);
                            for (int k = 0; k < 4; k++) {
                                if (Character.digit(hex.charAt(k), 16) < 0) {
                                    throw error("invalid unicode escape", escapeAt);
                                }
                            }
                            index += 4;
                            final int value = Integer.parseInt(hex, 16);
                            if (pendingHigh >= 0) {
                                if (value < 0xdc00 || value > 0xdfff) {
                                    throw error("lone high surrogate in string", escapeAt);
                                }
                                result.append((char) pendingHigh);
                                result.append((char) value);
                                pendingHigh = -1;
                            } else if (value >= 0xd800 && value <= 0xdbff) {
                                pendingHigh = value;
                            } else if (value >= 0xdc00 && value <= 0xdfff) {
                                throw error("lone low surrogate in string", escapeAt);
                            } else {
                                result.append((char) value);
                            }
                            break;
                        }
                        default:
                            throw error("invalid escape", escapeAt);
                    }
                    continue;
                }
                if (unit < 0x20) throw error("unescaped control character in string", index);
                if (unit >= 0xd800 && unit <= 0xdbff) {
                    if (pendingHigh >= 0) throw error("lone high surrogate in string", index);
                    pendingHigh = unit;
                } else if (unit >= 0xdc00 && unit <= 0xdfff) {
                    if (pendingHigh < 0) throw error("lone low surrogate in string", index);
                    result.append((char) pendingHigh);
                    result.append((char) unit);
                    pendingHigh = -1;
                } else {
                    if (pendingHigh >= 0) throw error("lone high surrogate in string", index);
                    result.append((char) unit);
                }
                index++;
            }
            throw error("unterminated string", index);
        }

        private static void appendUnit(
                StringBuilder out, int unit, int pendingHigh, int offset) {
            if (pendingHigh >= 0) throw error("lone high surrogate in string", offset);
            if (unit >= 0xd800 && unit <= 0xdbff) throw error("lone high surrogate in string", offset);
            if (unit >= 0xdc00 && unit <= 0xdfff) throw error("lone low surrogate in string", offset);
            out.append((char) unit);
        }

        private Double parseNumber() {
            final int start = index;
            if (text.charAt(index) == '-') index++;
            if (index >= text.length()) throw error("invalid number", start);
            final char first = text.charAt(index);
            if (first == '0') {
                index++;
                if (index < text.length()) {
                    final char next = text.charAt(index);
                    if (next >= '0' && next <= '9') throw error("leading zero in number", start);
                }
            } else if (first >= '1' && first <= '9') {
                while (index < text.length()) {
                    final char ch = text.charAt(index);
                    if (ch < '0' || ch > '9') break;
                    index++;
                }
            } else {
                throw error("invalid number", start);
            }
            if (index < text.length() && text.charAt(index) == '.') {
                index++;
                final int fractionStart = index;
                while (index < text.length()) {
                    final char ch = text.charAt(index);
                    if (ch < '0' || ch > '9') break;
                    index++;
                }
                if (index == fractionStart) throw error("missing fraction digits", start);
            }
            if (index < text.length()) {
                final char exp = text.charAt(index);
                if (exp == 'e' || exp == 'E') {
                    index++;
                    if (index < text.length()) {
                        final char sign = text.charAt(index);
                        if (sign == '+' || sign == '-') index++;
                    }
                    final int exponentStart = index;
                    while (index < text.length()) {
                        final char ch = text.charAt(index);
                        if (ch < '0' || ch > '9') break;
                        index++;
                    }
                    if (index == exponentStart) throw error("missing exponent digits", start);
                }
            }
            final double value;
            try {
                value = Double.parseDouble(text.substring(start, index));
            } catch (NumberFormatException failure) {
                throw error("invalid number", start);
            }
            if (!Double.isFinite(value)) throw error("number is out of finite range", start);
            return value;
        }
    }
}
