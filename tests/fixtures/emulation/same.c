// Functions that gave another result in `emulate` than in a real glibc.
#define _GNU_SOURCE
#include <errno.h>
#include <fnmatch.h>
#include <iconv.h>
#include <langinfo.h>
#include <locale.h>
#include <math.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <wchar.h>
#include <wctype.h>

int letters(void) {
  wchar_t wide[8];
  for (int is_utf8 = 0; is_utf8 < 2; is_utf8++) {
    setlocale(LC_ALL, is_utf8 ? "C.UTF-8" : "C");
    errno = 0;
    printf("%s %d %d", nl_langinfo(CODESET), iswalpha(0xf1) != 0, (int)towupper(0xf1));
    printf(" %d %d", (int)mbstowcs(wide, "a\xc3\xb1", 8), errno);
    printf(" %d %d\n", mblen("\xff", 1), fnmatch("[[:alpha:]]", "\xc3\xb1", 0));
  }
  return 0;
}

int texts(void) {
  setlocale(LC_ALL, "C");
  printf("%d %d\n", fnmatch("*.@(jpg|png)", "a.jpg", FNM_EXTMATCH), fnmatch("a/*", "a/.b", FNM_PATHNAME | FNM_PERIOD));
  printf("%s, %s, %s\n", strerror(EINVAL), strerror(1000), strsignal(SIGSEGV));
  printf("%s %p %b\n", "%k", NULL, 5);
  char *end;
  errno = 0;
  long none = strtol("x", &end, 10);
  printf("%ld %d ", none, errno);
  double tiny = strtod("1e-320", &end);
  printf("%g %d\n", tiny, errno);
  errno = 0;
  double small = exp(-1000);
  printf("%g %d %g\n", small, errno, roundeven(2.5));
  char text[40], *in = "a\xc3\xb1", *out = text;
  size_t left = 3, room = sizeof text;
  iconv_t set = iconv_open("ASCII", "UTF-8");
  errno = 0;
  size_t done = iconv(set, &in, &left, &out, &room);
  printf("%d %d %zu\n", (int)done, errno, left);
  sigset_t signals;
  sigemptyset(&signals);
  printf("%d %d\n", SIGRTMIN, sigaddset(&signals, SIGRTMIN));
  struct tm time = {.tm_year = 124, .tm_mon = 11, .tm_mday = 30, .tm_wday = 1, .tm_yday = 364};
  strftime(text, sizeof text, "%G-W%V-%u %^a %-d %_H", &time);
  puts(text);
  return 0;
}

// The clock is at 1:30 two times on this day.
long twice(void) {
  setenv("TZ", "EST5EDT,M3.2.0,M11.1.0", 1);
  struct tm time = {.tm_year = 124, .tm_mon = 10, .tm_mday = 3, .tm_hour = 1, .tm_min = 30, .tm_isdst = -1};
  return mktime(&time);
}

int main(void) {
  letters();
  texts();
  return 0;
}
