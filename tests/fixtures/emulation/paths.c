/* The program asks for its library by its path, `./libpaths.so`, because the library has no name inside. */
extern int path_value(void);
int get_value(void) { return path_value() + 1; }
int main(void) { return get_value() != 8; }
