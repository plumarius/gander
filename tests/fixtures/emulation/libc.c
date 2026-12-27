// What glibc does in another way than musl, and what it prepares before main.
#define _GNU_SOURCE
#include <ctype.h>
#include <errno.h>
#include <locale.h>
#include <pthread.h>
#include <regex.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <wctype.h>

__thread int calls = 7;

static int by_first(const void *a, const void *b) { return *(const char *)a - *(const char *)b; }

int report(void) {
  char text[64];
  srand(1);
  printf("%d %d\n", rand(), rand() % 100);
  printf("%s\n", strerror_r(ENOENT, text, sizeof text));

  pthread_mutex_t mutex = PTHREAD_ERRORCHECK_MUTEX_INITIALIZER_NP;
  int first = pthread_mutex_lock(&mutex), again = pthread_mutex_lock(&mutex), other = pthread_mutex_trylock(&mutex);
  printf("%d %d %d\n", first, again == EDEADLK, other == EBUSY);

  regex_t regex;
  regmatch_t parts[2];
  regcomp(&regex, "a(b+)", REG_EXTENDED);
  int found = regexec(&regex, "xxabbb", 2, parts, 0);
  printf("%d %zu %d-%d\n", found, regex.re_nsub, (int)parts[1].rm_so, (int)parts[1].rm_eo);
  regfree(&regex);

  char pairs[][3] = {"b1", "a1", "b2", "a2", "b3", "a3"};
  qsort(pairs, 6, 3, by_first);
  for (int i = 0; i < 6; i++) printf("%s ", pairs[i]);

  time_t when = 86400;
  strftime(text, sizeof text, "%F %Z", gmtime(&when));
  printf("%s ", text);
  strftime(text, sizeof text, "%F %Z", localtime(&when));
  printf("%s\n", text);

  printf("%.3f %g %d %d %d\n", strtod("2.5", NULL), 1e100, toupper('q'), toupper(-30), iswalpha(L'z') != 0);
  printf("%d without the end of the line", ++calls);
  return calls;
}

// The languages of a system are files.
int languages(void) { return setlocale(LC_ALL, "xx_YY") == NULL && newlocale(LC_ALL_MASK, "xx_YY", NULL) == NULL && errno == ENOENT; }

static void *work(void *given) { return given; }

int threads(void) {
  pthread_t thread;
  return pthread_create(&thread, NULL, work, NULL);
}

int main(void) {
  report();
  return 0;
}
