/*
 * talk <serve|send> <tcp|udp|any> <port> <status> <answer> <stopped> <file>...: talks with the program through the network of the container.
 *   serve: answers each connection to the port, and each packet, with the file. It returns when it listens, and goes on alone.
 *   send:  waits until the program has the port, sends the files, and writes what comes back to stdout: each piece has before it the
 *          number of the last file that went, from 0, and its size, with 4 bytes each. Each file goes after the answer to
 *          the one before, to the port that answered, or after some time without an answer. What comes after the last one also goes to `answer`.
 *          That time only counts while the program runs and has read what it got: a debugger can stop it for long, and the computer can be busy.
 *          SIGTERM says that the program ended: it still takes what came, and ends.
 * <stopped>: a file that is there while the debugger has the program stopped. relay.c makes it.
 * <status>: a file that says what happened. Empty: nobody came. `met tcp` or `met udp`: the program got the file. `both udp`: it got it
 * with UDP, and the port also listens with TCP. Anything else says why the file could not go.
 */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/errqueue.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

enum { MAX_CLIENTS = 1024, LOOK = 10, LOOKS_FOR_OTHER = 20, WAIT = 1000, QUIET = 50, UNREAD = 10000 };
enum { TCP = 1, UDP = 2 };

static const char *status_path, *stopped_path;
static char **paths; /* the files after the current one, and a NULL */
static char *file, buffer[1 << 16];
static size_t file_size;
static uint32_t file_number = -1;
static volatile sig_atomic_t has_ended;
static int waited, unread; /* how long, since the last thing that went or came */

static void say(const char *kind, const char *text)
{
    FILE *out = fopen(status_path, "w");
    if (!out) return;
    fprintf(out, "%s%s", kind, text);
    fclose(out);
}

static void end(int signal)
{
    (void)signal;
    has_ended = 1;
}

/* Like poll, and the only place where `end` can run, so nothing else stops in the middle. After it, there is no wait. */
static int wait_for(struct pollfd *one, int milliseconds)
{
    struct timespec limit = { 0, has_ended ? 0 : milliseconds * 1000000L };
    sigset_t none;
    sigemptyset(&none);
    return ppoll(one, 1, milliseconds < 0 && !has_ended ? NULL : &limit, &none);
}

/* Goes on with the next file. 0: there is none. */
static int next_file(void)
{
    const char *path = *paths;
    struct stat about;
    int fd = path ? open(path, O_RDONLY) : -1;
    if (fd < 0 || fstat(fd, &about) < 0) return 0;
    paths++;
    waited = unread = 0;
    file_number++;
    free(file);
    file = malloc(about.st_size + 1);
    file_size = 0;
    for (ssize_t got; file && (got = read(fd, file + file_size, about.st_size - file_size)) > 0;) file_size += got;
    close(fd);
    return file && file_size == (size_t)about.st_size;
}

static void write_all(int fd, const char *data, size_t size)
{
    for (ssize_t done; size > 0 && (done = write(fd, data, size)) > 0; data += done) size -= done;
}

/* Sends more of the file, without a wait. `sent`: how much the other side has. 0: it is gone. */
static int send_more(int fd, size_t *sent)
{
    ssize_t done = send(fd, file + *sent, file_size - *sent, MSG_DONTWAIT | MSG_NOSIGNAL);
    if (done < 0) return errno == EAGAIN || errno == EINTR;
    *sent += done;
    return 1;
}

static int serve(int kinds, int port)
{
    static struct pollfd all[MAX_CLIENTS + 2];
    static size_t sent[MAX_CLIENTS + 2];
    struct sockaddr_in at = { AF_INET, htons(port), { htonl(INADDR_LOOPBACK) } };
    int yes = 1, count = 2;
    for (int i = 0; i < 2; i++) {
        all[i] = (struct pollfd){ -1, POLLIN, 0 };
        if (!(kinds & (i == 0 ? TCP : UDP))) continue;
        all[i].fd = socket(AF_INET, i == 0 ? SOCK_STREAM : SOCK_DGRAM, 0);
        if (i == 0) setsockopt(all[i].fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
        if (bind(all[i].fd, (struct sockaddr *)&at, sizeof(at)) < 0 || (i == 0 && listen(all[i].fd, 128) < 0)) return 0;
    }
    if (fork() != 0) return 1;
    for (;;) {
        for (int i = 2; i < count; i++) all[i].events = POLLIN | (sent[i] < file_size ? POLLOUT : 0);
        if (poll(all, count, -1) < 0) continue;
        if (all[1].revents) {
            struct sockaddr_storage from;
            socklen_t size = sizeof(from);
            if (recvfrom(all[1].fd, buffer, sizeof(buffer), 0, (struct sockaddr *)&from, &size) >= 0) {
                if (sendto(all[1].fd, file, file_size, 0, (struct sockaddr *)&from, size) < 0) say("", strerror(errno));
                else say("met", " udp");
            }
        }
        for (int i = 2; i < count; i++) {
            if (!all[i].revents) continue;
            /* It keeps its side open until the program closes the connection, because some programs leave when the other side ends. */
            int is_there = !(all[i].revents & (POLLIN | POLLHUP | POLLERR)) || recv(all[i].fd, buffer, sizeof(buffer), MSG_DONTWAIT) > 0;
            if (is_there && sent[i] < file_size) is_there = send_more(all[i].fd, &sent[i]);
            if (is_there) continue;
            close(all[i].fd);
            all[i] = all[--count];
            sent[i] = sent[count];
            i--;
        }
        if (all[0].revents && count < MAX_CLIENTS + 2) {
            int fd = accept(all[0].fd, NULL, NULL);
            if (fd < 0) continue;
            say("met", " tcp");
            sent[count] = 0;
            all[count++] = (struct pollfd){ fd, 0, 0 };
        }
    }
}

/* Reads an address of /proc/net, which has each 4 bytes as a number. An address that means all of them is the one of this computer. */
static void read_address(const char *text, int port, struct sockaddr_storage *to)
{
    uint32_t parts[4] = { 0 };
    int is_any = 1, count = strlen(text) / 8;
    for (int i = 0; i < count; i++) {
        sscanf(text + i * 8, "%8x", &parts[i]);
        if (parts[i] != 0) is_any = 0;
    }
    memset(to, 0, sizeof(*to));
    if (is_any || count == 1) {
        struct sockaddr_in *at = (struct sockaddr_in *)to;
        *at = (struct sockaddr_in){ AF_INET, htons(port), { is_any ? htonl(INADDR_LOOPBACK) : parts[0] } };
    } else {
        struct sockaddr_in6 *at = (struct sockaddr_in6 *)to;
        at->sin6_family = AF_INET6;
        at->sin6_port = htons(port);
        memcpy(&at->sin6_addr, parts, sizeof(parts));
    }
}

/* Where the program has the port: a socket of TCP that listens (state 0A), or one of UDP without another side. 0: nowhere. */
static int find(int kinds, int port, struct sockaddr_storage *to)
{
    static const struct { const char *path; int kind; } tables[] = {
        { "/proc/net/tcp", TCP }, { "/proc/net/tcp6", TCP }, { "/proc/net/udp", UDP }, { "/proc/net/udp6", UDP },
    };
    for (int i = 0; i < 4; i++) {
        char line[512], address[33];
        unsigned own, other, state;
        FILE *table = kinds & tables[i].kind ? fopen(tables[i].path, "r") : NULL;
        if (!table) continue;
        while (fgets(line, sizeof(line), table)) {
            if (sscanf(line, " %*d: %32[0-9A-F]:%x %*[0-9A-F]:%x %x", address, &own, &other, &state) != 4) continue;
            if (own != (unsigned)port || other != 0 || (tables[i].kind == TCP && state != 0x0A)) continue;
            fclose(table);
            read_address(address, port, to);
            return tables[i].kind;
        }
        fclose(table);
    }
    return 0;
}

/* A socket of the program has something that it did not take yet. Also a connection, when it did not accept it. */
static int has_unread(int port)
{
    static const char *tables[] = { "/proc/net/tcp", "/proc/net/tcp6", "/proc/net/udp", "/proc/net/udp6" };
    for (int i = 0; i < 4; i++) {
        char line[512];
        unsigned own, size;
        int is_there = 0;
        FILE *table = fopen(tables[i], "r");
        if (!table) continue;
        while (!is_there && fgets(line, sizeof(line), table)) is_there = sscanf(line, " %*d: %*[0-9A-F]:%x %*[0-9A-F]:%*x %*x %*x:%x", &own, &size) == 2 && own == (unsigned)port && size > 0;
        fclose(table);
        if (is_there) return 1;
    }
    return 0;
}

/* Counts one more LOOK. 1: the program had `limit` to answer. One that never reads all of it does not wait forever for the next file. */
static int had_time(int port, int limit)
{
    if (access(stopped_path, F_OK) == 0) return 0;
    if (has_unread(port) && (unread += LOOK) < UNREAD) return 0;
    return (waited += LOOK) >= limit;
}

/* The same port in the other family, for a socket of IPv6 that does not take IPv4. */
static void use_ipv6(int port, struct sockaddr_storage *to)
{
    struct sockaddr_in6 *at = (struct sockaddr_in6 *)to;
    memset(to, 0, sizeof(*to));
    at->sin6_family = AF_INET6;
    at->sin6_port = htons(port);
    at->sin6_addr = in6addr_loopback;
}

static void write_answer(const char *data, size_t size, int answer)
{
    uint32_t head[2] = { file_number, size };
    write_all(1, (const char *)head, sizeof(head));
    write_all(1, data, size);
    if (!*paths) write_all(answer, data, size); /* it only answered to everything when it has all the files */
}

static void send_tcp(struct sockaddr_storage *to, int port, int answer)
{
    size_t sent = 0;
    int has_answer = 0, fd = socket(to->ss_family, SOCK_STREAM, 0);
    if (connect(fd, (struct sockaddr *)to, sizeof(*to)) < 0) {
        close(fd);
        use_ipv6(port, to);
        fd = socket(AF_INET6, SOCK_STREAM, 0);
        if (connect(fd, (struct sockaddr *)to, sizeof(struct sockaddr_in6)) < 0) return say("", strerror(errno));
    }
    say("met", " tcp");
    for (;;) {
        struct pollfd one = { fd, POLLIN | (sent < file_size ? POLLOUT : 0), 0 };
        int ready = wait_for(&one, sent < file_size || !*paths ? -1 : LOOK);
        if (ready < 0) continue;
        if (ready == 0) {
            if (has_ended) break;
            if (!had_time(port, has_answer ? QUIET : WAIT)) continue;
            if (!next_file()) break;
            sent = has_answer = 0;
            continue;
        }
        if (one.revents & (POLLIN | POLLHUP | POLLERR)) {
            ssize_t got = recv(fd, buffer, sizeof(buffer), MSG_DONTWAIT);
            if (got == 0 || (got < 0 && errno != EAGAIN && errno != EINTR)) break;
            if (got > 0) write_answer(buffer, got, answer), has_answer = 1, waited = 0;
        }
        if (one.revents & POLLOUT && !send_more(fd, &sent)) break;
    }
    write_all(answer, "\n", 1); /* the end of the connection is an answer too */
}

static int port_of(const struct sockaddr_storage *to)
{
    return ntohs(to->ss_family == AF_INET6 ? ((const struct sockaddr_in6 *)to)->sin6_port : ((const struct sockaddr_in *)to)->sin_port);
}

static int send_packet(int fd, const struct sockaddr_storage *to)
{
    return sendto(fd, file, file_size, 0, (const struct sockaddr *)to, to->ss_family == AF_INET6 ? sizeof(struct sockaddr_in6) : sizeof(struct sockaddr_in)) >= 0;
}

static void send_next(int fd, const struct sockaddr_storage *to)
{
    if (!next_file() || !send_packet(fd, to)) say("", strerror(errno));
}

static void send_udp(struct sockaddr_storage *to, int kinds, int port, int answer)
{
    int yes = 1, looks = 0, is_there = 0;
    socklen_t size;
    for (;;) {
        int is_ipv6 = to->ss_family == AF_INET6;
        int fd = socket(to->ss_family, SOCK_DGRAM, 0);
        /* With it, the system says that nobody has the port. The socket has no other side, because the answer can come from another port. */
        setsockopt(fd, is_ipv6 ? IPPROTO_IPV6 : IPPROTO_IP, is_ipv6 ? IPV6_RECVERR : IP_RECVERR, &yes, sizeof(yes));
        if (!send_packet(fd, to)) return say("", strerror(errno));
        say("met", " udp");
        for (;;) {
            struct sockaddr_storage other;
            struct pollfd one = { fd, POLLIN, 0 };
            int ready = wait_for(&one, *paths || (looks < LOOKS_FOR_OTHER && kinds & TCP) ? LOOK : -1);
            if (ready < 0) continue;
            if (ready == 0) {
                if (has_ended) return;
                if (*paths && had_time(port_of(to), WAIT)) send_next(fd, to);
                if (looks++ < LOOKS_FOR_OTHER && kinds & TCP && find(TCP, port, &other) == TCP) {
                    say("both", " udp");
                    looks = LOOKS_FOR_OTHER;
                }
                continue;
            }
            size = sizeof(*to);
            ssize_t got = recvfrom(fd, buffer, sizeof(buffer), 0, (struct sockaddr *)&other, &size);
            if (got >= 0) {
                write_answer(buffer, got, answer);
                is_there = 1;
                *to = other; /* a server can go on at another port */
                if (*paths) send_next(fd, to);
            } else if (is_there) recv(fd, buffer, sizeof(buffer), MSG_ERRQUEUE | MSG_DONTWAIT); /* the server closed the port that answered */
            else if (errno == ECONNREFUSED && !is_ipv6) break;
            else if (errno == ECONNREFUSED) return say("", strerror(errno));
        }
        close(fd);
        use_ipv6(port, to);
    }
}

int main(int argc, char **argv)
{
    struct sockaddr_storage to;
    if (argc < 8) return 1;
    stopped_path = argv[6];
    paths = argv + 7;
    if (!next_file()) return 1;
    int kinds = strcmp(argv[2], "tcp") == 0 ? TCP : strcmp(argv[2], "udp") == 0 ? UDP : TCP | UDP, port = atoi(argv[3]), found;
    status_path = argv[4];
    say("", "");
    signal(SIGPIPE, SIG_IGN);
    if (strcmp(argv[1], "serve") == 0) return serve(kinds, port) ? 0 : 1;
    int answer = open(argv[5], O_WRONLY | O_CREAT | O_TRUNC, 0600);
    while (!(found = find(kinds, port, &to))) usleep(LOOK * 1000);
    sigset_t ending;
    sigemptyset(&ending);
    sigaddset(&ending, SIGTERM);
    sigprocmask(SIG_BLOCK, &ending, NULL);
    signal(SIGTERM, end);
    if (found == TCP) {
        send_tcp(&to, port, answer);
    } else {
        send_udp(&to, kinds, port, answer);
    }
    return 0;
}
