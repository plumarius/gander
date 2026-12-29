/* Linkers before 2018 put the data that nobody can write after the code, in the same segment. gcc 14, without symbols:
   g++ -O1 -s -fno-pie -no-pie -fcf-protection=none -Wl,-z,noseparate-code -Wl,-z,lazy old-layout.cpp -o old-layout */
#include <cstdio>
#include <cstdlib>

struct Shape {
  virtual int area() const { return 0; }
  virtual int sides() const { return 4; }
};
struct Square : Shape {
  int side = 3;
  int area() const override { return side * side; }
};

/* Only this table has the address of the import and of the function. */
static int twice(int number) { return number * 2; }
struct Command { const char *name; int (*run)(int); };
extern const Command commands[] = {{"absolute", abs}, {"double", twice}};

int main(int count, char **) {
  Shape *shape = count > 1 ? new Square : new Shape;
  printf("%d\n", shape->area() + commands[count % 2].run(count));
}
