/*
 * The first process of the virtual machine. It connects to the Mac through vsock, puts the files in the places that Docker
 * would, and runs /start.sh there, with its own processes and without capabilities.
 *   port 1: control. The Mac sends the size and the text of the plan, one word after another with a zero at the end, and then a
 *           byte for each signal. The answer is one byte: how it ended.
 *   port 2: stdin    port 3: stdout    port 4: stderr. When the Mac ends only one direction of a connection, what is still
 *           on its way in the other one is lost, so stdin and stdout cannot share one.
 * The plan: <user> <group> <processes> <folder> <capabilities, as a number> <shares> [target of each share] <variables> [variables] [words]
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <linux/capability.h>
#include <linux/vm_sockets.h>
#include <net/if.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/sysmacros.h>
#include <sys/wait.h>
#include <unistd.h>

#define NEW "/mnt"

static void need(int result, const char *what)
{
    if (result >= 0) return;
    dprintf(2, "init: %s: %s\n", what, strerror(errno));
    for (;;) pause();
}

static int dial(unsigned port)
{
    struct sockaddr_vm to = { .svm_family = AF_VSOCK, .svm_cid = VMADDR_CID_HOST, .svm_port = port };
    int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
    need(fd, "vsock");
    need(connect(fd, (struct sockaddr *)&to, sizeof(to)), "connect");
    return fd;
}

static void put(const char *path, const char *text)
{
    int fd = open(path, O_WRONLY | O_CLOEXEC);
    need(fd, path);
    need(write(fd, text, strlen(text)), path);
    close(fd);
}

static void make_folders(const char *path)
{
    char copy[4096];
    snprintf(copy, sizeof(copy), "%s", path);
    for (char *at = copy + 1; (at = strchr(at, '/')); *at++ = '/') { *at = 0; mkdir(copy, 0755); }
    mkdir(copy, 0755);
}

static void bind_read_only(const char *from, const char *to)
{
    need(mount(from, to, NULL, MS_BIND, NULL), to);
    need(mount(NULL, to, NULL, MS_BIND | MS_REMOUNT | MS_RDONLY | MS_NOSUID | MS_NODEV, NULL), to);
}

static void make_device(const char *path, int major, int minor)
{
    need(mknod(path, S_IFCHR | 0666, makedev(major, minor)), path);
}

static void make_root(void)
{
    static const char *empty[] = { "dev", "etc", "given", "home", "mnt", "opt", "proc", "root", "run", "run/lock", "srv", "sys", "tmp", "usr", "var", "var/cache", "var/lib", "var/log", "var/spool", "var/tmp" };
    static const char *links[] = { "bin", "lib", "lib64", "sbin" };
    umask(0); /* or the devices would only be for root */
    need(mount("tmpfs", NEW, "tmpfs", MS_NOSUID | MS_NODEV, "mode=755"), "root");
    need(chdir(NEW), "chdir");
    for (size_t i = 0; i < sizeof(empty) / sizeof(*empty); i++) need(mkdir(empty[i], 0755), empty[i]);
    bind_read_only("/usr", NEW "/usr");
    bind_read_only("/etc", NEW "/etc");
    for (size_t i = 0; i < sizeof(links) / sizeof(*links); i++) {
        char target[32];
        snprintf(target, sizeof(target), "usr/%s", links[i]);
        if (access(target, F_OK) == 0) need(symlink(target, links[i]), links[i]);
    }
    close(open("start.sh", O_CREAT | O_WRONLY, 0755));
    bind_read_only("/start.sh", NEW "/start.sh");
    need(mount("tmpfs", "tmp", "tmpfs", MS_NOSUID | MS_NODEV, "mode=1777"), "tmp");
    need(mount("tmpfs", "var/tmp", "tmpfs", MS_NOSUID | MS_NODEV, "mode=1777"), "var/tmp");
    need(mount("tmpfs", "run/lock", "tmpfs", MS_NOSUID | MS_NODEV, "mode=1777"), "run/lock");
    need(mount("tmpfs", "dev", "tmpfs", MS_NOSUID, "mode=755"), "dev");
    make_device("dev/null", 1, 3);
    make_device("dev/zero", 1, 5);
    make_device("dev/full", 1, 7);
    make_device("dev/random", 1, 8);
    make_device("dev/urandom", 1, 9);
    make_device("dev/tty", 5, 0);
    mkdir("dev/pts", 0755);
    mkdir("dev/shm", 01777);
    need(symlink("pts/ptmx", "dev/ptmx"), "ptmx");
    need(symlink("/proc/self/fd", "dev/fd"), "fd");
    need(symlink("/proc/self/fd/0", "dev/stdin"), "stdin");
    need(symlink("/proc/self/fd/1", "dev/stdout"), "stdout");
    need(symlink("/proc/self/fd/2", "dev/stderr"), "stderr");
    need(mount("tmpfs", "dev/shm", "tmpfs", MS_NOSUID | MS_NODEV, "mode=1777"), "shm");
}

static char *at; /* the next word of the plan */
static char *word(void) { char *this = at; at += strlen(at) + 1; return this; }

static void drop(uint64_t keep, uid_t user, gid_t group)
{
    for (int each = 0; prctl(PR_CAPBSET_READ, each) >= 0; each++) if (!(keep >> each & 1)) need(prctl(PR_CAPBSET_DROP, each), "bounding set");
    need(setgroups(0, NULL), "setgroups");
    need(setresgid(group, group, group), "setgid");
    need(setresuid(user, user, user), "setuid");
    if (user == 0) {
        struct __user_cap_header_struct head = { _LINUX_CAPABILITY_VERSION_3, 0 };
        struct __user_cap_data_struct data[2] = { { keep, keep, 0 }, { keep >> 32, keep >> 32, 0 } };
        need(syscall(SYS_capset, &head, data), "capset");
    }
    need(prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0), "no_new_privs");
}

int main(void)
{
    int control = dial(1), size = 0;
    int in = dial(2), out = dial(3), err = dial(4);
    dup3(err, 2, 0);
    need(recv(control, &size, sizeof(size), MSG_WAITALL), "plan");
    char *plan = malloc(size + 1);
    need(recv(control, plan, size, MSG_WAITALL), "plan");
    char *end = plan + size;
    *end = 0;
    at = plan;
    need(mount("proc", "/proc", "proc", 0, NULL), "proc");
    put("/proc/sys/net/ipv4/ip_unprivileged_port_start", "0");
    put("/proc/sys/kernel/core_pattern", "core");
    struct ifreq loopback = { .ifr_name = "lo", .ifr_flags = IFF_UP | IFF_RUNNING };
    int any = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    need(ioctl(any, SIOCSIFFLAGS, &loopback), "lo");

    uid_t user = atoi(word());
    gid_t group = atoi(word());
    struct rlimit processes;
    processes.rlim_cur = processes.rlim_max = atoi(word());
    char *folder = word();
    uint64_t keep = strtoull(word(), NULL, 0);
    make_root();
    int shares = atoi(word());
    if (shares > 0) need(mount("shares", "/shares", "virtiofs", MS_RDONLY | MS_NOSUID | MS_NODEV, NULL), "virtiofs");
    for (int i = 0; i < shares; i++) {
        char from[32], to[4096];
        snprintf(from, sizeof(from), "/shares/%d", i);
        snprintf(to, sizeof(to), NEW "%s", word());
        make_folders(to);
        bind_read_only(from, to);
    }
    umask(022);
    int variables = atoi(word());
    clearenv();
    setenv("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", 1);
    setenv("HOME", user == 0 ? "/root" : "/", 1);
    setenv("HOSTNAME", "gander", 1);
    while (variables-- > 0) putenv(word());
    char *words[1024] = { "/bin/sh", "/start.sh" };
    for (int i = 2; at < end && i < 1023; i++) words[i] = word();

    sigset_t child;
    sigemptyset(&child);
    sigaddset(&child, SIGCHLD);
    pid_t pid = syscall(SYS_clone, CLONE_NEWPID | CLONE_NEWNS | CLONE_NEWIPC | CLONE_NEWUTS | SIGCHLD, 0, 0, 0, 0);
    need(pid, "clone");
    if (pid == 0) {
        sethostname("gander", 6);
        need(mount("proc", NEW "/proc", "proc", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL), "proc");
        bind_read_only(NEW "/proc/sys", NEW "/proc/sys");
        need(mount("devpts", NEW "/dev/pts", "devpts", MS_NOSUID | MS_NOEXEC, "newinstance,ptmxmode=0666,mode=0620"), "devpts");
        if (user != 0) need(mount(NULL, NEW, NULL, MS_REMOUNT | MS_RDONLY | MS_NOSUID | MS_NODEV, NULL), "read-only root");
        need(chdir(NEW), "chdir");
        need(mount(NEW, "/", NULL, MS_MOVE, NULL), "move");
        need(chroot("."), "chroot");
        setsid();
        dup2(in, 0);
        dup2(out, 1);
        need(setrlimit(RLIMIT_NPROC, &processes), "nproc");
        drop(keep, user, group);
        need(chdir(folder), folder);
        execv(words[0], words);
        need(-1, "start.sh");
    }
    close(in);
    close(out);
    int status = 0;
    struct pollfd wait_for = { control, POLLIN, 0 };
    /* The Mac ends the machine when it has the answer, so there is no need to be quick here, only to see the signals. */
    int pidfd = syscall(SYS_pidfd_open, pid, 0);
    struct pollfd both[2] = { wait_for, { pidfd, POLLIN, 0 } };
    for (;;) {
        poll(both, 2, -1);
        unsigned char signal_number;
        if (both[0].revents && read(control, &signal_number, 1) == 1) kill(pid, signal_number);
        else if (both[0].revents) both[0].fd = -1;
        if (both[1].revents) break;
    }
    waitpid(pid, &status, 0);
    unsigned char code = WIFSIGNALED(status) ? 128 + WTERMSIG(status) : WEXITSTATUS(status);
    close(err);
    close(2);
    write(control, &code, 1);
    for (;;) pause();
}
