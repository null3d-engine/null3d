#include "sound_hooks.h"

#include "app_sound.h"
#include "audio_decode.h"
#include "event_loop.h"
#include "host.h"
#include "js_util.h"
#include "text.h"

#include <cstdint>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace null3d::host {

namespace {

// One call from JavaScript: its arguments, and the app's open mixer. A reader that fails sets the
// exception, and each later reader returns zero.
class SoundCall {
public:
	SoundCall(
		JSContextRef context, size_t argc, const JSValueRef* argv, JSValueRef* exception)
		: context_(context), argc_(argc), argv_(argv),
		  exception_(exception != nullptr ? exception : &own_exception_),
		  loop_(CurrentLoop(context, exception_)) {}

	bool ok() const { return loop_ != nullptr && *exception_ == nullptr; }
	JSValueRef* exception() { return exception_; }
	EventLoop& loop() { return *loop_; }
	AppSound& sound() { return loop_->host().sound(); }

	JSValueRef Value(size_t index) const { return Arg(context_, argc_, argv_, index); }
	double Number(size_t index, const char* name) { return Read<double>(Value(index), name); }
	float Float(size_t index, const char* name) { return Read<float>(Value(index), name); }
	uint32_t Uint(size_t index, const char* name) { return Read<uint32_t>(Value(index), name); }
	bool Bool(size_t index) const { return JSValueToBoolean(context_, Value(index)); }

	/** Reads a whole number from an object's property. */
	uint32_t Field(JSObjectRef object, const char* name) {
		JSValueRef value = nullptr;
		if (!ok() || !ReadProperty(context_, object, name, &value, exception_)) return 0;
		return Read<uint32_t>(value, name);
	}

	JSObjectRef Object(size_t index, const char* name) {
		if (!ok()) return nullptr;
		if (JSValueIsObject(context_, Value(index)))
			return JSValueToObject(context_, Value(index), exception_);
		ThrowTypeError(context_, exception_, std::string(name) + " must be an object");
		return nullptr;
	}

	/** The open mixer, or null with an error set. */
	AudioMixer* Mixer() {
		if (!ok()) return nullptr;
		AudioMixer* mixer = sound().mixer();
		if (mixer == nullptr) Fail("the sound output is not open");
		return mixer;
	}

	JSValueRef Fail(const std::string& message) {
		return ThrowError(context_, exception_, message);
	}
	JSValueRef Undefined() const { return JSValueMakeUndefined(context_); }

private:
	static bool ReadInto(
		JSContextRef context, JSValueRef value, const char* name, double* out,
		JSValueRef* exception) {
		return ReadNumber(context, value, name, out, exception);
	}
	static bool ReadInto(
		JSContextRef context, JSValueRef value, const char* name, float* out,
		JSValueRef* exception) {
		return ReadFloat(context, value, name, out, exception);
	}
	static bool ReadInto(
		JSContextRef context, JSValueRef value, const char* name, uint32_t* out,
		JSValueRef* exception) {
		return ReadUint32(context, value, name, out, exception);
	}

	template <typename T> T Read(JSValueRef value, const char* name) {
		T out = 0;
		return ok() && ReadInto(context_, value, name, &out, exception_) ? out : T{0};
	}

	JSContextRef context_;
	size_t argc_;
	const JSValueRef* argv_;
	JSValueRef own_exception_ = nullptr;
	JSValueRef* exception_;
	EventLoop* loop_;
};

using SoundFunction = JSValueRef (*)(JSContextRef context, SoundCall& call);

// Turns a hook's body into the function that JavaScriptCore calls.
template <SoundFunction body>
JSValueRef SoundHook(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	SoundCall call(context, argc, argv, exception);
	return call.ok() ? body(context, call) : call.Undefined();
}

JSValueRef Start(JSContextRef, SoundCall& call) {
	std::string error;
	if (!call.sound().Open(&error)) return call.Fail(error);
	return call.Undefined();
}

JSValueRef Table(JSContextRef, SoundCall& call) {
	JSObjectRef object = call.Object(0, "the table's layout");
	SoundTableLayout layout;
	const std::pair<const char*, uint32_t*> fields[] = {
		{"capacity", &layout.capacity}, {"frame", &layout.frame},
		{"volume", &layout.volume},     {"listenerAt", &layout.listener_at},
		{"listenerTurn", &layout.listener_turn}, {"places", &layout.places},
		{"levels", &layout.levels},     {"rates", &layout.rates},
		{"tones", &layout.tones},       {"length", &layout.length},
	};
	for (const auto& [name, value] : fields) *value = call.Field(object, name);
	if (call.Mixer() != nullptr && !call.sound().UseTable(layout))
		return call.Fail("the sound table's layout does not fit");
	return call.Undefined();
}

JSValueRef Copy(JSContextRef context, SoundCall& call) {
	JSObjectRef array = call.Object(0, "the sound table");
	if (array == nullptr || call.Mixer() == nullptr) return call.Undefined();
	if (JSValueGetTypedArrayType(context, array, call.exception()) != kJSTypedArrayTypeFloat32Array)
		return call.Fail("the sound table must be a Float32Array");
	const auto* bytes = static_cast<const uint8_t*>(
		JSObjectGetTypedArrayBytesPtr(context, array, call.exception()));
	const size_t length = JSObjectGetTypedArrayLength(context, array, call.exception());
	if (!call.ok() || bytes == nullptr) return call.Undefined();
	return JSValueMakeBoolean(
		context, call.sound().CopyTable(reinterpret_cast<const float*>(bytes), length));
}

JSValueRef Add(JSContextRef context, SoundCall& call) {
	SoundSpec spec;
	spec.id = static_cast<int32_t>(call.Uint(0, "id"));
	spec.kind = call.Uint(1, "kind");
	spec.first = call.Uint(2, "first");
	spec.count = call.Uint(3, "count");
	spec.positional = call.Bool(4);
	spec.near_distance = call.Float(5, "near");
	spec.far_distance = call.Float(6, "far");
	spec.muffle = call.Bool(7);
	JSObjectRef voices = call.Object(8, "the voices");
	spec.voice_count = call.Field(voices, "length");
	if (spec.voice_count > kSoundVoices) return call.Fail("a sound has too many voices");
	for (uint32_t i = 0; i < spec.voice_count && call.ok(); i++) {
		JSValueRef value = JSObjectGetPropertyAtIndex(context, voices, i, call.exception());
		uint32_t voice = 0;
		if (!call.ok() || !ReadUint32(context, value, "a voice", &voice, call.exception())) break;
		if (voice >= kSoundVoices) return call.Fail("a sound names a voice that does not exist");
		spec.voices[i] = static_cast<int32_t>(voice);
	}
	if (AudioMixer* mixer = call.Mixer()) mixer->AddSound(spec);
	return call.Undefined();
}

JSValueRef Panning(JSContextRef, SoundCall& call) {
	if (call.Mixer() != nullptr) call.sound().UseHrtf(call.Bool(0));
	return call.Undefined();
}

JSValueRef Remove(JSContextRef, SoundCall& call) {
	const auto id = static_cast<int32_t>(call.Uint(0, "id"));
	if (AudioMixer* mixer = call.Mixer()) mixer->RemoveSound(id);
	return call.Undefined();
}

JSValueRef Free(JSContextRef, SoundCall& call) {
	const uint32_t voice = call.Uint(0, "voice");
	if (AudioMixer* mixer = call.Mixer()) mixer->FreeVoice(voice);
	return call.Undefined();
}

// Starts a clip on a voice. The last number is a loop's offset or a shot's delay.
template <bool (AudioMixer::*start_clip)(uint32_t, uint32_t, double, double, double)>
JSValueRef StartClip(JSContextRef, SoundCall& call) {
	const uint32_t voice = call.Uint(0, "voice");
	const uint32_t clip = call.Uint(1, "clip");
	const double start = call.Number(2, "start");
	const double end = call.Number(3, "end");
	const double wait = call.Number(4, "the offset or delay");
	AudioMixer* mixer = call.Mixer();
	if (mixer != nullptr && !(mixer->*start_clip)(voice, clip, start, end, wait))
		return call.Fail("the voice or the clip does not exist");
	return call.Undefined();
}

JSValueRef Fade(JSContextRef context, SoundCall& call) {
	const uint32_t voice = call.Uint(0, "voice");
	AudioMixer* mixer = call.Mixer();
	return JSValueMakeBoolean(context, mixer != nullptr && mixer->FadeShot(voice));
}

// Makes an object of numbers, or null with the exception set.
JSObjectRef NumbersObject(
	JSContextRef context, std::initializer_list<std::pair<const char*, double>> numbers,
	JSValueRef* exception) {
	JSObjectRef object = JSObjectMake(context, nullptr, nullptr);
	for (const auto& [name, value] : numbers)
		if (!SetJsProperty(context, object, name, JSValueMakeNumber(context, value), exception))
			return nullptr;
	return object;
}

// Settles a decode's promise on the JavaScript thread, with the clip's number and its bounds.
void FinishDecode(
	EventLoop& loop, JSObjectRef resolve, JSObjectRef reject, bool ok, AudioClip clip,
	const std::string& error) {
	JSContextRef context = loop.context();
	AudioMixer* mixer = loop.host().sound().mixer();
	JSObjectRef target = reject;
	JSValueRef value = nullptr;
	if (ok && mixer != nullptr) {
		const double frames = static_cast<double>(clip.frames());
		const AudioBounds bounds = AudioBoundsOf(clip);
		const uint32_t number = mixer->AddClip(std::move(clip));
		JSValueRef failure = nullptr;
		JSObjectRef result = NumbersObject(
			context,
			{{"clip", number},
			 {"frames", frames},
			 {"sampleRate", mixer->sample_rate()},
			 {"start", bounds.start},
			 {"end", bounds.end}},
			&failure);
		if (result != nullptr) {
			target = resolve;
			value = result;
		}
	}
	if (value == nullptr)
		value = MakeJsError(context, error.empty() ? "the sound was not decoded" : error);
	JSObjectCallAsFunction(context, target, nullptr, 1, &value, nullptr);
	loop.UnprotectTracked(resolve);
	loop.UnprotectTracked(reject);
}

JSValueRef Decode(JSContextRef context, SoundCall& call) {
	std::vector<uint8_t> bytes;
	EventLoop& loop = call.loop();
	if (call.Mixer() == nullptr ||
		!CopyArrayBufferBytes(loop, call.Value(0), &bytes, call.exception()))
		return call.Undefined();
	JSObjectRef resolve = nullptr;
	JSObjectRef reject = nullptr;
	JSObjectRef promise =
		JSObjectMakeDeferredPromise(context, &resolve, &reject, call.exception());
	if (promise == nullptr || !call.ok()) return call.Undefined();
	loop.ProtectTracked(resolve);
	loop.ProtectTracked(reject);
	std::weak_ptr<EventLoop> weak = loop.weak_from_this();
	call.sound().Decode(
		std::move(bytes), [weak, resolve, reject](bool ok, AudioClip clip, std::string error) {
			std::shared_ptr<EventLoop> loop = weak.lock();
			if (!loop) return;
			loop->Post([weak, resolve, reject, ok, clip = std::move(clip),
						error = std::move(error)]() mutable {
				std::shared_ptr<EventLoop> loop = weak.lock();
				if (!loop || loop->stopping()) return;
				FinishDecode(*loop, resolve, reject, ok, std::move(clip), error);
			});
		});
	return promise;
}

JSValueRef Stats(JSContextRef context, SoundCall& call) {
	const SoundStats stats = call.sound().TakeStats();
	JSObjectRef result = NumbersObject(
		context,
		{{"frames", static_cast<double>(stats.level.frames)},
		 {"silentFrames", static_cast<double>(stats.level.silent_frames)},
		 {"peak", stats.level.peak},
		 {"underruns", static_cast<double>(stats.underruns)}},
		call.exception());
	if (result == nullptr) return call.Undefined();
	for (const auto& [name, value] : {std::pair{"running", stats.running}, {"hrtf", stats.hrtf}})
		if (!SetJsProperty(
				context, result, name, JSValueMakeBoolean(context, value), call.exception()))
			return call.Undefined();
	return result;
}

} // namespace

bool InstallSoundHooks(EventLoop& loop, JSObjectRef controls, JSValueRef* exception) {
	JSContextRef context = loop.context();
	JSObjectRef audio = JSObjectMake(context, nullptr, nullptr);
	static constexpr std::pair<const char*, JSObjectCallAsFunctionCallback> kHooks[] = {
		{"start", &SoundHook<&Start>},
		{"table", &SoundHook<&Table>},
		{"copy", &SoundHook<&Copy>},
		{"panning", &SoundHook<&Panning>},
		{"add", &SoundHook<&Add>},
		{"remove", &SoundHook<&Remove>},
		{"free", &SoundHook<&Free>},
		{"loop", &SoundHook<&StartClip<&AudioMixer::StartLoop>>},
		{"shot", &SoundHook<&StartClip<&AudioMixer::StartShot>>},
		{"fade", &SoundHook<&Fade>},
		{"decode", &SoundHook<&Decode>},
		{"stats", &SoundHook<&Stats>},
	};
	for (const auto& [name, callback] : kHooks)
		if (!InstallJsFunction(context, audio, name, callback, exception)) return false;
	return SetJsProperty(context, controls, "audio", audio, exception);
}

} // namespace null3d::host
