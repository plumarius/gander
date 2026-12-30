/*
 * relay <folder> <program> [arguments]: runs QEMU, and carries what all its processes say to the debugger through one
 * pair of pipes. Each message starts with a letter, the number of the process, and the size of the data that follows:
 *   out: `o` a new process, with the number of the one that made it   `d` data   `e` it ended the connection. For the
 *        first process, the data is the signal that ended it, or nothing
 *        `f`, `b` and `c` at the end, with GANDER_RECORD: a piece of each file where QEMU writes what the program did
 *        `g` at the end, for each path in the lines of GANDER_GET: an empty one when the program left that file, and
 *        then its pieces. The number is the one of the line
 *        `n` at the end, for each file of GANDER_MET: what it has, which talk.c wrote. The number is the one of the file
 *        `a` at the end, for each `send`: a piece of what the program answered, as talk.c wrote it. The number is as in `n`
 *        `w` every half a second while the program waits for something after it answered to all of GANDER_ANSWERS, the files
 *        where `start.sh` writes what the program said to each `send`
 *   in:  `d` data   `i` stop the process, which QEMU only looks at the connection when it does not run
 * The first process has the number 0. The relay ends when all of them ended, or when stdin ends.
 * What the program writes goes to stderr. It writes to a terminal, because with a pipe it keeps its lines, and a crash
 * loses them. The relay is the first process of the container, so a program that sends a signal to all does not end it.
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

enum { MAX_PROCESSES = 4096, MAX_DATA = 65536, LOOK = 100, QUIET_LOOKS = 5, TALK_LOOKS = 200 };

struct process { int fd; pid_t pid; int runs; };
static struct process processes[MAX_PROCESSES];
static int count;

/* The connections that a process opened for a new one, before it made it. The new one says a byte when it is there. */
static struct { int fd; pid_t parent; } coming[MAX_PROCESSES];
static int coming_count;

/* QEMU, and how it ended. The one that started it says it, or the system does when the program ended that one too. */
static pid_t qemu;
static int qemu_status, qemu_ended, news;

static void write_all(int fd, const void *data, size_t size)
{
    for (const char *at = data; size > 0;) {
        ssize_t sent = write(fd, at, size);
        if (sent < 0 && errno == EINTR) continue;
        if (sent < 0) return; /* the other side is gone, and poll says it too */
        at += sent;
        size -= sent;
    }
}

static int read_all(int fd, void *data, size_t size)
{
    for (char *at = data; size > 0;) {
        ssize_t got = read(fd, at, size);
        if (got < 0 && errno == EINTR) continue;
        if (got <= 0) return 0;
        at += got;
        size -= got;
    }
    return 1;
}

static void say(char kind, uint32_t id, const void *data, uint32_t size)
{
    char head[9] = { kind };
    memcpy(head + 1, &id, 4);
    memcpy(head + 5, &size, 4);
    write_all(1, head, sizeof(head));
    write_all(1, data, size);
}

static void add(int fd, pid_t pid, pid_t parent)
{
    char text[16];
    int maker = 0;
    if (count == MAX_PROCESSES) {
        close(fd); /* it goes on without the debugger */
        return;
    }
    for (int id = 0; id < count; id++) if (processes[id].pid == parent) maker = id; /* the last one, because the system uses a number again */
    processes[count] = (struct process){ fd, pid, 0 };
    say('o', count++, text, snprintf(text, sizeof(text), "%d", maker));
}

static void take_connection(int listener)
{
    struct ucred who;
    socklen_t size = sizeof(who);
    int fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC);
    if (fd < 0) return;
    if (coming_count < MAX_PROCESSES && getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &who, &size) == 0) {
        coming[coming_count].fd = fd;
        coming[coming_count++].parent = who.pid;
    } else {
        close(fd);
    }
}

/* The byte of a new process comes with its number. Without one, the system did not make it, or it ended before. */
static void take_byte(int i)
{
    char byte;
    union { char data[CMSG_SPACE(sizeof(struct ucred))]; struct cmsghdr head; } about;
    struct iovec to = { &byte, 1 };
    struct msghdr message = { .msg_iov = &to, .msg_iovlen = 1, .msg_control = &about, .msg_controllen = sizeof(about) };
    int fd = coming[i].fd;
    pid_t parent = coming[i].parent;
    coming[i] = coming[--coming_count];
    struct cmsghdr *head = recvmsg(fd, &message, 0) == 1 ? CMSG_FIRSTHDR(&message) : NULL;
    if (head && head->cmsg_type == SCM_CREDENTIALS) add(fd, ((struct ucred *)CMSG_DATA(head))->pid, parent);
    else close(fd);
}

static int has_processes(void)
{
    for (int id = 0; id < count; id++) if (processes[id].fd >= 0) return 1;
    return coming_count > 0;
}

/* Reads one piece of what the debugger and QEMU say. After one of these packets the program runs, until QEMU says something. */
static void follow(struct process *process, int is_debugger, const char *data, size_t size)
{
    static const char *starts[] = { "$c", "$s", "$vCont;", "$D" };
    const char *packet = memchr(data, '$', size);
    if (!packet) return; /* a `+` */
    if (!is_debugger) process->runs = 0;
    for (int i = 0; is_debugger && i < 4; i++) {
        size_t length = strlen(starts[i]);
        if ((size_t)(data + size - packet) >= length && memcmp(packet, starts[i], length) == 0) process->runs = 1;
    }
}

/* Keeps the file `stopped` there while the debugger has a process stopped, for talk.c. */
static void say_stopped(const char *folder)
{
    static int was_stopped;
    char path[PATH_MAX];
    int is_stopped = 0;
    for (int id = 0; id < count; id++) if (processes[id].fd >= 0 && !processes[id].runs) is_stopped = 1;
    if (is_stopped == was_stopped) return;
    was_stopped = is_stopped;
    snprintf(path, sizeof(path), "%s/stopped", folder);
    if (is_stopped) close(open(path, O_WRONLY | O_CREAT | O_CLOEXEC, 0600));
    else unlink(path);
}

static struct sockaddr_un address_of(const char *folder, const char *name)
{
    struct sockaddr_un at = { .sun_family = AF_UNIX };
    snprintf(at.sun_path, sizeof(at.sun_path), "%s/%s", folder, name);
    return at;
}

/* Opens the terminal of the program. The answer is the side of the relay. */
static int open_screen(int *program)
{
    struct termios how;
    int screen = posix_openpt(O_RDWR | O_NOCTTY | O_CLOEXEC);
    if (screen < 0 || grantpt(screen) < 0 || unlockpt(screen) < 0) return -1;
    *program = open(ptsname(screen), O_RDWR | O_NOCTTY | O_CLOEXEC);
    if (*program < 0 || tcgetattr(*program, &how) < 0) return -1;
    cfmakeraw(&how);
    return tcsetattr(*program, TCSANOW, &how) < 0 ? -1 : screen;
}

/* Starts QEMU in a session of its own, below a process that waits for it. Without that one its parent would have the
   number 1, and a daemon would think that it is one already. */
static int start_qemu(char **command, int screen)
{
    int pipes[2];
    if (pipe2(pipes, O_CLOEXEC) < 0) return 0;
    pid_t parent = fork();
    if (parent == 0) {
        setsid();
        pid_t child = fork();
        if (child == 0) {
            dup2(5, 0); /* the input of the program. 0 is the connection */
            close(5);
            dup2(screen, 1);
            dup2(screen, 2);
            execvp(command[0], command);
            _exit(127);
        }
        int status = 0;
        signal(SIGPIPE, SIG_IGN);
        write_all(pipes[1], &child, sizeof(child));
        close(5);
        close(screen);
        while (waitpid(child, &status, 0) < 0 && errno == EINTR) {
        }
        write_all(pipes[1], &status, sizeof(status));
        _exit(0);
    }
    close(5);
    close(screen);
    close(pipes[1]);
    news = pipes[0];
    if (parent < 0 || !read_all(news, &qemu, sizeof(qemu))) return 0;
    fcntl(news, F_SETFL, O_NONBLOCK);
    return 1;
}

static int has_ended(void)
{
    int status;
    if (!qemu_ended && read(news, &status, sizeof(status)) == sizeof(status)) qemu_ended = 1, qemu_status = status;
    for (pid_t ended; (ended = waitpid(-1, &status, WNOHANG)) > 0;) if (ended == qemu) qemu_ended = 1, qemu_status = status;
    return qemu_ended;
}

/* The files where QEMU writes what the program did. They are open here, because the program can remove all that is in /tmp. */
enum { FILES, BLOCKS, CALLS, RECORDS };
static const struct { char kind; const char *name; off_t size; } records[] = {
    [FILES] = { 'f', "files", 0 }, [BLOCKS] = { 'b', "blocks", 32L << 24 }, [CALLS] = { 'c', "calls", 1L << 27 },
};
static int recorded[RECORDS];

static int make_record(const char *folder)
{
    for (int i = 0; i < RECORDS; i++) {
        char path[PATH_MAX];
        snprintf(path, sizeof(path), "%s/%s", folder, records[i].name);
        recorded[i] = open(path, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
        if (recorded[i] >= 0) fchmod(recorded[i], 0666); /* also for the programs that another user starts */
        if (recorded[i] < 0 || ftruncate(recorded[i], records[i].size) < 0) return 0; /* it only takes the memory that has something */
    }
    return setenv("GANDER_RECORD", folder, 1) == 0;
}

static void say_file(int record, uint64_t end)
{
    static char data[MAX_DATA];
    ssize_t got;
    for (uint64_t at = 0; at < end && (got = pread(recorded[record], data, end - at < MAX_DATA ? end - at : MAX_DATA, at)) > 0; at += got) say(records[record].kind, 0, data, got);
}

static void say_record(void)
{
    struct { uint64_t blocks, calls, call_bytes, unused; } head; /* RecordedHead of QEMU, in the place of a block */
    if (!recorded[BLOCKS] || pread(recorded[BLOCKS], &head, sizeof(head), 0) != sizeof(head)) return;
    say_file(FILES, UINT64_MAX);
    say_file(BLOCKS, (head.blocks + 1) * sizeof(head));
    say_file(CALLS, head.call_bytes);
}

static void say_files(char *paths)
{
    static char data[MAX_DATA];
    uint32_t line = 0;
    for (char *path; (path = strsep(&paths, "\n")); line++) {
        struct stat about;
        int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC); /* a pipe would wait for somebody */
        if (fd < 0) continue;
        if (fstat(fd, &about) == 0 && S_ISREG(about.st_mode)) {
            say('g', line, data, 0);
            for (ssize_t got; (got = read(fd, data, sizeof(data))) > 0;) say('g', line, data, got);
        }
        close(fd);
    }
}

/* The last answer of a program can still be on its way to talk.c when the program ends. `talks`: the processes of it, which start.sh made before it became this one. */
static void end_talks(char *talks)
{
    for (char *each; (each = strsep(&talks, " "));) {
        pid_t talk = atoi(each);
        if (talk <= 0 || waitpid(talk, NULL, WNOHANG) != 0) continue; /* it ended already */
        kill(talk, SIGTERM);
        for (int i = 0; i < TALK_LOOKS && waitpid(talk, NULL, WNOHANG) == 0; i++) usleep(5000);
    }
}

static void say_heard(const char *folder, uint32_t number)
{
    static char data[MAX_DATA];
    char path[PATH_MAX];
    snprintf(path, sizeof(path), "%s/heard%u", folder, number + 1);
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return; /* a `serve` has none */
    for (ssize_t got; (got = read(fd, data, sizeof(data))) > 0;) say('a', number, data, got);
    close(fd);
}

static void say_met(const char *folder, char *paths)
{
    uint32_t number = 0;
    for (char *path; (path = strsep(&paths, " "));) {
        char text[256];
        if (!*path) continue;
        int fd = open(path, O_RDONLY | O_CLOEXEC); /* the program can remove it */
        ssize_t got = fd < 0 ? -1 : read(fd, text, sizeof(text));
        if (got >= 0) say('n', number, text, got);
        if (fd >= 0) close(fd);
        say_heard(folder, number);
        number++;
    }
}

/* All the time of the processor that the processes used, but the one of this one. */
static unsigned long long used_time(void)
{
    unsigned long long sum = 0;
    DIR *all = opendir("/proc");
    for (struct dirent *each; all && (each = readdir(all));) {
        char path[300], text[1024], *after;
        unsigned long long user, system;
        if (!isdigit(each->d_name[0]) || atoi(each->d_name) == getpid()) continue;
        snprintf(path, sizeof(path), "/proc/%s/stat", each->d_name);
        int fd = open(path, O_RDONLY | O_CLOEXEC);
        ssize_t got = fd < 0 ? 0 : read(fd, text, sizeof(text) - 1);
        if (fd >= 0) close(fd);
        text[got > 0 ? got : 0] = 0;
        after = strrchr(text, ')'); /* the name can have spaces */
        if (after && sscanf(after + 1, " %*c %*d %*d %*d %*d %*d %*u %*u %*u %*u %*u %llu %llu", &user, &system) == 2) sum += user + system;
    }
    if (all) closedir(all);
    return sum;
}

static int has_answered(const char *files)
{
    char paths[PATH_MAX], *left = paths;
    snprintf(paths, sizeof(paths), "%s", files);
    for (char *path; (path = strsep(&left, " "));) {
        struct stat about;
        if (*path && (stat(path, &about) < 0 || about.st_size == 0)) return 0;
    }
    return 1;
}

/* Looks if the program waits after its answers. */
static void look(const char *answers)
{
    static unsigned long long before;
    static int quiet;
    unsigned long long now = has_answered(answers) ? used_time() : 0;
    quiet = now != 0 && now == before ? quiet + 1 : 0;
    before = now;
    if (quiet < QUIET_LOOKS) return;
    quiet = 0;
    say('w', 0, "", 0);
}

/* 0: nobody can write to it any more. */
static int copy_screen(int screen)
{
    char data[4096];
    ssize_t got = read(screen, data, sizeof(data));
    if (got > 0) write_all(2, data, got);
    return got > 0 || (got < 0 && errno == EINTR);
}

int main(int argc, char **argv)
{
    static char data[MAX_DATA];
    /* A socket without a file, because a process that changed its root or its user has to find it too. */
    struct sockaddr_un children = { AF_UNIX, "\0gander" }, first = address_of(argv[1], "gdb");
    int listener = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (argc < 3 || bind(listener, (struct sockaddr *)&children, offsetof(struct sockaddr_un, sun_path) + sizeof("@gander") - 1) < 0 || listen(listener, 128) < 0) return 1;
    if (setsockopt(listener, SOL_SOCKET, SO_PASSCRED, &(int){ 1 }, sizeof(int)) < 0) return 1; /* also for its connections */
    setenv("GANDER_PROCESSES", "@gander", 1);
    if (getenv("GANDER_RECORD") && !make_record(argv[1])) return 1;
    char *wanted = getenv("GANDER_GET") ? strdup(getenv("GANDER_GET")) : NULL;
    unsetenv("GANDER_GET"); /* the program does not see it */
    char *answers = getenv("GANDER_ANSWERS") ? strdup(getenv("GANDER_ANSWERS")) : NULL;
    unsetenv("GANDER_ANSWERS");
    char *met = getenv("GANDER_MET") ? strdup(getenv("GANDER_MET")) : NULL;
    unsetenv("GANDER_MET");
    char *talks = getenv("GANDER_TALKS") ? strdup(getenv("GANDER_TALKS")) : NULL;
    unsetenv("GANDER_TALKS");
    int program = -1, screen = open_screen(&program);
    if (screen < 0 || !start_qemu(argv + 2, program)) return 1;
    signal(SIGPIPE, SIG_IGN);
    for (;;) {
        int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
        if (connect(fd, (struct sockaddr *)&first, sizeof(first)) == 0) {
            add(fd, qemu, 0);
            break;
        }
        close(fd);
        if (has_ended()) { /* it said why */
            while (copy_screen(screen)) {
            }
            return 1;
        }
        usleep(5000);
    }
    while (has_processes() || screen >= 0) {
        static struct pollfd waiting[2 * MAX_PROCESSES + 3];
        waiting[0] = (struct pollfd){ 0, POLLIN, 0 };
        waiting[1] = (struct pollfd){ screen, POLLIN, 0 };
        for (int id = 0; id < count; id++) waiting[id + 2] = (struct pollfd){ processes[id].fd, POLLIN, 0 };
        /* After the processes, because poll looks at them in this order: when it sees what one said after a fork, it also sees the new one. */
        int watched = count;
        struct pollfd *arrivals = &waiting[watched + 2];
        arrivals[0] = (struct pollfd){ listener, POLLIN, 0 };
        for (int i = 0; i < coming_count; i++) arrivals[i + 1] = (struct pollfd){ coming[i].fd, POLLIN, 0 };
        if (answers) say_stopped(argv[1]);
        int ready = poll(waiting, watched + 3 + coming_count, answers ? LOOK : -1);
        if (ready == 0) look(answers);
        if (ready <= 0) continue;
        if (waiting[1].revents && !copy_screen(screen)) {
            close(screen);
            screen = -1;
        }
        /* First the new ones, so none is missing when the one that made it ends or starts another program. */
        if (arrivals[0].revents) {
            take_connection(listener);
            continue;
        }
        int new = 0;
        while (new < coming_count && !arrivals[new + 1].revents) new++;
        if (new < coming_count) {
            take_byte(new);
            continue;
        }
        if (waiting[0].revents) {
            struct { char kind; uint32_t id, size; } __attribute__((packed)) head;
            if (!read_all(0, &head, sizeof(head)) || head.size > MAX_DATA || !read_all(0, data, head.size)) break;
            if (head.id < (uint32_t)count && processes[head.id].fd >= 0) {
                if (head.kind == 'i') kill(processes[head.id].pid, SIGTRAP);
                else follow(&processes[head.id], 1, data, head.size), write_all(processes[head.id].fd, data, head.size);
            }
            continue;
        }
        for (int id = 0; id < watched; id++) {
            struct process *process = &processes[id];
            if (process->fd < 0) continue;
            if (!waiting[id + 2].revents) continue;
            ssize_t got = read(process->fd, data, sizeof(data));
            if (got > 0) {
                follow(process, 0, data, got);
                say('d', id, data, got);
                continue;
            }
            close(process->fd);
            process->fd = -1;
            int size = 0;
            /* A process that starts another program leaves the debugger too, and it does not end. */
            for (int i = 0; id == 0 && !has_ended() && i < 40; i++) usleep(5000);
            if (id == 0 && qemu_ended && WIFSIGNALED(qemu_status)) size = snprintf(data, sizeof(data), "%d", WTERMSIG(qemu_status));
            say('e', id, data, size);
        }
    }
    say_record();
    say_files(wanted);
    end_talks(talks);
    say_met(argv[1], met);
    return 0; /* the system ends all the others of the container */
}
