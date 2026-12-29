/*
 * The first process of the machine that runs QEMU on a Mac. It connects to machine.swift through vsock, puts the files in the places that
 * Docker would, and runs start.sh there, with its own processes and without capabilities.
 *   port 1: control. The Mac sends the size of the plan and the plan, and then a byte for each signal. The answer is one byte: how it ended.
 *   port 2: stdin    port 3: stdout    port 4: stderr. When the Mac ends one direction of a connection, what still comes in the
 *           other one is lost, so stdin and stdout cannot share one.
 * The plan has words with a zero after each one:
 *   <user> <group> <processes> <folder> <capabilities> <shares> [place of each share] <variables> [A=1] [words of start.sh]
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <limits.h>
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
#include <sys/reboot.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/sysmacros.h>
#include <sys/wait.h>
#include <unistd.h>

#define NEW "/mnt"

static int control = -1, is_first = 1;

/* Without a connection there is no stderr yet. If the first process ended, Linux would start again and again. */
static void need(int result, const char *what)
{
    if (result >= 0) return;
    dprintf(2, "the machine cannot start: %s: %s\n", what, strerror(errno));
    if (!is_first) _exit(125);
    unsigned char code = 125;
    for (int fd = 0; fd < 3; fd++) close(fd);
    if (control >= 0 && write(control, &code, 1) == 1) sleep(5); /* the Mac ends the machine when it has read all */
    reboot(RB_POWER_OFF);
}

/* The number of this side is the same, and under 1024. Only root can have it, and not the one of `--root`, so the Mac knows who it is. */
static int dial(unsigned port)
{
    struct sockaddr_vm from = { .svm_family = AF_VSOCK, .svm_cid = VMADDR_CID_ANY, .svm_port = port };
    struct sockaddr_vm to = { .svm_family = AF_VSOCK, .svm_cid = VMADDR_CID_HOST, .svm_port = port };
    int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);
    need(fd, "vsock");
    need(bind(fd, (struct sockaddr *)&from, sizeof(from)), "bind");
    need(connect(fd, (struct sockaddr *)&to, sizeof(to)), "connect");
    return fd;
}

/* Not MSG_WAITALL, which takes no more than the buffer of the connection. */
static void read_control(void *to, size_t size)
{
    for (size_t done = 0; done < size;) {
        ssize_t got = read(control, (char *)to + done, size - done);
        errno = got == 0 ? EPIPE : errno;
        need(got > 0 ? 0 : -1, "plan");
        done += got;
    }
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
    char copy[PATH_MAX];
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

/* Each one alone, so that a program of root can put its own files next to them. */
static void fill_etc(void)
{
    DIR *all = opendir("/etc");
    need(all ? 0 : -1, "/etc");
    for (struct dirent *each; (each = readdir(all));) {
        char from[PATH_MAX], to[PATH_MAX], target[PATH_MAX] = "";
        if (each->d_name[0] == '.') continue;
        snprintf(from, sizeof(from), "/etc/%s", each->d_name);
        snprintf(to, sizeof(to), NEW "/etc/%s", each->d_name);
        if (each->d_type == DT_LNK) {
            need(readlink(from, target, sizeof(target) - 1), from);
            need(symlink(target, to), to);
            continue;
        }
        if (each->d_type == DT_DIR) need(mkdir(to, 0755), to);
        else close(open(to, O_CREAT | O_WRONLY, 0644));
        bind_read_only(from, to);
    }
    closedir(all);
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
    fill_etc();
    need(symlink("/run", "var/run"), "var/run");
    need(symlink("/run/lock", "var/lock"), "var/lock");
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

static uint64_t capabilities_of(const char *names)
{
    static const struct { const char *name; int bit; } known[] = {
        { "CHOWN", CAP_CHOWN }, { "DAC_OVERRIDE", CAP_DAC_OVERRIDE }, { "FOWNER", CAP_FOWNER }, { "KILL", CAP_KILL },
        { "SETGID", CAP_SETGID }, { "SETUID", CAP_SETUID }, { "SYS_CHROOT", CAP_SYS_CHROOT },
    };
    uint64_t all = 0;
    char copy[1024];
    snprintf(copy, sizeof(copy), "%s", names);
    for (char *name = strtok(copy, ","); name; name = strtok(NULL, ",")) {
        size_t i = 0;
        while (i < sizeof(known) / sizeof(*known) && strcmp(known[i].name, name) != 0) i++;
        errno = EINVAL;
        need(i < sizeof(known) / sizeof(*known) ? 0 : -1, name);
        all |= 1ULL << known[i].bit;
    }
    return all;
}

/* It is the first process of its own system, which has nothing of the machine but what this puts there. */
static void run(char *plan, char *end)
{
    at = plan;
    uid_t user = atoi(word());
    gid_t group = atoi(word());
    /* Not a limit of the user, because the system does not count the processes of root for it. */
    need(mount("cgroup", "/limits", "cgroup2", 0, NULL), "cgroup");
    put("/limits/cgroup.subtree_control", "+pids");
    need(mkdir("/limits/program", 0755), "cgroup");
    put("/limits/program/pids.max", word());
    put("/limits/program/cgroup.procs", "0");
    /* What systemd gives. The kernel alone gives 4096 at most, and a server that asks for more would end. */
    struct rlimit files = { 1024, 524288 };
    need(setrlimit(RLIMIT_NOFILE, &files), "limit of files");
    const char *folder = word();
    uint64_t keep = capabilities_of(word());
    sethostname("gander", 6);
    make_root();
    int shares = atoi(word());
    need(mount("shares", "/shares", "virtiofs", MS_RDONLY | MS_NOSUID | MS_NODEV, NULL), "the folders of the Mac");
    for (int i = 0; i < shares; i++) {
        char from[32], to[PATH_MAX];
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
    size_t count = 2;
    for (char *each = at; each < end; each += strlen(each) + 1) count++;
    char **words = calloc(count + 1, sizeof(*words));
    words[0] = "sh";
    words[1] = "/start.sh";
    for (size_t i = 2; i < count; i++) words[i] = word();

    need(mount("proc", NEW "/proc", "proc", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL), "proc");
    bind_read_only(NEW "/proc/sys", NEW "/proc/sys");
    need(mount("devpts", NEW "/dev/pts", "devpts", MS_NOSUID | MS_NOEXEC, "newinstance,ptmxmode=0666,mode=0620"), "devpts");
    if (user != 0) need(mount(NULL, NEW, NULL, MS_REMOUNT | MS_RDONLY | MS_NOSUID | MS_NODEV, NULL), "read-only root");
    need(chdir(NEW), NEW);
    need(mount(NEW, "/", NULL, MS_MOVE, NULL), "root");
    need(chroot("."), "chroot");
    need(chdir(folder), folder);
    need(setsid(), "setsid");
    drop(keep, user, group);
    execv("/bin/sh", words);
    need(-1, "/bin/sh");
}

int main(void)
{
    /* Without a console, the first three are not open, and a connection would take their numbers. */
    while (open("/dev/null", O_RDWR) < 2);
    int size = 0;
    control = dial(1);
    for (int fd = 0; fd < 3; fd++) {
        int connection = dial(2 + fd);
        need(dup2(connection, fd), "dup2");
        close(connection);
    }
    read_control(&size, sizeof(size));
    char *plan = calloc(1, size + 1);
    read_control(plan, size);
    need(mount("proc", "/proc", "proc", 0, NULL), "proc");
    put("/proc/sys/net/ipv4/ip_unprivileged_port_start", "0");
    struct ifreq loopback = { .ifr_name = "lo", .ifr_flags = IFF_UP | IFF_RUNNING };
    int any = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    need(ioctl(any, SIOCSIFFLAGS, &loopback), "lo");

    pid_t pid = syscall(SYS_clone, CLONE_NEWPID | CLONE_NEWNS | CLONE_NEWIPC | CLONE_NEWUTS | SIGCHLD, 0, 0, 0, 0);
    need(pid, "clone");
    if (pid == 0) {
        is_first = 0;
        run(plan, plan + size);
    }
    /* The Mac reads until the last one that has these ones open ends. */
    for (int fd = 0; fd < 3; fd++) close(fd);
    struct pollfd wait_for[2] = { { control, POLLIN, 0 }, { syscall(SYS_pidfd_open, pid, 0), POLLIN, 0 } };
    while (!wait_for[1].revents) {
        poll(wait_for, 2, -1);
        unsigned char number;
        if (!wait_for[0].revents) continue;
        if (read(control, &number, 1) == 1) kill(pid, number);
        else wait_for[0].fd = -1;
    }
    int status = 0;
    waitpid(pid, &status, 0);
    unsigned char code = WIFSIGNALED(status) ? 128 + WTERMSIG(status) : WEXITSTATUS(status);
    write(control, &code, 1);
    for (;;) pause(); /* the Mac ends the machine */
}
