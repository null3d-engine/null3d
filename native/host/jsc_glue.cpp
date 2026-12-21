#include "jsc_glue.h"

#include "event_loop.h"
#include "host.h"
#include "null3d.h"
#include "text.h"

#include <array>
#include <cmath>
#include <cstdint>
#include <string>
#include <tuple>
#include <type_traits>
#include <utility>

namespace null3d::host {

namespace {

template <typename T>
constexpr bool is_scalar_param = std::is_same_v<T, bool> || std::is_same_v<T, uint32_t> ||
	std::is_same_v<T, int32_t> || std::is_same_v<T, float> || std::is_same_v<T, double>;

template <typename T>
constexpr bool is_borrowed_param =
	std::is_same_v<T, const char*> || std::is_same_v<T, const float*>;

template <typename T>
constexpr bool is_supported_param =
	is_scalar_param<T> || is_borrowed_param<T> || std::is_same_v<T, size_t>;

template <typename Previous, typename... P>
struct ParamsValidFrom;

template <typename Previous>
struct ParamsValidFrom<Previous> : std::true_type {};

template <typename Previous, typename T, typename... Rest>
struct ParamsValidFrom<Previous, T, Rest...>
	: std::bool_constant<
		  is_supported_param<T> &&
		  (!std::is_same_v<T, size_t> || is_borrowed_param<Previous>) &&
		  ParamsValidFrom<T, Rest...>::value> {};

template <typename... P>
struct ParamsValid;

template <>
struct ParamsValid<> : std::true_type {};

template <typename T, typename... Rest>
struct ParamsValid<T, Rest...>
	: std::bool_constant<
		  is_supported_param<T> && !std::is_same_v<T, size_t> &&
		  ParamsValidFrom<T, Rest...>::value> {};

template <typename F>
struct FunctionTraits;

template <typename R, typename... P>
struct FunctionTraits<R (*)(P...)> {
	static_assert(
		ParamsValid<P...>::value, "the binding cannot carry a parameter of this core call");
	using Return = R;
	using Params = std::tuple<P...>;
	static constexpr size_t Arity = sizeof...(P);
	template <size_t I>
	using Param = std::tuple_element_t<I, Params>;
	static constexpr size_t JsArgs =
		(std::size_t{0} + ... + (std::is_same_v<P, size_t> ? std::size_t{0} : std::size_t{1}));
};

template <auto Function>
using FunctionInfo = FunctionTraits<decltype(Function)>;

template <typename Params, size_t I, size_t N>
constexpr void FillJsIndices(std::array<int, N>& indices, int& next) {
	if constexpr (I < N) {
		using T = std::tuple_element_t<I, Params>;
		if constexpr (std::is_same_v<T, size_t>) {
			indices[I] = next - 1;
		} else {
			indices[I] = next;
			++next;
		}
		FillJsIndices<Params, I + 1, N>(indices, next);
	}
}

template <typename Params, size_t... K>
constexpr std::array<int, sizeof...(K)> MakeJsIndices(std::index_sequence<K...>) {
	std::array<int, sizeof...(K)> indices{};
	int next = 0;
	FillJsIndices<Params, 0, sizeof...(K)>(indices, next);
	return indices;
}

template <auto Function>
inline constexpr auto kJsIndices = MakeJsIndices<typename FunctionInfo<Function>::Params>(
	std::make_index_sequence<FunctionInfo<Function>::Arity>{});

template <auto Function>
struct CoreHook : std::integral_constant<int, 0> {};

template <>
struct CoreHook<&null3d_initEngine> : std::integral_constant<int, 1> {};

template <>
struct CoreHook<&null3d_destroyEngine> : std::integral_constant<int, 2> {};

uint32_t ToUint32(double number) {
	if (!std::isfinite(number) || number == 0.0) return 0;
	const double whole = std::fmod(std::trunc(number), 4294967296.0);
	return static_cast<uint32_t>(static_cast<int64_t>(whole));
}

template <size_t N>
class CallArguments {
public:
	CallArguments(JSContextRef context, const JSValueRef values[])
		: context_(context), values_(values) {}

	template <typename T>
	bool Prepare(size_t index, JSValueRef* exception) {
		if constexpr (std::is_same_v<T, const char*>) {
			if (!JsValueToUtf8(context_, values_[index], texts_[index], exception)) return false;
			lengths_[index] = texts_[index].size();
			return true;
		} else if constexpr (std::is_same_v<T, const float*>) {
			JSValueRef failure = nullptr;
			const JSTypedArrayType type =
				JSValueGetTypedArrayType(context_, values_[index], &failure);
			if (failure != nullptr) {
				if (exception != nullptr) *exception = failure;
				return false;
			}
			if (type != kJSTypedArrayTypeFloat32Array) {
				ThrowError(
					context_, exception,
					"argument " + std::to_string(index) + " must be a Float32Array");
				return false;
			}
			JSObjectRef object = JSValueToObject(context_, values_[index], &failure);
			if (object == nullptr || failure != nullptr) {
				if (failure != nullptr && exception != nullptr) *exception = failure;
				return false;
			}
			void* bytes = JSObjectGetTypedArrayBytesPtr(context_, object, &failure);
			if (failure != nullptr) {
				if (exception != nullptr) *exception = failure;
				return false;
			}
			const size_t length = JSObjectGetTypedArrayLength(context_, object, &failure);
			if (failure != nullptr) {
				if (exception != nullptr) *exception = failure;
				return false;
			}
			if (length > 0 && bytes == nullptr) {
				ThrowError(
					context_, exception,
					"argument " + std::to_string(index) + " has no Float32Array data");
				return false;
			}
			floats_[index] = static_cast<const float*>(bytes);
			lengths_[index] = length;
			return true;
		} else if constexpr (std::is_same_v<T, size_t>) {
			return true;
		} else if constexpr (std::is_same_v<T, bool>) {
			booleans_[index] = JSValueToBoolean(context_, values_[index]);
			return true;
		} else if constexpr (std::is_arithmetic_v<T>) {
			JSValueRef failure = nullptr;
			const double value = JSValueToNumber(context_, values_[index], &failure);
			if (failure != nullptr) {
				if (exception != nullptr) *exception = failure;
				return false;
			}
			numbers_[index] = value;
			return true;
		} else {
			static_assert(is_supported_param<T>, "the binding cannot carry this argument type");
			return false;
		}
	}

	template <typename T>
	T Get(size_t index) const {
		if constexpr (std::is_same_v<T, const char*>) {
			return texts_[index].data();
		} else if constexpr (std::is_same_v<T, const float*>) {
			return floats_[index];
		} else if constexpr (std::is_same_v<T, size_t>) {
			return lengths_[index];
		} else if constexpr (std::is_same_v<T, bool>) {
			return booleans_[index];
		} else if constexpr (std::is_same_v<T, uint32_t>) {
			return ToUint32(numbers_[index]);
		} else if constexpr (std::is_same_v<T, int32_t>) {
			return static_cast<int32_t>(ToUint32(numbers_[index]));
		} else if constexpr (std::is_same_v<T, float>) {
			return static_cast<float>(numbers_[index]);
		} else if constexpr (std::is_same_v<T, double>) {
			return numbers_[index];
		} else {
			static_assert(is_supported_param<T>, "the binding cannot carry this argument type");
			return T{};
		}
	}

	double Number(size_t index) const { return numbers_[index]; }

private:
	JSContextRef context_;
	const JSValueRef* values_;
	std::array<std::string, N> texts_{};
	std::array<size_t, N> lengths_{};
	std::array<const float*, N> floats_{};
	std::array<double, N> numbers_{};
	std::array<bool, N> booleans_{};
};

template <auto Function, size_t K>
void PrepareOne(
	CallArguments<FunctionInfo<Function>::JsArgs>& args, bool& ok, JSValueRef* exception) {
	if (!ok) return;
	using T = typename FunctionInfo<Function>::template Param<K>;
	const size_t index = static_cast<size_t>(kJsIndices<Function>[K]);
	ok = args.template Prepare<T>(index, exception);
}

template <auto Function, size_t... K>
bool PrepareAll(
	CallArguments<FunctionInfo<Function>::JsArgs>& args, JSValueRef* exception,
	std::index_sequence<K...>) {
	bool ok = true;
	(PrepareOne<Function, K>(args, ok, exception), ...);
	return ok;
}

template <auto Function, size_t... K>
auto InvokeImpl(
	CallArguments<FunctionInfo<Function>::JsArgs>& args, std::index_sequence<K...>)
	-> typename FunctionInfo<Function>::Return {
	using Info = FunctionInfo<Function>;
	return Function(args.template Get<typename Info::template Param<K>>(
		static_cast<size_t>(kJsIndices<Function>[K]))...);
}

template <auto Function>
auto Invoke(CallArguments<FunctionInfo<Function>::JsArgs>& args) ->
	typename FunctionInfo<Function>::Return {
	return InvokeImpl<Function>(
		args, std::make_index_sequence<FunctionInfo<Function>::Arity>{});
}

template <typename R>
JSValueRef ConvertResult(JSContextRef context, R value) {
	static_assert(!std::is_void_v<R>, "a void result becomes undefined before this point");
	if constexpr (std::is_same_v<R, bool>) {
		return JSValueMakeBoolean(context, value);
	} else if constexpr (std::is_same_v<R, Null3dText>) {
		const char* bytes = value.bytes != nullptr ? value.bytes : "";
		const size_t length = value.bytes != nullptr ? value.length : 0;
		JSValueRef text = MakeJsStringValue(context, bytes, length);
		return text != nullptr ? text : JSValueMakeUndefined(context);
	} else if constexpr (std::is_arithmetic_v<R>) {
		return JSValueMakeNumber(context, static_cast<double>(value));
	} else {
		static_assert(std::is_void_v<R>, "the binding cannot carry this result type");
		return JSValueMakeUndefined(context);
	}
}

template <auto Function>
JSValueRef CallCore(
	JSContextRef context, JSObjectRef function, JSObjectRef this_object, size_t argc,
	const JSValueRef argv[], JSValueRef* exception) {
	(void)function;
	(void)this_object;
	using Info = FunctionInfo<Function>;
	using Result = typename Info::Return;
	Host* host = Host::Current();
	if (host == nullptr || EventLoop::ScriptMustEnd()) {
		return ThrowError(context, exception, "the null3D host is not active");
	}
	if (argc != Info::JsArgs) {
		return ThrowError(
			context, exception,
			"expected " + std::to_string(Info::JsArgs) + " arguments, got " +
				std::to_string(argc));
	}
	CallArguments<Info::JsArgs> args(context, argv);
	if (!PrepareAll<Function>(args, exception, std::make_index_sequence<Info::Arity>{})) {
		return JSValueMakeUndefined(context);
	}

	constexpr int hook = CoreHook<Function>::value;
	if constexpr (hook == 1) {
		const uint32_t requested = ToUint32(args.Number(0));
		host->PrepareInitEngine();
		const uint32_t status = Invoke<Function>(args);
		host->AfterInitEngine(requested, status == 0);
		if (!host->RefreshMemory(exception)) return JSValueMakeUndefined(context);
		return JSValueMakeNumber(context, static_cast<double>(status));
	} else if constexpr (hook == 2) {
		host->BeforeDestroyEngine();
		Invoke<Function>(args);
		host->AfterDestroyEngine();
		if (!host->RefreshMemory(exception)) return JSValueMakeUndefined(context);
		return JSValueMakeUndefined(context);
	} else if constexpr (std::is_void_v<Result>) {
		Invoke<Function>(args);
		if (!host->RefreshMemory(exception)) return JSValueMakeUndefined(context);
		return JSValueMakeUndefined(context);
	} else {
		const Result result = Invoke<Function>(args);
		if (!host->RefreshMemory(exception)) return JSValueMakeUndefined(context);
		return ConvertResult<Result>(context, result);
	}
}

template <auto Function>
bool InstallFunction(
	JSContextRef context, JSObjectRef glue, const char* name, JSValueRef* exception) {
	JSStringRef key = JSStringCreateWithUTF8CString(name);
	if (key == nullptr) {
		ThrowError(context, exception, "cannot make a core function's name");
		return false;
	}
	JSObjectRef function = JSObjectMakeFunctionWithCallback(context, key, &CallCore<Function>);
	if (function == nullptr) {
		JSStringRelease(key);
		ThrowError(context, exception, std::string("cannot make the function ") + name);
		return false;
	}
	JSObjectSetProperty(context, glue, key, function, kJSPropertyAttributeNone, exception);
	JSStringRelease(key);
	return exception == nullptr || *exception == nullptr;
}

} // namespace

bool InstallGlue(
	JSContextRef context, JSObjectRef glue, size_t* function_count, JSValueRef* exception) {
	size_t count = 0;
#define NULL3D_INSTALL_GLUE_ENTRY(name) \
	do { \
		if (!InstallFunction<&null3d_##name>(context, glue, #name, exception)) return false; \
		++count; \
	} while (false);
	NULL3D_FUNCTIONS(NULL3D_INSTALL_GLUE_ENTRY)
#undef NULL3D_INSTALL_GLUE_ENTRY
	if (function_count != nullptr) *function_count = count;
	return true;
}

} // namespace null3d::host
