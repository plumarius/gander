// The classes of a program with RTTI. Each function is different, because the linker can join equal ones.
namespace std {} // clang looks there before it uses `type_info`
class type_info;
// Each type points to this table, which comes with the libraries of Microsoft. Here only its symbol says that it is one.
__asm__(".section .rdata,\"dr\"\n.globl \"??_7type_info@@6B@\"\n.p2align 3\n\"??_7type_info@@6B@\": .quad _purecall\n.text");
#define OWN __declspec(noinline)

class Plain {
public:
  virtual int plain() { return 14; }
};
class Named {
public:
  OWN Named() {}
  virtual int name() { return 1; }
  virtual int letters() { return length; }
  int length = 3;
};
class Shape { // its table has `_purecall`
public:
  OWN Shape() {}
  virtual int area() const = 0;
  virtual int sides() const { return 4; }
  int width = 5;
};
namespace gfx {
struct Square : public Shape, public Named {
  OWN Square() {}
  int area() const override { return width * width; }
  int name() override { return 6; }
  OWN int half() { return width / 2; }
};
class Button : public Square { // its tables have the names of the bases of `Square`
public:
  OWN Button() {}
  int sides() const override { return 7; }
  virtual int press() { return 8; }
};
}
// The table of its first part has no other name, and the two of `Square` have.
class Icon : public Plain, public gfx::Square {
public:
  OWN Icon() {}
  int letters() override { return 9; }
};
class Window : public virtual Named {
public:
  OWN Window() {}
  virtual int open() { return 10 + length; }
};
class Fence : public virtual Named {
public:
  OWN Fence() {}
  virtual int climb() { return 15 + length; }
};
class Gate : public Window, public Fence { // both have the same `Named`
public:
  OWN Gate() {}
  int name() override { return 16 + length; }
};
struct Place { int street; };
class Door : public Shape, public Named, public virtual Place { // its virtual base has no functions
public:
  OWN Door() {}
  int area() const override { return width * 17; }
};
class Road : public Place, public Shape { // `Shape` is at the start, because `Place` has no functions
public:
  OWN Road() {}
  int area() const override { return width * 18; }
};
class Path : public Shape, public Place {
public:
  OWN Path() {}
  int area() const override { return width * 19; }
};
struct Thrown { int code; }; // only `throw` and `typeid` use its type
namespace {
class Hidden : public Named, public Plain {
public:
  OWN Hidden() {}
  int name() override { return 11 + length; }
};
}

OWN int measure(Shape *shape) { return ((gfx::Square *)shape)->half() + 1; }
OWN void *letters() { // as the compiler of Microsoft does for an object that it knows
  void *function;
  __asm__("movq \"??_7Named@@6B@\"+8(%%rip), %0" : "=r"(function));
  return function;
}

extern "C" {
int _fltused = 0;
int _purecall() { return 12; }
void *made;
OWN void keep(void *object) { made = object; }
int useAll() {
  Named named;
  gfx::Square square;
  gfx::Button button;
  Icon icon;
  Window window;
  Gate gate;
  Door door;
  Road road;
  Path path;
  Hidden hidden;
  keep(&named), keep(&square), keep(&button), keep(&icon), keep(&window), keep(&gate), keep(&door), keep(&road), keep(&path), keep(&hidden), keep((void *)&typeid(Thrown));
  keep(letters());
  return measure(&square);
}
}
void operator delete(void *, unsigned long long) {}
