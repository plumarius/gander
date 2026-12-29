/* Starts itself again with `exec`. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/sendfile.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

__attribute__((noinline)) int work(int number) {
  write(1, "work\n", 5);
  return number * 2;
}

static void make(const char *path, int permissions, const char *text) {
  int file = open(path, O_CREAT | O_WRONLY, permissions);
  write(file, text, strlen(text));
  close(file);
}

static void try(const char *path) {
  execl(path, path, NULL);
  work(errno);
}

int main(int count, char **words) {
  char *own = words[0], text[1024];
  if (words[1][0] == '2') { // it started again
    work(2);
    return 7;
  }
  if (words[1][0] == 'V') { // it started again from `v`
    const char *value = getenv("VALUE");
    int is_same = value && !strcmp(value, "a 'b',\"c\"") && !getenv("OTHER") && !strcmp(getenv("LD_LIBRARY_PATH"), "/none");
    int has_files = fcntl(20, F_GETFD) >= 0 && fcntl(21, F_GETFD) < 0;
    work(is_same && has_files && signal(SIGINT, SIG_DFL) == SIG_IGN && !strcmp(words[0], "other name") && !strcmp(words[2], "") ? 100 : 0);
    return 7;
  }
  switch (words[1][0]) {
    case 'e':
      work(1);
      execl("/proc/self/exe", own, "2", NULL);
    case 's':
      snprintf(text, sizeof(text), "#!/bin/sh\nexec '%s' $1\n", own);
      make("/tmp/script", 0755, text);
      execl("/tmp/script", "script", "2", NULL);
    case 'c':
      snprintf(text, sizeof(text), "'%s' 2", own);
      work(WEXITSTATUS(system(text)));
      return 0;
    case 'm': {
      int memory = memfd_create("hidden", MFD_CLOEXEC), file = open("/proc/self/exe", O_RDONLY);
      while (sendfile(memory, file, NULL, 65536) > 0);
      fexecve(memory, (char *[]){ "hidden", "2", NULL }, environ);
    }
    case 'v':
      signal(SIGINT, SIG_IGN);
      dup2(0, 20);
      dup3(0, 21, O_CLOEXEC);
      execve(own, (char *[]){ "other name", "V", "", NULL }, (char *[]){ "VALUE=a 'b',\"c\"", "LD_LIBRARY_PATH=/none", NULL });
    case 'f':
      make("/tmp/closed", 0644, "#!/bin/sh\n");
      make("/tmp/text", 0755, "hello\n");
      try("/tmp/none");
      try("/tmp/closed");
      try("/tmp/text");
  }
  return 0;
}
