// Checks the native host's local and session page storage: local persistence between hosts,
// session storage that stays with one host only, removal and clearing, a damaged file or a left
// temporary file that reads as the old value, and a folder that cannot be written.
#include "web_storage.h"

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <string>
#include <unistd.h>
#include <vector>

using null3d::host::WebStorage;

namespace {

bool Check(bool condition, const char* what) {
	if (!condition) std::fprintf(stderr, "web storage check failed: %s\n", what);
	return condition;
}

bool TestFolder() {
	char pattern[] = "/tmp/null3d-web-storage-XXXXXX";
	const char* dir = mkdtemp(pattern);
	if (dir == nullptr) {
		std::fprintf(stderr, "web storage: cannot make a test folder\n");
		return false;
	}
	const std::string folder = dir;
	bool ok = true;
	{
		WebStorage none("");
		ok = Check(!none.available(), "an empty folder makes no storage") && ok;
		ok = Check(!none.Set("local", "a", "b"), "an empty folder refuses a write") && ok;
		ok = Check(!none.Get("local", "a").has_value(), "an empty folder reads nothing") && ok;
	}
	{
		WebStorage storage(folder);
		ok = Check(storage.available(), "a folder makes storage") && ok;
		const std::string binary("value\nwith\0zero", 15);
		ok = Check(storage.Set("local", "key", binary), "writes a local item") && ok;
		ok = Check(storage.Get("local", "key") == binary, "reads the local item") && ok;
		ok = Check(storage.Set("session", "key", "session value"), "writes a session item") && ok;
		ok = Check(storage.Set("local", "another", "2"), "writes another local item") && ok;
		ok = Check(storage.Keys("local") == std::vector<std::string>({"another", "key"}),
				   "lists local keys in order") && ok;
		ok = Check(storage.Keys("session") == std::vector<std::string>({"key"}),
				   "keeps the kinds apart") && ok;
		ok = Check(storage.Get("session", "key") == std::string("session value"),
				   "reads the session item") && ok;
		ok = Check(storage.Remove("local", "key"), "removes a local item") && ok;
		ok = Check(!storage.Get("local", "key").has_value(), "the removed item is gone") && ok;
		ok = Check(storage.Set("local", "key", "new"), "overwrites a local item") && ok;
		ok = Check(storage.Get("local", "key") == std::string("new"), "reads the new value") && ok;
		ok = Check(!storage.Set("other", "key", "value"), "refuses an unknown kind") && ok;
		ok = Check(!storage.Get("other", "key").has_value(), "reads no unknown kind") && ok;
		// A host that died mid-write leaves a temporary file beside the old local file.
		std::ofstream partial(folder + "/web-storage.local.new", std::ios::binary | std::ios::trunc);
		partial << "partial image";
		partial.close();
	}
	{
		WebStorage next(folder);
		ok = Check(next.Get("local", "key") == std::string("new"),
				   "keeps local items across hosts") && ok;
		ok = Check(next.Get("local", "another") == std::string("2"),
				   "keeps every local item") && ok;
		ok = Check(next.Keys("local") == std::vector<std::string>({"another", "key"}),
				   "listing ignores a left temporary file") && ok;
		ok = Check(!next.Get("session", "key").has_value(),
				   "a new host starts with empty session storage") && ok;
		ok = Check(next.Keys("session").empty(), "a new host lists no session keys") && ok;
		ok = Check(next.Set("session", "fresh", "tab"), "writes a new session item") && ok;
		ok = Check(next.Get("session", "fresh") == std::string("tab"),
				   "reads the new session item") && ok;
		// The same host keeps its session notes across later calls.
		ok = Check(next.Keys("session") == std::vector<std::string>({"fresh"}),
				   "keeps session notes in the same host") && ok;
	}
	{
		WebStorage afterSession(folder);
		ok = Check(!afterSession.Get("session", "fresh").has_value(),
				   "session storage does not survive a new host") && ok;
		ok = Check(afterSession.Get("local", "key") == std::string("new"),
				   "local storage survives a later host") && ok;
		ok = Check(afterSession.Clear("session"), "clears session items") && ok;
		ok = Check(afterSession.Keys("session").empty(), "cleared session items are gone") && ok;
	}
	{
		std::ofstream damaged(folder + "/web-storage.local", std::ios::binary | std::ios::trunc);
		damaged << "not a web storage file";
		damaged.close();
		WebStorage storage(folder);
		ok = Check(!storage.Get("local", "key").has_value(), "a damaged file reads as empty") && ok;
		ok = Check(storage.Set("local", "fresh", "1"), "a write replaces the damaged file") && ok;
		WebStorage again(folder);
		ok = Check(again.Get("local", "fresh") == std::string("1"), "the replacement reads back") && ok;
	}
	{
		WebStorage missing(folder + "/missing/folder");
		ok = Check(!missing.Set("local", "key", "value"), "a missing folder refuses a write") && ok;
		ok = Check(!missing.Get("local", "key").has_value(), "a missing folder reads nothing") && ok;
	}
	unlink((folder + "/web-storage.local").c_str());
	unlink((folder + "/web-storage.local.new").c_str());
	rmdir(folder.c_str());
	return ok;
}

} // namespace

int main() {
	if (!TestFolder()) return 1;
	std::printf("web storage: every check passed\n");
	return 0;
}
