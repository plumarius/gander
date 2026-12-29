/* Gets to the same places many times, for the conditions that choose the stops. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <unistd.h>

#define PAGE 4096
#define COUNT(list) (sizeof(list) / sizeof(*(list)))

static volatile long total;
static volatile int ticks;
static int pipes[2];

__attribute__((noinline)) void hot(long number, const void *place, long time) { total += number + time; }
__attribute__((noinline)) void other(long number) { total -= number; }

/* The places are single instructions. `beside` has a variable in the page of its code, so each write there makes QEMU translate it again. */
void copies(void *to, const void *from, long size);
void turns(long times);
long reads(int file, void *to, long size);
void adds(int *to);
void beside(void);
__asm__(".text\n"
  ".globl copies, copies_rep, turns, turns_loop, reads, reads_call, adds, adds_lock\n"
  "copies: mov %rdx, %rcx\n copies_rep: rep movsb\n ret\n"
  "turns: mov %rdi, %rcx\n turns_loop: loop turns_loop\n ret\n"
  "reads: xor %eax, %eax\n reads_call: syscall\n ret\n"
  "adds: nop\n adds_lock: lock addl $1, (%rdi)\n ret\n"
  ".section .mixed, \"awx\", @progbits\n"
  ".globl beside, beside_write\n"
  "beside: mov $1, %eax\n beside_write: add %eax, beside_total(%rip)\n mov $2, %eax\n ret\n"
  "beside_total: .long 0\n"
  ".text\n");

static struct itimerval next;

/* The time starts again after each signal, so the program also goes on in a slow computer, where the debugger needs longer for one. */
static void tick(int signal) { ticks++; setitimer(ITIMER_REAL, &next, 0); }

static void repeat(long microseconds) {
  struct sigaction action = { .sa_handler = tick, .sa_flags = SA_RESTART };
  next.it_value.tv_usec = microseconds;
  sigaction(SIGALRM, &action, 0);
  setitimer(ITIMER_REAL, &next, 0);
}

static char *line;
static pthread_barrier_t together;

static void *run_thread(void *words) {
  pthread_barrier_wait(&together);
  for (long i = 1; i <= 100; i++) {
    hot(i, "thread", i);
    adds((int *)(line + 62)); // it goes over the end of a line of the cache, so QEMU has to run it alone
  }
  return 0;
}

/* Memory with a text that has no end, and then nothing. */
static char *last_page(void) {
  char *memory = mmap(0, 2 * PAGE, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  memset(memory, 'x', PAGE);
  memcpy(memory + PAGE - 8, "the last", 8);
  munmap(memory + PAGE, PAGE);
  return memory;
}

static void many(void) {
  static const long numbers[] = { 0, 1, -1, 2, 0x7f, 0x80, 0xff80, 0x1280, 0x7fffffff, 0x80000000, 0xffffffff, 0x100000000, 0x7fffffffffffffff, -0x7fffffffffffffff - 1, -2, 42 };
  static char large[2 * PAGE];
  char *end = last_page();
  int file = open("/tmp/empty", O_CREAT | O_RDWR, 0600);
  memset(large, 'y', sizeof(large) - 1); // more than gander reads of a text
  const void *places[] = {
    "alpha", "beta\x01\xff", "", end + PAGE - 8, end + PAGE - 4, end + PAGE, 0, (void *)-4L, numbers + 2, large,
    mmap(0, PAGE, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), mmap(0, PAGE, PROT_READ, MAP_SHARED, file, 0), // nothing is behind the second one
    &numbers[3], "the last",
  };
  for (long i = 0; i < 48; i++) {
    hot(numbers[i % COUNT(numbers)], places[i % COUNT(places)], i);
    if (i % 3 == 0) other(i);
  }
}

int main(int count, char **words) {
  char to[64], byte;
  long times = count > 2 ? atol(words[2]) : 0;
  switch (words[1][0]) {
    case 'm': many(); return 3;
    case 'i': // single instructions
      copies(to, "0123456789012345678901234567890123456789", 40);
      copies(to, to, 0);
      turns(30);
      for (int i = 0; i < 20; i++) beside();
      return 0;
    case 't': // a signal comes all the time
      repeat(500);
      for (long i = 1; i <= times; i++) hot(i, "timer", ticks);
      return 0;
    case 'r': // each call of the system waits for many signals, and starts again after each one
      pipe(pipes);
      if (fork() == 0) {
        for (int i = 0; i < 5; i++) { usleep(30000); write(pipes[1], "a", 1); }
        _exit(0);
      }
      repeat(3000);
      for (int i = 0; i < 5; i++) reads(pipes[0], &byte, 1);
      return ticks > 10 ? 0 : 1;
    case 'p': { // threads
      pthread_t threads[4];
      line = aligned_alloc(64, 128);
      memset(line, 0, 128);
      pthread_barrier_init(&together, 0, 4);
      for (int i = 0; i < 4; i++) pthread_create(&threads[i], 0, run_thread, 0);
      for (int i = 0; i < 4; i++) pthread_join(threads[i], 0);
      int sum;
      memcpy(&sum, line + 62, 4);
      return sum == 400 ? 4 : 5;
    }
    case 'f': // the child counts from 0
      for (long i = 1; i <= 10; i++) hot(i, "parent", i);
      if (fork() == 0) {
        for (long i = 1; i <= 20; i++) hot(i, "child", i);
        _exit(6);
      }
      wait(0);
      for (long i = 11; i <= 20; i++) hot(i, "parent", i);
      return 0;
    case 'e': // the count goes on in the other program
      for (long i = 1; i <= 10; i++) hot(i, "before", i);
      execl("/nothing", "nothing", NULL);
      for (long i = 11; i <= 20; i++) hot(i, "before", i);
      execl("/proc/self/exe", words[0], "E", NULL);
    case 'E':
      for (long i = 21; i <= 40; i++) hot(i, "after", i);
      return 7;
    case 'k': // it ends in a bad way
      for (long i = 1; i <= 10; i++) hot(i, "end", i);
      if (times == 0) __builtin_trap(); // and not abort(), which leaves the number of the process in the registers
      raise(times);
      return 0;
    case 'l': // places in libc
      for (int i = 0; i < 12; i++) total += strtol(i % 4 == 0 ? "12" : "7", 0, 10);
      return 0;
    case 'w': for (;;) hot(1, "for ever", 1);
  }
  return 1;
}
