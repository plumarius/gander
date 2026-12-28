// The names of Microsoft say if a method is static, and what it returns.
struct Point { int x, y; };
struct Large { long long parts[4]; };
class Named { public: virtual int name() { return 7; } };
class Shape {
public:
  Shape(int width) : width(width), height(1) {}
  virtual int area() const { return width * height; }
  __declspec(noinline) Large copyTo(Point *to) { to->x = width; Large all = {{height, 0, 0, width}}; return all; }
  static __declspec(noinline) int add(Point *a, Point const &b) { return a->x + b.y; }
  __declspec(noinline) int next() { static int count = 3; return count += width; }
  static __declspec(noinline) Point mix(float by, Shape *a, Point *b) { volatile Point made = {(int)by + a->width, b->y}; return const_cast<Point &>(made); }
  int width, height;
};
class Square : public Named, public Shape {
public:
  Square() : Shape(2) {}
  int area() const override { return width * width; }
};
namespace { __declspec(noinline) int hidden(Shape *shape) { return shape->next() + shape->next(); } }
extern "C" int useAll(Point *point) {
  Square square;
  Shape *shape = &square;
  Large all = shape->copyTo(point);
  *point = Shape::mix(2.5f, shape, point);
  return hidden(shape) + (int)all.parts[3] + Shape::add(point, *point) + shape->area() + square.name();
}
extern "C" int _fltused = 0;
void operator delete(void *, unsigned long long) {}
