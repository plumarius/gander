/* Mixes threads with `fork`, `vfork` and `exec`, as the tests of gdb do. */
#include <pthread.h>
#include <sys/wait.h>
#include <unistd.h>

long counter;

__attribute__((noinline)) int work(int number) {
  counter += number;
  return number * 2;
}

static void start_again(void) {
  execl("/proc/self/exe", "family", "again", (char *)0);
  _exit(1);
}

static void *exec_here(void *unused) {
  work(1);
  start_again();
  return unused;
}

static void *wait_here(void *unused) {
  pause();
  return unused;
}

static void *work_here(void *unused) {
  work(1);
  return unused;
}

static void *fork_here(void *first) {
  for (int i = 0; i < 3; i++) {
    pid_t child = fork();
    if (child == 0) {
      work((int)(long)first + i);
      _exit(0);
    }
    waitpid(child, NULL, 0);
  }
  return NULL;
}

int main(int count, char **words) {
  pthread_t threads[4];
  pid_t child;
  int ends[2];
  char byte;
  switch (words[1][0]) {
    case 'a': // it started again
      work(9);
      return 0;
    case 'v': // `exec` in the child of `vfork`
      child = vfork();
      if (child == 0) start_again();
      waitpid(child, NULL, 0);
      work(1);
      return 0;
    case 't': // `exec` in a thread that is not the first one
      pthread_create(threads, NULL, exec_here, NULL);
      pause();
      return 1;
    case 'o': // `exec` while another thread waits
      pthread_create(threads, NULL, wait_here, NULL);
      work(1);
      start_again();
      return 1;
    case 'f': // `fork` in four threads at the same time
      for (long i = 0; i < 4; i++) pthread_create(threads + i, NULL, fork_here, (void *)(i * 3));
      for (int i = 0; i < 4; i++) pthread_join(threads[i], NULL);
      return 0;
    case 'c': // a thread in the child of `fork`
      child = fork();
      if (child == 0) {
        pthread_create(threads, NULL, work_here, NULL);
        pthread_join(threads[0], NULL);
        _exit(0);
      }
      waitpid(child, NULL, 0);
      return 0;
    case 'g': // a child of a child, after the first process became another program
      if (pipe(ends) < 0) return 1;
      if (fork() != 0) {
        dup2(ends[1], 1);
        execl("/bin/sh", "sh", "-c", "echo", (char *)0);
        return 1;
      }
      read(ends[0], &byte, 1); // the shell wrote it
      child = fork();
      if (child == 0) {
        work(1);
        _exit(0);
      }
      waitpid(child, NULL, 0);
      work(2);
      return 0;
  }
  return 2;
}
