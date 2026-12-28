// Gives the names that the source had, from those that compilers of C++ and Rust write in symbols.
#include "llvm/Demangle/Demangle.h"
#include "llvm/Demangle/MicrosoftDemangle.h"
#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <cstring>
#include <string>
#include <string_view>

using std::string_view;

namespace {

const size_t RUST_HASH = 20; // "17h", 16 digits and "E"
const size_t LONGEST = 64 * 1024; // some short names stand for megabytes of text, which nobody can read

/// What a compiler adds when it makes a copy or takes a part out of a function, such as `.cold` or `.constprop.0`.
size_t suffixOf(string_view name) {
  size_t end = std::min(name.size(), name.find('@')); // `@GLIBCXX_3.4` is the version of a symbol
  for (size_t at = end; at-- > 0;) {
    if (name[at] == '.') {
      if (at + 1 == end || name[at + 1] == '.') break; // Rust has `..` in the middle of names
      end = at;
    } else if (!isalnum(static_cast<unsigned char>(name[at])) && name[at] != '_') {
      break;
    }
  }
  return end;
}

/// The names of Rust before its own scheme: those of C++, with other letters written as `$LT$` or `$u20$`, and a hash at the end.
bool isOldRust(string_view name) {
  if (name.size() < RUST_HASH || name.back() != 'E') return false;
  string_view hash = name.substr(name.size() - RUST_HASH, RUST_HASH - 1);
  if (hash.substr(0, 3) != "17h") return false;
  for (char letter : hash.substr(3)) if (!isxdigit(static_cast<unsigned char>(letter))) return false;
  return true;
}

std::string readLetters(string_view part) {
  static const struct { string_view text, letter; } LETTERS[] = {
    {"SP", "@"}, {"BP", "*"}, {"RF", "&"}, {"LT", "<"}, {"GT", ">"}, {"LP", "("}, {"RP", ")"}, {"C", ","},
  };
  std::string out;
  if (part.substr(0, 2) == "_$") part.remove_prefix(1);
  while (!part.empty()) {
    if (part.substr(0, 2) == "..") {
      out += "::";
      part.remove_prefix(2);
      continue;
    }
    size_t end = part[0] == '$' ? part.find('$', 1) : string_view::npos;
    if (end == string_view::npos) {
      out += part[0];
      part.remove_prefix(1);
      continue;
    }
    string_view code = part.substr(1, end - 1);
    std::string letter;
    for (auto &known : LETTERS) if (known.text == code) letter = known.letter;
    if (code.size() > 1 && code[0] == 'u') {
      unsigned long value = strtoul(std::string(code.substr(1)).c_str(), nullptr, 16);
      if (value >= 0x20 && value < 0x7f) letter = static_cast<char>(value);
    }
    if (letter.empty()) out.append(part.substr(0, end + 1)); else out += letter;
    part.remove_prefix(end + 1);
  }
  return out;
}

std::string readOldRust(string_view name) {
  string_view rest = name.substr(3, name.size() - 3 - RUST_HASH); // after `_ZN`
  std::string out;
  while (!rest.empty()) {
    size_t size = 0;
    while (!rest.empty() && isdigit(static_cast<unsigned char>(rest[0])) && size <= rest.size()) {
      size = size * 10 + (rest[0] - '0');
      rest.remove_prefix(1);
    }
    if (size == 0 || size > rest.size()) return "";
    if (!out.empty()) out += "::";
    out += readLetters(rest.substr(0, size));
    rest.remove_prefix(size);
  }
  return out;
}

std::string take(char *text) {
  std::string out = text ? text : "";
  free(text);
  return out;
}

/// A function has no parameters here, as in the debug information. The rest has all that LLVM says, such as `vtable for Shape`.
std::string readCpp(const std::string &name) {
  llvm::ItaniumPartialDemangler parts;
  if (parts.partialDemangle(name.c_str())) return "";
  return take(parts.isFunction() ? parts.getFunctionName(nullptr, nullptr) : parts.finishDemangle(nullptr, nullptr));
}

namespace ms = llvm::ms_demangle;

/// Without `class` or `struct` before each class, as in the other names.
const ms::OutputFlags SHORT = ms::OutputFlags(ms::OF_NoTagSpecifier | ms::OF_NoCallingConvention | ms::OF_NoAccessSpecifier | ms::OF_NoMemberType | ms::OF_NoVariableType);

const uint16_t MOVES_OBJECT = ms::FC_StaticThisAdjust | ms::FC_VirtualThisAdjust | ms::FC_VirtualThisAdjustEx;

/// Where a quoted part ends, which starts with ` and can have others inside.
size_t endOfQuote(string_view text) {
  size_t depth = 0;
  for (size_t at = 0; at < text.size(); at++) {
    if (text[at] == '`') depth++;
    else if (text[at] == '\'' && --depth == 0) return at;
  }
  return string_view::npos;
}

/// `Shape::area` for `public: int __cdecl Shape::area(void) const`.
string_view nameInSignature(string_view text) {
  if (text.substr(0, 11) == "extern \"C\" ") text.remove_prefix(11);
  static const string_view OPERATORS[] = {"()", "<=>", "<<=", ">>=", "->*", "<<", ">>", "<=", ">=", "->", "<", ">"};
  size_t start = 0, depth = 0, quoted = 0; // `quoted`: how many < and ` are open
  for (size_t at = 0; at < text.size(); at++) {
    string_view rest = text.substr(at);
    size_t word = rest.substr(0, 8) == "__cdecl " ? 8 : rest.substr(0, 13) == "__vectorcall " ? 13 : 0;
    // A function that returns a pointer to another one is inside of the brackets of its result: `int (__cdecl * __cdecl f(void))(int)`.
    if (word > 0 && start == 0 && quoted == 0 && rest.substr(word, 1) != "*") {
      start = at + word;
      depth = 0;
      at = start - 1;
    } else if (depth == 0 && start > 0 && rest.substr(0, 8) == "operator") {
      at += 7;
      for (string_view each : OPERATORS)
        if (rest.substr(8, each.size()) == each) {
          at += each.size();
          break;
        }
    } else if (rest[0] == '(' && depth == 0 && start > 0) return text.substr(start, at - start);
    else if (rest[0] == '<' || rest[0] == '(' || rest[0] == '`') {
      depth++;
      quoted += rest[0] != '(';
    } else if ((rest[0] == '>' || rest[0] == ')' || rest[0] == '\'') && depth > 0) {
      depth--;
      quoted -= rest[0] != ')' && quoted > 0;
    }
  }
  return text.substr(start);
}

std::string withoutTags(std::string text) {
  for (const char *tag : {"class ", "struct ", "union ", "enum "})
    for (size_t at = 0; (at = text.find(tag, at)) != std::string::npos;)
      if (at == 0 || strchr("<( &", text[at - 1])) text.erase(at, strlen(tag));
      else at++;
  return text;
}

/// `Shape::area()::count` for a variable of a function, which LLVM writes with all that it knows of the function and a number: `public: int __cdecl Shape::area(void)'::`2'::count.
std::string shortenScope(string_view text) {
  size_t end = text.substr(0, 1) == "`" ? endOfQuote(text) : string_view::npos;
  if (end == string_view::npos || text.substr(end + 1, 3) != "::`" || text.substr(0, end) == "`anonymous namespace") return std::string(text);
  size_t next = text.find('\'', end + 4);
  if (next == string_view::npos) return std::string(text);
  return shortenScope(withoutTags(std::string(nameInSignature(text.substr(1, end - 1))))) + "()" + std::string(text.substr(next + 1));
}

/// The names of Microsoft, such as `?area@Shape@@QEBAHXZ`. null: it is not one of them.
ms::SymbolNode *parseMicrosoft(ms::Demangler &demangler, string_view name) {
  ms::SymbolNode *found = demangler.parse(name);
  if (demangler.Error) return nullptr;
  // LLVM does not read all of the classes that a table is for.
  return name.empty() || found->kind() == ms::NodeKind::SpecialTableSymbol ? found : nullptr;
}

std::string readMicrosoft(string_view name) {
  ms::Demangler demangler;
  ms::SymbolNode *symbol = parseMicrosoft(demangler, name);
  if (!symbol || symbol->kind() == ms::NodeKind::EncodedStringLiteral) return "";
  if (symbol->kind() != ms::NodeKind::FunctionSymbol) {
    // The class of a type descriptor is its type.
    std::string found = symbol->toString(name.substr(0, 5) == "??_R0" ? ms::OutputFlags(SHORT & ~ms::OF_NoVariableType) : SHORT);
    return shortenScope(found.compare(0, 6, "const ") == 0 ? string_view(found).substr(6) : found);
  }
  std::string found = shortenScope(symbol->Name->toString(SHORT));
  auto *function = static_cast<ms::FunctionSymbolNode *>(symbol)->Signature;
  // It changes the object first, and then jumps to the function with this name.
  if (function->FunctionClass & MOVES_OBJECT) found += "`adjustor{" + std::to_string(static_cast<ms::ThunkSignatureNode *>(function)->ThisAdjust.StaticOffset) + "}'";
  return found;
}

/// Empty: it is not such a name.
std::string readName(string_view name) {
  if (name.substr(0, 1) == "?") {
    std::string found = readMicrosoft(name);
    return found.size() > LONGEST ? "" : found;
  }
  if (name.substr(0, 2) == "_R") {
    size_t end = suffixOf(name);
    std::string found = take(llvm::rustDemangle(name.substr(0, end)));
    return found.empty() ? "" : found.append(name.substr(end));
  }
  if (name.substr(0, 2) != "_Z") return "";
  size_t end = suffixOf(name);
  string_view own = name.substr(0, end);
  std::string found = own.substr(0, 3) == "_ZN" && isOldRust(own) ? readOldRust(own) : "";
  if (found.empty()) found = readCpp(std::string(own));
  return found.empty() || found.size() > LONGEST ? "" : found.append(name.substr(end));
}

/// Whether the caller gives the place for a result: `y`, `n`, or "" when the size of the result decides it.
// Vectors such as `__m128` are unions in the name, and their result is in a register.
const char *resultPlace(const ms::FunctionSignatureNode &function, bool isMethod) {
  auto *result = function.ReturnType;
  if (!result || result->kind() != ms::NodeKind::TagType || static_cast<const ms::TagTypeNode *>(result)->Tag == ms::TagKind::Enum) return "n";
  std::string type = result->toString(SHORT);
  if (type.size() > 3 && type.compare(0, 3, "__m") == 0 && isdigit(static_cast<unsigned char>(type[3]))) return "n";
  return isMethod ? "y" : "";
}

/// As `readPrototype`, for a name of Microsoft, which always says if there is an object.
std::string readMicrosoftPrototype(string_view name) {
  ms::Demangler demangler;
  ms::SymbolNode *symbol = parseMicrosoft(demangler, name);
  if (!symbol || symbol->kind() != ms::NodeKind::FunctionSymbol) return "";
  auto *function = static_cast<ms::FunctionSymbolNode *>(symbol)->Signature;
  if (function->FunctionClass & (MOVES_OBJECT | ms::FC_NoParameterList)) return "";
  auto *parts = symbol->Name->Components;
  std::string found;
  for (size_t at = 0; at + 1 < parts->Count; at++) found += (at ? "::" : "") + parts->Nodes[at]->toString(SHORT);
  bool isMethod = (function->FunctionClass & (ms::FC_Public | ms::FC_Protected | ms::FC_Private)) && !(function->FunctionClass & ms::FC_Static);
  bool isStructor = parts->Nodes[parts->Count - 1]->kind() == ms::NodeKind::StructorIdentifier;
  found += isStructor ? "\nc" : isMethod ? "\nq" : "\ns";
  found += std::string("\n") + resultPlace(*function, isMethod) + "\n(";
  if (function->Params) found += function->Params->toString(SHORT);
  if (function->IsVariadic) found += function->Params ? ", ..." : "...";
  return found.size() > LONGEST ? "" : found + ")";
}

/// The class or namespace of a function, a mark, whether the caller gives a place for the result, and its parameters, with a line between them.
/// The mark says how the name proves that the function has an object: `c` for a constructor or a destructor, `q` for a method, and `s` that it has none.
/// Empty: it is not a function of C++, or it is a copy that the compiler can have changed.
std::string readPrototype(const std::string &name) {
  if (name.compare(0, 1, "?") == 0) return readMicrosoftPrototype(name);
  std::string own = name.substr(0, name.find('@'));
  llvm::ItaniumPartialDemangler parts;
  if (own.compare(0, 2, "_Z") != 0 || suffixOf(own) != own.size() || isOldRust(own) || parts.partialDemangle(own.c_str()) || !parts.isFunction()) return "";
  std::string found = take(parts.getFunctionDeclContextName(nullptr, nullptr));
  found += parts.isCtorOrDtor() ? "\nc\n\n" : parts.hasFunctionQualifiers() ? "\nq\n\n" : "\n\n\n";
  found += take(parts.getFunctionParameters(nullptr, nullptr));
  return found.size() > LONGEST ? "" : found;
}

std::string output;

} // namespace

/// Each name ends with a zero, and so does each answer. An empty answer: the name is not of C++ or Rust.
const char *readAll(const char *names, size_t size, std::string (*read)(const std::string &)) {
  output.clear();
  for (const char *end = names + size; names < end; names += strlen(names) + 1) {
    output += read(names);
    output += '\0';
  }
  return output.data();
}

extern "C" const char *read_names(const char *names, size_t size) {
  return readAll(names, size, [](const std::string &name) { return readName(name); });
}

extern "C" const char *read_prototypes(const char *names, size_t size) { return readAll(names, size, readPrototype); }

extern "C" size_t answer_size() { return output.size(); }
