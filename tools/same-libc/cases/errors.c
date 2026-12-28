#include "cases.h"
#include <err.h>
#include <error.h>
#include <getopt.h>
#include <netdb.h>
#include <signal.h>
TEST(strerror) { for (int i = -2; i < 140; i++) { printf("%d ", i); show(strerror(i)); puts(""); } show(strerror(99999)); }
TEST(strerror_r) { for (int i = -1; i < 140; i += 7) { char to[60] = "zz"; char *is = strerror_r(i, to, 60); show(is); extern int __xpg_strerror_r(int, char *, size_t); int no = __xpg_strerror_r(i, to, 60); printf("%d ", no); show(to); no = __xpg_strerror_r(i, to, 5); printf("%d ", no); show(to); puts(""); } }
TEST(strerror_l) { show(strerror_l(0, newlocale(LC_ALL_MASK, "C", 0))); show(strerror_l(2, newlocale(LC_ALL_MASK, "C", 0))); }
TEST(strerrorname_np) { for (int i = -1; i < 136; i++) { show(strerrorname_np(i)); show(strerrordesc_np(i)); puts(""); } }
TEST(strsignal) { for (int i = -1; i < 67; i++) { printf("%d ", i); show(strsignal(i)); puts(""); } }
TEST(sigdescr_np) { for (int i = -1; i < 67; i++) { show(sigdescr_np(i)); show(sigabbrev_np(i)); puts(""); } }
TEST(psignal) { psignal(SIGSEGV, "x"); psignal(SIGINT, ""); psignal(SIGINT, 0); psignal(99, "y"); }
TEST(gai_strerror) { for (int i = -106; i < 3; i++) { printf("%d ", i); show(gai_strerror(i)); puts(""); } }
TEST(hstrerror) { for (int i = -2; i < 7; i++) { show(hstrerror(i)); puts(""); } h_errno = 1; herror("x"); herror(0); }
TEST(warn) { errno = ENOENT; warn("a %d", 5); warn(0); warnx("b %s", "c"); warnx(0); }
TEST(error) { error(0, 0, "a %d", 5); error(0, ENOENT, "b"); error_at_line(0, 0, "file", 12, "c"); error_at_line(0, 2, 0, 12, "d"); printf("%u\n", error_message_count); }
static void options(const char *const words[], const char *shorts, int kind) {
	static int flag; static const struct option longs[] = {{"help", 0, 0, 'h'}, {"file", 1, 0, 'f'}, {"level", 2, 0, 'l'}, {"flag", 0, &flag, 7}, {"filter", 0, 0, 'F'}, {0}};
	char *copy[12]; int count = 0; for (; words[count]; count++) copy[count] = (char *)words[count]; copy[count] = 0;
	optind = 0; int c, index = -1;
	while ((c = kind == 0 ? getopt(count, copy, shorts) : kind == 1 ? getopt_long(count, copy, shorts, longs, &index) : getopt_long_only(count, copy, shorts, longs, &index)) != -1) { printf("%d(%c) ", c, c > 31 ? c : '.'); show(optarg); printf(" %d %d %d\n", optind, optopt, index); fflush(stdout); index = -1; }
	printf("end %d %d:", optind, flag); for (int i = 0; i < count; i++) printf(" %s", copy[i]); puts(""); fflush(stdout);
}
static const char *const LINES[][8] = {{"prog", "-a", "-b", "x", "rest"}, {"prog", "x", "-a", "y", "-bz"}, {"prog", "-ab", "x", "--", "-c"}, {"prog", "-c"}, {"prog", "-b"}, {"prog", "--help", "--file=x", "--level", "--level=3", "--flag"}, {"prog", "--file"}, {"prog", "--fil"}, {"prog", "--he"}, {"prog", "--nothing"}, {"prog", "--help=5"}, {"prog", "-help"}, {"prog", "-"}, {"prog", "-file", "x", "y"}, {"prog", "--"}, {"prog"}, {"prog", "-f", "x"}};
TEST(getopt) { EACH(i, LINES) { options(LINES[i], "ab:o::", 0); options(LINES[i], "+ab:", 0); options(LINES[i], "-ab:", 0); options(LINES[i], ":ab:", 0); } }
TEST(getopt_long) { EACH(i, LINES) { options(LINES[i], "ab:hf:", 1); options(LINES[i], ":ab:", 1); } }
TEST(getopt_long_only) { EACH(i, LINES) options(LINES[i], "ab:", 2); }
TEST(getsubopt) { char text[] = "ro,size=5,,other=x,name", *at = text, *value; char *const names[] = {"ro", "size", "name", 0}; while (*at) { int n = getsubopt(&at, names, &value); printf("%d ", n); show(value); puts(""); } }
