// A small account book. -DFORMAT=1 is the old version of the program, and 2 the new one, with another format.
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <iterator>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

struct Entry { int day; int64_t cents; std::string category, note; bool cleared; };

class Writer {
public:
  std::string bytes;
  void byte(unsigned value) { bytes.push_back(char(value)); }
  void fixed(uint64_t value, int size) { while (size--) byte(value & 255), value >>= 8; }
  void number(uint64_t value) { for (; value > 127; value >>= 7) byte(value & 127 | 128); byte(value); }
  void integer(int64_t value) { number(uint64_t(value) << 1 ^ uint64_t(value >> 63)); }
  void text(const std::string &value) { number(value.size()); bytes += value; }
};

class Reader {
  const std::string &bytes;
  size_t at, end;
public:
  Reader(const std::string &bytes, size_t at, size_t end) : bytes(bytes), at(at), end(end) {}
  unsigned byte() { if (at >= end) throw std::runtime_error("the file is too short"); return uint8_t(bytes[at++]); }
  uint64_t fixed(int size) { uint64_t value = 0; for (int i = 0; i < size; i++) value |= uint64_t(byte()) << 8 * i; return value; }
  uint64_t number() { uint64_t value = 0; for (int shift = 0;; shift += 7) { unsigned one = byte(); value |= uint64_t(one & 127) << shift; if (one < 128) return value; if (shift > 56) throw std::runtime_error("a number is too long"); } }
  int64_t integer() { uint64_t value = number(); return int64_t(value >> 1) ^ -int64_t(value & 1); }
  std::string text(size_t length) { std::string value; while (length--) value.push_back(char(byte())); return value; }
  std::string text() { return text(number()); }
  size_t place() const { return at; }
  void done() const { if (at != end) throw std::runtime_error("the file has too much"); }
};

class Format {
public:
  virtual ~Format() = default;
  virtual const char *magic() const = 0;
  virtual std::string write(const std::vector<Entry> &) const = 0;
  virtual std::vector<Entry> read(const std::string &) const = 0;
};

#if FORMAT == 1
class OldFormat : public Format {
  static uint16_t check(const std::string &bytes, size_t end) {
    uint16_t sum = SEED & 0xffff;
    for (size_t i = 0; i < end; i++) { sum ^= uint8_t(bytes[i]) << 8; for (int bit = 0; bit < 8; bit++) sum = sum & 0x8000 ? sum << 1 ^ 0x1021 : sum << 1; }
    return sum;
  }
  static std::string hide(std::string text, unsigned key) { for (char &one : text) { one ^= char(key); key = key * 5 + 1 + SEED % 200 * 2; } return text; }
public:
  const char *magic() const override { return "LDG1"; }
  std::string write(const std::vector<Entry> &entries) const override {
    Writer w;
    w.bytes = magic();
    w.fixed(entries.size(), 4);
    unsigned key = SEED % 251;
    for (const Entry &e : entries) {
      w.fixed(uint64_t(e.day) << 1 | e.cleared, 4);
      w.integer(e.cents);
      w.text(hide(e.category, key));
      w.text(hide(e.note, key + 7));
      key = key + e.note.size() & 255;
    }
    w.fixed(check(w.bytes, w.bytes.size()), 2);
    return w.bytes;
  }
  std::vector<Entry> read(const std::string &bytes) const override {
    if (bytes.size() < 10) throw std::runtime_error("the file is too short");
    Reader r(bytes, 4, bytes.size() - 2), tail(bytes, bytes.size() - 2, bytes.size());
    if (tail.fixed(2) != check(bytes, bytes.size() - 2)) throw std::runtime_error("the file is damaged");
    std::vector<Entry> entries(0);
    unsigned key = SEED % 251;
    for (uint64_t left = r.fixed(4); left--;) {
      Entry e;
      uint64_t first = r.fixed(4);
      e.day = int(first >> 1), e.cleared = first & 1;
      e.cents = r.integer();
      e.category = hide(r.text(), key);
      e.note = hide(r.text(), key + 7);
      key = key + e.note.size() & 255;
      entries.push_back(e);
    }
    r.done();
    return entries;
  }
};
using Current = OldFormat;
#else
class NewFormat : public Format {
  static constexpr size_t BLOCK = 5 + SEED % 7;
  static uint32_t check(const std::string &bytes, size_t from, size_t to) {
    uint32_t sum = 0x811c9dc5u ^ SEED;
    for (size_t i = from; i < to; i++) sum = (sum ^ uint8_t(bytes[i])) * 0x01000193u;
    return sum ^ sum >> 15;
  }
public:
  const char *magic() const override { return "LDG2"; }
  // The categories, sorted. Then blocks, and in each one a column after another: days, categories, cents, which ones are cleared, notes.
  std::string write(const std::vector<Entry> &entries) const override {
    std::map<std::string, unsigned> places;
    for (const Entry &e : entries) places[e.category];
    unsigned next = 0;
    Writer w;
    w.bytes = magic();
    w.number(places.size());
    for (auto &[name, place] : places) place = next++, w.text(name);
    w.number(entries.size());
    std::vector<int64_t> before(places.size());
    for (size_t at = 0; at < entries.size(); at += BLOCK) {
      size_t to = std::min(entries.size(), at + BLOCK);
      Writer block;
      int day = 0;
      std::string note;
      for (size_t i = at; i < to; i++) block.integer(entries[i].day - day), day = entries[i].day;
      for (size_t i = at; i < to; i++) block.number(places[entries[i].category]);
      for (size_t i = at; i < to; i++) { int64_t &last = before[places[entries[i].category]]; block.integer(entries[i].cents - last); last = entries[i].cents; }
      unsigned cleared = 0;
      for (size_t i = at; i < to; i++) cleared |= unsigned(entries[i].cleared) << (i - at);
      block.fixed(cleared, 2);
      for (size_t i = at; i < to; i++) {
        size_t same = 0;
        while (same < note.size() && same < entries[i].note.size() && note[same] == entries[i].note[same]) same++;
        block.number(same);
        block.text(entries[i].note.substr(same));
        note = entries[i].note;
      }
      w.number(block.bytes.size());
      size_t from = w.bytes.size();
      w.bytes += block.bytes;
      w.fixed(check(w.bytes, from, w.bytes.size()), 4);
    }
    w.fixed(check(w.bytes, 0, w.bytes.size()), 4);
    return w.bytes;
  }
  std::vector<Entry> read(const std::string &bytes) const override {
    if (bytes.size() < 10) throw std::runtime_error("the file is too short");
    Reader r(bytes, 4, bytes.size() - 4), tail(bytes, bytes.size() - 4, bytes.size());
    if (tail.fixed(4) != check(bytes, 0, bytes.size() - 4)) throw std::runtime_error("the file is damaged");
    std::vector<std::string> names;
    for (uint64_t left = r.number(); left--;) {
      names.push_back(r.text());
      if (names.size() > 1 && !(names[names.size() - 2] < names.back())) throw std::runtime_error("the categories have no order");
    }
    std::vector<Entry> entries;
    std::vector<int64_t> before(names.size());
    std::vector<bool> used(names.size());
    for (uint64_t left = r.number(); left > 0;) {
      size_t count = std::min<uint64_t>(left, BLOCK), size = r.number(), from = r.place();
      if (size > bytes.size()) throw std::runtime_error("a block is too long");
      std::string inside = r.text(size);
      if (r.fixed(4) != check(bytes, from, from + size)) throw std::runtime_error("a block is damaged");
      Reader b(inside, 0, inside.size());
      std::vector<Entry> block(count);
      std::vector<uint64_t> places(count);
      int day = 0;
      std::string note;
      for (Entry &e : block) e.day = day += int(b.integer());
      for (size_t i = 0; i < count; i++) { places[i] = b.number(); if (places[i] >= names.size()) throw std::runtime_error("there is no such category"); used[places[i]] = true; block[i].category = names[places[i]]; }
      for (size_t i = 0; i < count; i++) block[i].cents = before[places[i]] += b.integer();
      uint64_t cleared = b.fixed(2);
      if (cleared >> count) throw std::runtime_error("a block is damaged");
      for (size_t i = 0; i < count; i++) block[i].cleared = cleared >> i & 1;
      for (Entry &e : block) { size_t same = b.number(); if (same > note.size()) throw std::runtime_error("a note is damaged"); e.note = note = note.substr(0, same) + b.text(); }
      b.done();
      entries.insert(entries.end(), block.begin(), block.end());
      left -= count;
    }
    r.done();
    if (std::find(used.begin(), used.end(), false) != used.end()) throw std::runtime_error("nobody uses a category");
    return entries;
  }
};
using Current = NewFormat;
#endif

static int day_of(const std::string &text) {
  int year, month, day;
  if (sscanf(text.c_str(), "%4d-%2d-%2d", &year, &month, &day) != 3 || month < 1 || month > 12 || day < 1 || day > 31 || year < 1970) throw std::runtime_error("a day is like 2026-12-25");
  return (year - 1970) * 372 + (month - 1) * 31 + day - 1;
}

int main(int count, char **words) try {
  std::unique_ptr<Format> format = std::make_unique<Current>();
  std::string command = count > 2 ? words[1] : "";
  if (command != "add" && command != "list" && command != "import") { std::cerr << "usage: ledger list <file> | add <file> <day> <cents> <category> <note> [cleared] | import <file> < lines with tabs\n"; return 2; }
  std::vector<Entry> entries;
  std::ifstream in(words[2], std::ios::binary);
  if (in) {
    std::string bytes((std::istreambuf_iterator<char>(in)), {});
    if (bytes.compare(0, 4, format->magic())) throw std::runtime_error(bytes.compare(0, 3, "LDG") ? "it is not a ledger" : "it is the ledger of another version");
    entries = format->read(bytes);
  } else if (command == "list") throw std::runtime_error("there is no such file");
  if (command == "list") {
    long long sum = 0;
    for (const Entry &e : entries) {
      sum += e.cents;
      printf("%04d-%02d-%02d %c %12lld  ", e.day / 372 + 1970, e.day / 31 % 12 + 1, e.day % 31 + 1, e.cleared ? '*' : ' ', (long long)e.cents);
      std::cout << std::flush << e.category << "  " << e.note << std::endl;
    }
    printf("%zu entries, %lld\n", entries.size(), sum);
    return 0;
  }
  if (command == "add") {
    if (count < 7) throw std::runtime_error("something is missing");
    entries.push_back({day_of(words[3]), atoll(words[4]), words[5], words[6], count > 7});
  } else {
    std::string line;
    while (std::getline(std::cin, line)) {
      std::vector<std::string> parts;
      for (size_t at = 0;;) { size_t tab = line.find('\t', at); parts.push_back(line.substr(at, tab - at)); if (tab == std::string::npos) break; at = tab + 1; }
      if (parts.size() < 5) throw std::runtime_error("a line has five parts");
      entries.push_back({day_of(parts[0]), atoll(parts[1].c_str()), parts[2], parts[3], parts[4] == "1"});
    }
  }
  std::ofstream out(words[2], std::ios::binary);
  std::string bytes = format->write(entries);
  out.write(bytes.data(), bytes.size());
  return out ? 0 : 1;
} catch (const std::exception &error) {
  std::cerr << "ledger: " << error.what() << "\n";
  return 1;
}
