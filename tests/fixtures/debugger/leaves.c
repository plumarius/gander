/* Starts itself again with `exec` right after `fork`, and its child goes on with the old program. */
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

long counter;

__attribute__((noinline)) int work(int number) {
  counter += number;
  return number * 2;
}

int main(int count, char **words) {
  if (words[1][0] == '2') { // it started again
    wait(NULL); // the child is still its child
    return 7;
  }
  if (fork() == 0) {
    usleep(100000);
    work(5);
    volatile char *block = malloc(24);
    block[24] = 1;
    _exit(0);
  }
  execl("/proc/self/exe", words[0], "2", NULL);
  return 1;
}
