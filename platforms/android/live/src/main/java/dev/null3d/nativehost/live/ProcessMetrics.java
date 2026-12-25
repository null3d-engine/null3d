package dev.null3d.nativehost.live;

import android.os.Debug;
import android.system.Os;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.util.Locale;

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
        return statusNumber("VmRSS:");
    }

    /**
     * Returns the anonymous memory and the swapped memory of the process in KiB, added together, or
     * -1 when either is not readable. Google Play limits a game by this figure.
     */
    static long anonymousAndSwapKb() {
        final long anonymous = statusNumber("RssAnon:");
        final long swap = statusNumber("VmSwap:");
        return anonymous < 0 || swap < 0 ? -1 : anonymous + swap;
    }

    /**
     * Returns what the process holds, as one log text: its own memory, its threads and its files.
     * Two kinds of threads have their own count as well: those that Android starts for calls from
     * other processes, and the workers of the GPU library.
     */
    static String holdings() {
        return "memory_kb=" + anonymousAndSwapKb() + " threads=" + statusNumber("Threads:")
                + " files=" + openFiles() + " binder=" + threadsNamed("binder:")
                + " gpu_workers=" + threadsNamed("dawnworker");
    }

    /** Counts the threads whose name starts with a text in small letters, or returns -1. */
    private static int threadsNamed(String start) {
        final String[] tasks = new File("/proc/self/task").list();
        if (tasks == null) return -1;
        int count = 0;
        for (final String task : tasks) {
            final File name = new File("/proc/self/task/" + task + "/comm");
            try (BufferedReader reader = new BufferedReader(new FileReader(name))) {
                final String line = reader.readLine();
                if (line != null && line.toLowerCase(Locale.ROOT).startsWith(start)) count++;
            } catch (Throwable ignored) {
                // The thread ended after the list was made.
            }
        }
        return count;
    }

    /**
     * Counts the open files. Fences of the last frames do not count, because Android keeps up to a
     * fixed number of them with a window.
     */
    private static int openFiles() {
        final String[] names = new File("/proc/self/fd").list();
        if (names == null) return -1;
        int count = 0;
        for (final String name : names) {
            try {
                if (!Os.readlink("/proc/self/fd/" + name).contains("sync_file")) count++;
            } catch (Throwable ignored) {
                // The file closed after the list was made.
            }
        }
        return count;
    }

    /** Returns the number of one field of the process status, or -1 when it is missing. */
    private static long statusNumber(String field) {
        try (BufferedReader reader = new BufferedReader(new FileReader("/proc/self/status"))) {
            String line;
            while ((line = reader.readLine()) != null) {
                if (!line.startsWith(field)) continue;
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
