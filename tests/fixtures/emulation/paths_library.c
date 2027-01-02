static int ready;
__attribute__((constructor)) static void start(void) { ready = 7; }
int path_value(void) { return ready; }
