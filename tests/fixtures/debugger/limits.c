/* Says what a server needs of the place where gander runs it. limits <argument>: its size and its first bytes too. */
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

static int make(const char *path) {
  int file = open(path, O_CREAT | O_WRONLY, 0600);
  if (file >= 0) close(file);
  return file >= 0;
}

static void *wait_here(void *nothing) { pause(); return nothing; }

int main(int count, char **arguments) {
  struct rlimit files = { 65536, 65536 };
  size_t size = 0;
  for (int i = 1; i < count; i++) size += strlen(arguments[i]);
  printf("arguments %zu, first bytes %02x %02x\n", size, count > 1 ? (unsigned char)arguments[1][0] : 0, count > 1 ? (unsigned char)arguments[1][1] : 0);
  printf("writes in /var/run %d, in /var/lock %d, in /etc %d\n", make("/var/run/a.pid"), make("/var/lock/a"), make("/etc/a.conf"));
  printf("can have 65536 files %d\n", setrlimit(RLIMIT_NOFILE, &files) == 0);
  int made = 0;
  pthread_t thread; // the system counts them as processes, and they are faster
  while (made < 2000 && pthread_create(&thread, NULL, wait_here, NULL) == 0) made++;
  printf("has a limit of processes %d\n", made < 600);
}
