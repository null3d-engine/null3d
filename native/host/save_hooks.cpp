#include "save_hooks.h"

#include "event_loop.h"
#include "host.h"
#include "js_util.h"
#include "save_files.h"
#include "text.h"

#include <functional>
#include <memory>
#include <string>
#include <utility>

namespace null3d::host {

namespace {

/** The word by which the script knows each fault. */
const char* FaultWord(SaveFault fault) {
	switch (fault) {
	case SaveFault::kDamaged: return "damaged";
	case SaveFault::kTotal: return "total";
	case SaveFault::kNoRoom: return "room";
	default: return "storage";
	}
}

JSValueRef TextValue(JSContextRef context, const std::string& text) {
	return MakeJsStringValue(context, text.data(), text.size());
}

/** An answer as the script's value, or null with the exception set. */
JSValueRef AnswerValue(JSContextRef context, SaveAnswer& answer, bool lists, JSValueRef* exception) {
	if (lists) {
		std::vector<JSValueRef> names;
		for (const std::string& name : answer.names) {
			names.push_back(TextValue(context, name));
			JSValueProtect(context, names.back());
		}
		JSObjectRef array = JSObjectMakeArray(context, names.size(), names.data(), exception);
		for (JSValueRef name : names) JSValueUnprotect(context, name);
		return array;
	}
	if (!answer.value) return JSValueMakeUndefined(context);
	std::vector<uint8_t>& bytes = answer.value->bytes;
	if (answer.value->text)
		return MakeJsStringValue(context, reinterpret_cast<const char*>(bytes.data()), bytes.size());
	return MakeArrayBufferOwned(context, std::move(bytes), exception);
}

/** Settles a call's promise on its JavaScript thread. */
void Settle(
	EventLoop& loop, JSObjectRef resolve, JSObjectRef reject, SaveAnswer answer, bool lists) {
	JSContextRef context = loop.context();
	JSObjectRef target = resolve;
	JSValueRef failure = nullptr;
	JSValueRef value = nullptr;
	if (answer.fault == SaveFault::kNone) value = AnswerValue(context, answer, lists, &failure);
	if (answer.fault != SaveFault::kNone || value == nullptr || failure != nullptr) {
		target = reject;
		value = failure != nullptr ? failure : MakeJsError(context, answer.message);
		JSValueRef ignored = nullptr;
		if (failure == nullptr && JSValueIsObject(context, value))
			SetJsProperty(
				context, JSValueToObject(context, value, &ignored), "fault",
				TextValue(context, FaultWord(answer.fault)), &ignored);
	}
	JSObjectCallAsFunction(context, target, nullptr, 1, &value, nullptr);
	loop.UnprotectTracked(resolve);
	loop.UnprotectTracked(reject);
}

/** Asks the app's writer for something, and returns the promise of its answer. */
JSValueRef Ask(
	EventLoop& loop, const std::function<void(SaveFiles&, SaveFiles::Done)>& ask, bool lists,
	JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef resolve = nullptr;
	JSObjectRef reject = nullptr;
	JSObjectRef promise = JSObjectMakeDeferredPromise(context, &resolve, &reject, exception);
	if (promise == nullptr) return JSValueMakeUndefined(context);
	loop.ProtectTracked(resolve);
	loop.ProtectTracked(reject);
	// The app's close waits for the hold. The task lets it go after the script's own reaction has run,
	// which may start the next write with a hold of its own.
	ask(SaveFiles::App(),
		[weak = loop.weak_from_this(), hold = loop.host().HoldForSave(), resolve, reject,
		 lists](SaveAnswer answer) {
			const std::shared_ptr<EventLoop> loop = weak.lock();
			if (!loop) return;
			loop->Post([weak, hold, resolve, reject, lists, answer = std::move(answer)]() mutable {
				const std::shared_ptr<EventLoop> loop = weak.lock();
				if (loop && !loop->stopping()) {
					Settle(*loop, resolve, reject, std::move(answer), lists);
					// Keep the hold through the script's promise reactions; a continuation may start
					// the next write, which takes its own hold before this one falls.
					loop->Post([held = std::move(hold)]() mutable {});
				}
			});
		});
	return promise;
}

/** The names that a call starts with: the store's, and the value's where it has one. */
struct Names {
	std::string store;
	std::string name;
};

bool ReadNames(
	JSContextRef context, size_t argc, const JSValueRef argv[], bool one, Names* names,
	JSValueRef* exception) {
	return JsValueToUtf8(context, Arg(context, argc, argv, 0), names->store, exception) &&
		(one || JsValueToUtf8(context, Arg(context, argc, argv, 1), names->name, exception));
}

using SaveFunction = JSValueRef (*)(
	EventLoop& loop, Names names, JSValueRef value, JSValueRef* exception);

/** Turns a call's body into the function that JavaScriptCore calls. */
template <SaveFunction body, bool one = false>
JSValueRef SaveHook(
	JSContextRef context, JSObjectRef, JSObjectRef, size_t argc, const JSValueRef argv[],
	JSValueRef* exception) {
	EventLoop* loop = CurrentLoop(context, exception);
	Names names;
	if (loop == nullptr || !ReadNames(context, argc, argv, one, &names, exception))
		return JSValueMakeUndefined(context);
	return body(*loop, std::move(names), Arg(context, argc, argv, 2), exception);
}

JSValueRef Get(EventLoop& loop, Names names, JSValueRef, JSValueRef* exception) {
	return Ask(
		loop,
		[&](SaveFiles& files, SaveFiles::Done done) {
			files.Get(std::move(names.store), std::move(names.name), std::move(done));
		},
		false, exception);
}

JSValueRef Set(EventLoop& loop, Names names, JSValueRef value, JSValueRef* exception) {
	JSContextRef context = loop.context();
	SaveValue saved;
	saved.text = JSValueIsString(context, value);
	if (saved.text) {
		std::string text;
		if (!JsValueToUtf8(context, value, text, exception)) return JSValueMakeUndefined(context);
		saved.bytes.assign(text.begin(), text.end());
	} else if (!CopyArrayBufferBytes(loop, value, &saved.bytes, exception)) {
		return JSValueMakeUndefined(context);
	}
	return Ask(
		loop,
		[&](SaveFiles& files, SaveFiles::Done done) {
			files.Set(
				std::move(names.store), std::move(names.name), std::move(saved), std::move(done));
		},
		false, exception);
}

JSValueRef Delete(EventLoop& loop, Names names, JSValueRef, JSValueRef* exception) {
	return Ask(
		loop,
		[&](SaveFiles& files, SaveFiles::Done done) {
			files.Delete(std::move(names.store), std::move(names.name), std::move(done));
		},
		false, exception);
}

JSValueRef List(EventLoop& loop, Names names, JSValueRef, JSValueRef* exception) {
	return Ask(
		loop,
		[&](SaveFiles& files, SaveFiles::Done done) {
			files.Names(std::move(names.store), std::move(done));
		},
		true, exception);
}

} // namespace

bool InstallSaveHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef saves = JSObjectMake(context, nullptr, nullptr);
	return InstallJsFunction(context, saves, "get", &SaveHook<&Get>, exception) &&
		InstallJsFunction(context, saves, "set", &SaveHook<&Set>, exception) &&
		InstallJsFunction(context, saves, "delete", &SaveHook<&Delete>, exception) &&
		InstallJsFunction(context, saves, "names", &SaveHook<&List, true>, exception) &&
		SetJsProperty(context, controls, "saves", saves, exception);
}

} // namespace null3d::host
