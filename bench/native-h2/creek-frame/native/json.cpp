#include "json.h"

#include <cstdlib>
#include <cstring>

namespace {

struct Reader {
  std::string_view text;
  size_t at = 0;

  [[noreturn]] void Fail(const char* what) const {
    throw std::runtime_error(std::string("JSON: ") + what + " at " + std::to_string(at));
  }
  char Peek() const { return at < text.size() ? text[at] : '\0'; }
  void Space() {
    while (at < text.size() && std::strchr(" \t\r\n", text[at])) at++;
  }
  void Take(char wanted) {
    Space();
    if (Peek() != wanted) Fail("an unexpected character");
    at++;
  }
  bool Word(std::string_view word) {
    if (text.substr(at, word.size()) != word) return false;
    at += word.size();
    return true;
  }

  uint32_t Hex() {
    uint32_t value = 0;
    for (int i = 0; i < 4; i++) {
      const char c = Peek();
      const int digit = c >= '0' && c <= '9'   ? c - '0'
                        : c >= 'a' && c <= 'f' ? c - 'a' + 10
                        : c >= 'A' && c <= 'F' ? c - 'A' + 10
                                               : -1;
      if (digit < 0) Fail("a bad escape");
      value = value * 16 + static_cast<uint32_t>(digit);
      at++;
    }
    return value;
  }

  static void AppendUtf8(std::string& out, uint32_t code) {
    if (code < 0x80) {
      out += static_cast<char>(code);
    } else if (code < 0x800) {
      out += static_cast<char>(0xc0 | code >> 6);
      out += static_cast<char>(0x80 | (code & 63));
    } else if (code < 0x10000) {
      out += static_cast<char>(0xe0 | code >> 12);
      out += static_cast<char>(0x80 | (code >> 6 & 63));
      out += static_cast<char>(0x80 | (code & 63));
    } else {
      out += static_cast<char>(0xf0 | code >> 18);
      out += static_cast<char>(0x80 | (code >> 12 & 63));
      out += static_cast<char>(0x80 | (code >> 6 & 63));
      out += static_cast<char>(0x80 | (code & 63));
    }
  }

  std::string String() {
    Take('"');
    std::string out;
    while (Peek() != '"') {
      if (at >= text.size()) Fail("an open string");
      if (text[at] != '\\') {
        out += text[at++];
        continue;
      }
      at++;
      const char escape = Peek();
      at++;
      switch (escape) {
        case 'n': out += '\n'; break;
        case 't': out += '\t'; break;
        case 'r': out += '\r'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case 'u': {
          uint32_t code = Hex();
          if (code >= 0xd800 && code < 0xdc00 && Word("\\u"))
            code = 0x10000 + ((code - 0xd800) << 10) + (Hex() - 0xdc00);
          AppendUtf8(out, code);
          break;
        }
        default: out += escape;
      }
    }
    at++;
    return out;
  }

  Json Value() {
    Space();
    Json value;
    const char first = Peek();
    if (first == '{') {
      value.kind = Json::Kind::Object;
      at++;
      for (Space(); Peek() != '}'; Space()) {
        if (!value.fields.empty()) Take(',');
        Space();
        std::string name = String();
        Take(':');
        value.fields.emplace_back(std::move(name), Value());
      }
      at++;
    } else if (first == '[') {
      value.kind = Json::Kind::Array;
      at++;
      for (Space(); Peek() != ']'; Space()) {
        if (!value.items.empty()) Take(',');
        value.items.push_back(Value());
      }
      at++;
    } else if (first == '"') {
      value.kind = Json::Kind::String;
      value.text = String();
    } else if (Word("true")) {
      value.kind = Json::Kind::Bool;
      value.number = 1;
    } else if (Word("false")) {
      value.kind = Json::Kind::Bool;
    } else if (!Word("null")) {
      size_t end = at;
      while (end < text.size() && std::strchr("+-.eE0123456789", text[end])) end++;
      if (end == at) Fail("no value");
      value.kind = Json::Kind::Number;
      value.number = std::strtod(std::string(text.substr(at, end - at)).c_str(), nullptr);
      at = end;
    }
    return value;
  }
};

}  // namespace

Json Json::Parse(std::string_view text) {
  Reader reader{text};
  Json value = reader.Value();
  reader.Space();
  if (reader.at != text.size()) reader.Fail("text after the value");
  return value;
}

const Json* Json::Find(std::string_view name) const {
  for (const auto& field : fields)
    if (field.first == name) return &field.second;
  return nullptr;
}

const Json& Json::At(size_t index) const {
  if (index >= items.size()) throw std::runtime_error("JSON: a missing item");
  return items[index];
}

double Json::Number() const {
  if (kind != Kind::Number) throw std::runtime_error("JSON: a value that is not a number");
  return number;
}

bool Json::Bool() const {
  if (kind != Kind::Bool) throw std::runtime_error("JSON: a value that is not true or false");
  return number != 0;
}

const std::string& Json::Text() const {
  if (kind != Kind::String) throw std::runtime_error("JSON: a value that is not text");
  return text;
}
