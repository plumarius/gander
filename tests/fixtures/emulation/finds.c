/* Looks for functions and variables by their names while it runs, as plugins and interposers do. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

extern __thread int first_mine;
extern int first_count, first_next(void), first_chosen(void), first_same(void);
extern const char *first_libc_version(void);
extern void *first_unnamed(void);

typedef int (*number)(void);
int level(void) { return 0; }
static int call(void *found) { return found ? ((number)found)() : -1; }
/* One of two: an address is not the same in each system. */
static const char *has(const void *found) { return found ? "found" : "nothing"; }
static const char *last_part(const char *path) { const char *slash = path ? strrchr(path, '/') : 0; return slash ? slash + 1 : path ? path : "no name"; }

static void orders(void) {
	void *first = dlopen("libfirst.so", RTLD_LAZY), *second = dlopen("./libsecond.so", RTLD_NOW), *own = dlopen(0, RTLD_LAZY);
	printf("default %d\n", call(dlsym(RTLD_DEFAULT, "level")));
	printf("next of the program %d\n", call(dlsym(RTLD_NEXT, "level")));
	printf("next of the first %d\n", first_next());
	void *(*next)(void) = dlsym(second, "second_next");
	printf("next of the second %s\n", has(next()));
	printf("handles %d %d %d\n", call(dlsym(own, "level")), call(dlsym(first, "level")), call(dlsym(second, "level")));
	printf("only in the second %s\n", has(dlsym(first, "second_only")));
	printf("value %d\n", *(int *)dlsym(own, "second_only"));
	printf("not needed by the second %s\n", has(dlsym(second, "first_count")));
	printf("libc is not needed by the second %s %s\n", has(dlsym(first, "strlen")), has(dlsym(second, "strlen")));
	printf("closed %d\n", dlclose(second));
	printf("still there %d\n", call(dlsym(second, "level")));
}

static void kinds(void) {
	printf("chosen %d %d\n", call(dlsym(RTLD_DEFAULT, "first_chosen")), first_chosen());
	printf("variable %d\n", dlsym(RTLD_DEFAULT, "first_count") == &first_count);
	first_mine++;
	printf("of the thread %d\n", *(int *)dlsym(RTLD_DEFAULT, "first_mine"));
	printf("new %d\n", call(dlsym(RTLD_DEFAULT, "counted")));
	printf("old %d\n", call(dlvsym(RTLD_DEFAULT, "counted", "FIRST_1")));
	printf("new by its version %d\n", call(dlvsym(RTLD_DEFAULT, "counted", "FIRST_2")));
	printf("no such version %s\n", has(dlvsym(RTLD_DEFAULT, "counted", "FIRST_3")));
	printf("no versions %d\n", call(dlvsym(RTLD_DEFAULT, "level", "FIRST_1")));
	printf("hidden %s\n", has(dlsym(RTLD_DEFAULT, "old")));
	printf("hidden by its version %d\n", call(dlvsym(RTLD_DEFAULT, "old", "FIRST_1")));
}

static void libc(void) {
	void *system = dlopen("libc.so.6", RTLD_LAZY);
	size_t (*length)(const char *) = dlsym(RTLD_DEFAULT, "strlen");
	printf("length %zu\n", length("hello"));
	/* The program has an address of its own for `puts`, because its code says where that is, and the library has none for `calloc`. */
	printf("same %d %d %d\n", dlsym(RTLD_DEFAULT, "malloc") == (void *)malloc, dlsym(RTLD_DEFAULT, "puts") == (void *)puts, first_same());
	void *(*second_free)(void) = dlsym(RTLD_DEFAULT, "second_free");
	printf("same in the second %d\n", dlsym(RTLD_DEFAULT, "free") == second_free());
	printf("variables %d %d\n", dlsym(RTLD_DEFAULT, "environ") == &environ, dlsym(RTLD_DEFAULT, "stdout") == &stdout);
	printf("not used here %d\n", *(int *)dlsym(RTLD_DEFAULT, "opterr"));
	printf("stack %d\n", *(char **)dlsym(RTLD_DEFAULT, "__libc_stack_end") > (char *)&system);
	printf("version %s\n", ((const char *(*)(void))dlsym(RTLD_DEFAULT, "gnu_get_libc_version"))());
	printf("of libc %d\n", strcmp(first_libc_version(), "first") != 0);
	printf("in its handle %s %s\n", has(dlsym(system, "abort")), has(dlsym(system, "level")));
	printf("of libdl %s\n", has(dlsym(dlopen("libdl.so.2", RTLD_LAZY), "dlsym")));
}

static void errors(void) {
	dlerror();
	printf("nothing %s\n", has(dlsym(RTLD_DEFAULT, "level_of_nobody")));
	const char *why = dlerror();
	printf("it says the name %d\n", why && strstr(why, "level_of_nobody"));
	printf("once %s\n", has(dlerror()));
	printf("no name %s\n", has(dlsym(RTLD_DEFAULT, "")));
	dlerror();
	printf("good %s\n", has(dlsym(RTLD_DEFAULT, "level")));
	printf("no error %s\n", has(dlerror()));
	printf("nothing %s\n", has(dlsym(RTLD_NEXT, "main")));
	printf("good %s\n", has(dlsym(RTLD_DEFAULT, "main")));
	printf("the error after a good one %s\n", has(dlerror()));
	printf("here %s\n", has(dlopen("libsecond.so", RTLD_LAZY | RTLD_NOLOAD)));
	printf("not here %s\n", has(dlopen("libnobody.so", RTLD_LAZY | RTLD_NOLOAD)));
	printf("its error %s\n", has(dlerror()));
}

static void tell(const char *what, const void *at) {
	Dl_info info;
	memset(&info, 0, sizeof info);
	if (!dladdr(at, &info)) { printf("%s is in no file\n", what); return; }
	printf("%s is in %s, %d at the start of %s\n", what, last_part(info.dli_fname), info.dli_saddr == at, info.dli_sname ? info.dli_sname : "nothing");
	printf("its name has a folder %s\n", has(strchr(info.dli_fname, '/')));
	printf("the file starts with %.3s\n", (const char *)info.dli_fbase + 1);
}

static void addresses(void) {
	int local = 0;
	tell("a function", dlsym(RTLD_DEFAULT, "first_same"));
	tell("its next byte", (char *)dlsym(RTLD_DEFAULT, "first_same") + 1);
	tell("a function with an address in the program", (void *)first_next);
	tell("a variable", dlsym(RTLD_DEFAULT, "second_only"));
	tell("main", dlsym(RTLD_DEFAULT, "main"));
	tell("a function without a name", first_unnamed());
	tell("a function of libc", dlsym(RTLD_DEFAULT, "getenv"));
	tell("the stack", &local);
}

int main(void) {
	orders();
	kinds();
	libc();
	errors();
	addresses();
	return 0;
}

/* What only gander does. */
int two_of_nobody(void) { return !dlsym(RTLD_DEFAULT, "pthread_of_nobody") + !dlsym(RTLD_DEFAULT, "level_of_nobody") + !dlsym(RTLD_DEFAULT, "pthread_of_nobody"); }
int open_plugin(void) { return dlopen("./plugins/libnobody.so", RTLD_NOW) ? 1 : dlerror() ? 2 : 3; }
int open_other_folder(void) { return !dlopen("./plugins/libfirst.so", RTLD_NOW); }
int call_nobody(const char *data) { return data[0] == 'x' ? ((number)dlsym(RTLD_DEFAULT, "level_of_nobody"))() : 0; }
int start_thread(void) {
	pthread_t thread;
	int (*start)(pthread_t *, const pthread_attr_t *, void *(*)(void *), void *) = dlsym(RTLD_DEFAULT, "pthread_create");
	return start ? start(&thread, 0, 0, 0) : -1;
}
