package dev.null3d.nativehost.live;

import android.os.Debug;

import java.io.BufferedReader;
import java.io.FileReader;

/** Reads process memory and runtime counters for the live app's test probes. */
final class ProcessMetrics {
    private ProcessMetrics() {}

    /** Returns the process PSS in KiB, or -1 when the system does not report it. */
    static long pssKb() {
        try {
            return Debug.getPss();
        } catch (Throwable ignored) {
            return -1;
        }
    }

    /** Returns the process RSS in KiB from procfs, or -1 when it is not readable. */
    static long rssKb() {
        try (BufferedReader reader = new BufferedReader(new FileReader("/proc/self/status"))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (!line.startsWith("VmRSS:")) continue;
                final String[] parts = line.trim().split("\\s+");
                if (parts.length >= 2) return Long.parseLong(parts[1]);
            }
        } catch (Throwable ignored) {
        }
        return -1;
    }

    /** Returns the allocated native heap bytes, or -1 when the system does not report it. */
    static long nativeHeapAllocatedBytes() {
        try {
            return Debug.getNativeHeapAllocatedSize();
        } catch (Throwable ignored) {
            return -1;
        }
    }

    /** Returns an ART runtime counter as a long, or -1 when it is missing or not numeric. */
    static long runtimeStatLong(String key) {
        try {
            final String value = Debug.getRuntimeStat(key);
            return value == null ? -1 : Long.parseLong(value.trim());
        } catch (Throwable ignored) {
            return -1;
        }
    }

    /** Returns the change between two readings, or -1 when either reading is missing. */
    static long delta(long before, long after) {
        return before < 0 || after < 0 ? -1 : after - before;
    }
}
