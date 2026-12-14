// Runs a JavaScript script through the shared native host and checks the seam after it ends.
//
// Usage: null3d-host <script.js>

#include "host.h"

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <string>

int main(int argc, char** argv) {
	if (argc != 2) {
		std::fprintf(stderr, "usage: null3d-host <script.js>\n");
		return 2;
	}
	std::ifstream file(argv[1], std::ios::binary);
	if (!file) {
		std::fprintf(stderr, "cannot read %s\n", argv[1]);
		return 2;
	}
	const std::string source((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());

	null3d::host::Host host;
	std::string error;
	if (!host.Initialize(&error)) {
		std::fprintf(stderr, "host init failed: %s\n", error.c_str());
		return 1;
	}
	if (!host.RunScript(source, argv[1], &error)) {
		std::fprintf(stderr, "script failed: %s\n", error.c_str());
		return 1;
	}

	constexpr size_t kCoreCalls = 322;
	if (host.glue_function_count() != kCoreCalls) {
		std::fprintf(
			stderr, "host installed %zu core calls, expected %zu\n",
			host.glue_function_count(), kCoreCalls);
		return 1;
	}
	if (host.engine_active()) {
		std::fprintf(stderr, "the script left an engine active\n");
		return 1;
	}
	if (host.job_threads() != 0) {
		std::fprintf(stderr, "the host left %zu job threads\n", host.job_threads());
		return 1;
	}
	if (host.worker_threads_started() != host.worker_threads_exited() ||
		host.worker_threads_started() < 5) {
		std::fprintf(
			stderr, "job threads started %u and exited %u, expected 5 or more\n",
			host.worker_threads_started(), host.worker_threads_exited());
		return 1;
	}
	if (host.peak_job_workers() != 3) {
		std::fprintf(
			stderr, "peak job workers was %u, expected 3\n", host.peak_job_workers());
		return 1;
	}
	if (host.memory_wrap_count() < 2) {
		std::fprintf(
			stderr, "the memory bridge wrapped %zu times, expected growth\n",
			host.memory_wrap_count());
		return 1;
	}
	if (!host.CheckMemoryBridge(&error)) {
		std::fprintf(stderr, "memory bridge check failed: %s\n", error.c_str());
		return 1;
	}
	std::printf(
		"host ok: %zu core calls, %zu memory wraps, %u peak job workers, "
		"%u worker threads started and stopped\n",
		host.glue_function_count(), host.memory_wrap_count(), host.peak_job_workers(),
		host.worker_threads_started());
	return 0;
}
