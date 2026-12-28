/* Says what it can reach outside of the place where gander runs it. isolated <port>: one where a program of the computer listens. */
#include <arpa/inet.h>
#include <ctype.h>
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

static int make(const char *path) {
  int file = open(path, O_CREAT | O_WRONLY | O_EXCL, 0600);
  if (file < 0) return 0;
  close(file);
  unlink(path);
  return 1;
}

static int reach(int port, int (*how)(int, const struct sockaddr *, socklen_t)) {
  struct sockaddr_in at = { AF_INET, htons(port), { htonl(INADDR_LOOPBACK) } };
  int one = socket(AF_INET, SOCK_STREAM, 0), works = how(one, (struct sockaddr *)&at, sizeof(at)) == 0;
  close(one);
  return works;
}

int main(int count, char **arguments) {
  int processes = 0;
  DIR *all = opendir("/proc");
  for (struct dirent *each; (each = readdir(all));) processes += isdigit(each->d_name[0]) != 0;
  printf("writes in /tmp %d, in its folder %d, in /usr %d\n", make("/tmp/made"), make("made"), make("/usr/made"));
  printf("can change the kernel %d\n", access("/proc/sys/kernel/core_pattern", W_OK) == 0);
  printf("sees other processes %d, variables of the user %d\n", processes > 5, getenv("GANDER_SECRET") != 0);
  printf("reaches the computer %d, can be at port 80 %d\n", reach(atoi(arguments[count - 1]), connect), reach(80, bind));
}
