// A small reader for the record's JSON. It holds a value as a tree, and stops on text that is not
// JSON.
#pragma once

#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

struct Json {
  enum class Kind { Null, Bool, Number, String, Array, Object };
  Kind kind = Kind::Null;
  double number = 0;
  std::string text;
  std::vector<Json> items;
  std::vector<std::pair<std::string, Json>> fields;

  static Json Parse(std::string_view text);

  bool IsObject() const { return kind == Kind::Object; }
  /** The field of that name, or null when the object has none. */
  const Json* Find(std::string_view name) const;
  /** The item at `index`, which must exist. */
  const Json& At(size_t index) const;
  size_t Size() const { return items.size(); }
  double Number() const;
  uint32_t Uint() const { return static_cast<uint32_t>(Number()); }
  uint64_t Uint64() const { return static_cast<uint64_t>(Number()); }
  bool Bool() const;
  const std::string& Text() const;
};
