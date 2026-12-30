/* Moves data that is in several pieces of memory, with each system call that can. */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <unistd.h>

int main(void) {
  char first[3], second[200];
  struct iovec out[] = { { "GET ", 4 }, { "/index\n", 7 } };
  struct iovec in[] = { { first, sizeof(first) }, { second, sizeof(second) }, { second, sizeof(second) } };
  struct msghdr send = { .msg_iov = out, .msg_iovlen = 2 }, receive = { .msg_iov = in, .msg_iovlen = 3 };
  int ends[2];
  if (pipe(ends) != 0) return 1;
  writev(ends[1], out, 2);
  readv(ends[0], in, 3);
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, ends) != 0) return 1;
  sendmsg(ends[0], &send, MSG_NOSIGNAL);
  recvmsg(ends[1], &receive, 0);
  recvmsg(ends[1], &receive, MSG_DONTWAIT); /* there is nothing more */
  /* Two messages in one call. Each one that comes has its own bytes. */
  if (socketpair(AF_UNIX, SOCK_DGRAM, 0, ends) != 0) return 1;
  char other[20];
  struct iovec last = { "bye", 3 }, more = { other, sizeof(other) };
  struct mmsghdr both[] = { { .msg_hdr = send }, { .msg_hdr = { .msg_iov = &last, .msg_iovlen = 1 } } };
  struct mmsghdr come[] = { { .msg_hdr = receive }, { .msg_hdr = { .msg_iov = &more, .msg_iovlen = 1 } }, { .msg_hdr = receive } };
  sendmmsg(ends[0], both, 2, 0);
  recvmmsg(ends[1], come, 3, MSG_DONTWAIT, 0);
  /* With UDP, the message has the address of who gets it. */
  struct sockaddr_in at = { .sin_family = AF_INET, .sin_port = htons(9), .sin_addr = { htonl(INADDR_LOOPBACK) } };
  send.msg_name = &at;
  send.msg_namelen = sizeof(at);
  sendmsg(socket(AF_INET, SOCK_DGRAM, 0), &send, 0);
  sendmsg(ends[0], (void *)8, 0);
  return 0;
}
