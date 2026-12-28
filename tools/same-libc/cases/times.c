#include "cases.h"
#include <langinfo.h>
#include <time.h>
static const time_t WHEN[] = {0, 1, -1, 86399, 951782400, 951868800, 1000000000, 1234567890, 1709164800, 1735689599, 2147483647, 2147483648, -2208988800, 253402300800, 32503680000};
static void show_time(const struct tm *t) { if (!t) { puts("(null)"); return; } printf("%d-%d-%d %d:%d:%d w%d y%d d%d %ld %s\n", t->tm_year, t->tm_mon, t->tm_mday, t->tm_hour, t->tm_min, t->tm_sec, t->tm_wday, t->tm_yday, t->tm_isdst, t->tm_gmtoff, t->tm_zone ? t->tm_zone : "-"); }
TEST(gmtime) { EACH(i, WHEN) show_time(gmtime(&WHEN[i])); show_time(gmtime(&(time_t){LONG_MAX})); printf("%s\n", strerrorname_np(errno)); }
static const char *const ZONES[] = {0, "UTC", "UTC0", "GMT", "EST5EDT", "EST5EDT,M3.2.0,M11.1.0", "ART3", "<-03>3", "CET-1CEST,M3.5.0/2,M10.5.0/3", "IST-5:30", ":UTC", "ABC-25", "AEST-10AEDT,M10.1.0,M4.1.0/3", "XXX4YYY,J60,J300", "XXX4YYY,59/1,299"};
static void show_zone(const char *zone) {
	if (zone) setenv("TZ", zone, 1); else unsetenv("TZ");
	tzset();
	printf("%s: %s %s %ld %d\n", zone ? zone : "-", tzname[0], tzname[1], timezone, daylight != 0);
	if (!zone || strcmp(zone, "EST5EDT")) EACH(i, WHEN) show_time(localtime(&WHEN[i]));
}
TEST(localtime) { EACH(z, ZONES) show_zone(ZONES[z]); }
/* These need the files of the system. */
TEST(localtime_files) { show_zone(""); show_zone("nothing"); show_zone("X"); }
TEST(mktime) { static const struct tm times[] = {{.tm_year = 100, .tm_mday = 1}, {.tm_year = 124, .tm_mon = 1, .tm_mday = 30}, {.tm_year = 124, .tm_mon = 14, .tm_mday = -5, .tm_hour = 50, .tm_min = -100, .tm_sec = 4000}, {.tm_year = 70, .tm_mday = 1}, {.tm_year = 69, .tm_mon = 11, .tm_mday = 31, .tm_hour = 23, .tm_min = 59, .tm_sec = 59}, {.tm_year = 124, .tm_mon = 2, .tm_mday = 10, .tm_hour = 2, .tm_min = 30, .tm_isdst = -1}, {.tm_year = 124, .tm_mon = 10, .tm_mday = 3, .tm_hour = 1, .tm_min = 30, .tm_isdst = -1}, {.tm_year = 124, .tm_mon = 6, .tm_mday = 4, .tm_hour = 1, .tm_isdst = 1}, {.tm_year = 124, .tm_mon = 6, .tm_mday = 4, .tm_hour = 1, .tm_isdst = 0}, {.tm_year = 2147483647, .tm_mon = 12}}; for (int z = 0; z < 2; z++) { setenv("TZ", z ? "EST5EDT,M3.2.0,M11.1.0" : "UTC0", 1); tzset(); EACH(i, times) { struct tm t = times[i]; errno = 0; printf("%ld %s ", (long)mktime(&t), errno ? strerrorname_np(errno) : "-"); if (i < 9) show_time(&t); t = times[i]; printf("%ld\n", (long)timegm(&t)); } } }
TEST(strftime) {
	IN_BOTH for (char c = 'A'; c <= 'z'; c++) for (int flag = 0; flag < 9; flag++) EACH(i, WHEN) {
		if (i % 4 != 1 && flag) continue;
		static const char *const flags[] = {"", "E", "O", "_", "-", "0", "^", "#", "10"};
		char format[8], to[120] = "zz"; snprintf(format, sizeof format, "%%%s%c", flags[flag], c);
		struct tm t = *gmtime(&WHEN[i]); size_t n = strftime(to, sizeof to, format, &t); printf("%s %zu %zu ", format, i, n); show(n ? to : ""); puts("");
	}
	char to[10] = "zz"; struct tm t = *gmtime(&WHEN[6]); printf("%zu %zu %zu ", strftime(to, 4, "%Y", &t), strftime(to, 5, "%Y", &t), strftime(to, 10, "%", &t)); puts(to);
	printf("%zu %s ", strftime(to, 10, "%%%n%t", &t), to); t.tm_mon = 13; t.tm_wday = 9; printf("%zu %s\n", strftime(to, 10, "%a%b", &t), to);
}
TEST(wcsftime) { wchar_t to[80]; struct tm t = *gmtime(&WHEN[6]); printf("%zu ", wcsftime(to, 80, L"%Y-%m-%d %A %B %c", &t)); show_wide(to); }
TEST(asctime) { EACH(i, WHEN) { struct tm t = *gmtime(&WHEN[i]); printf("%s", asctime(&t)); printf("%s", ctime(&WHEN[i])); } struct tm t = {.tm_mon = 15, .tm_wday = 8, .tm_mday = 5}; char *odd = asctime(&t); printf("%s", odd ? odd : "(null)\n"); }
TEST(strptime) {
	static const char *const pairs[][2] = {{"2024-03-10", "%Y-%m-%d"}, {"2024-03-10 12:30:45", "%Y-%m-%d %H:%M:%S"}, {"10/Mar/2024:12:30:45 -0300", "%d/%b/%Y:%H:%M:%S %z"}, {"Sunday, 10 March 2024", "%A, %d %B %Y"}, {"sun mar 3", "%a %b %d"}, {"12:30:45 PM", "%I:%M:%S %p"}, {"12 AM", "%I %p"}, {"24", "%y"}, {"70", "%y"}, {"20 24", "%C %y"}, {"070 2024", "%j %Y"}, {"1234567890", "%s"}, {"03/10/24", "%D"}, {"12:30", "%R"}, {"12:30:45", "%T"}, {"99", "%m"}, {"32", "%d"}, {"  5", "%e"}, {"abc", "%Y"}, {"", "%Y"}, {"2024", "%Y%n"}, {"a%b", "a%%b"}, {"UTC 5", "%Z %d"}, {"+05:30", "%z"}, {"Z", "%z"}, {"3 2024-03-10", "%u %F"}, {"10 0 2024", "%U %w %Y"}, {"10 1 2024", "%W %w %Y"}, {"60", "%S"}, {"61", "%S"}, {"62", "%S"}, {"12:30:45 pm", "%r"}, {"Sun Mar 10 12:30:45 2024", "%c"}, {"03/10/24", "%x"}, {"12:30:45", "%X"}, {"5", "%Ed"}, {"-5", "%d"}, {"+2024", "%Y"}, {"12024", "%Y"}, {"2024 10", "%G %V"}, {"x", "%Q"}};
	EACH(i, pairs) { struct tm t = {0}; char *end = strptime(pairs[i][0], pairs[i][1], &t); printf("%s %s %ld ", pairs[i][0], pairs[i][1], end ? end - pairs[i][0] : -1L); if (end) show_time(&t); else puts(""); }
}
TEST(difftime) { printf("%f %f\n", difftime(5, 10), difftime(LONG_MAX, 0)); }
TEST(nl_langinfo) { IN_BOTH { static const nl_item items[] = {CODESET, RADIXCHAR, THOUSEP, YESEXPR, NOEXPR, YESSTR, NOSTR, CRNCYSTR, D_T_FMT, D_FMT, T_FMT, T_FMT_AMPM, AM_STR, PM_STR, DAY_1, DAY_7, ABDAY_1, MON_1, MON_12, ABMON_5, ERA, ERA_D_FMT, ALT_DIGITS, ERA_D_T_FMT, ERA_T_FMT}; EACH(i, items) { show(nl_langinfo(items[i])); puts(""); } show(nl_langinfo(-1)); show(nl_langinfo(0x99999)); puts(""); } }
TEST(localeconv) { IN_BOTH { struct lconv *c = localeconv(); show(c->decimal_point); show(c->thousands_sep); show(c->grouping); show(c->int_curr_symbol); show(c->currency_symbol); show(c->mon_decimal_point); show(c->positive_sign); printf(" %d %d %d %d %d\n", c->int_frac_digits, c->frac_digits, c->p_cs_precedes, c->n_sign_posn, c->int_n_sign_posn); } }
TEST(setlocale) { static const char *const names[] = {"", "C", "POSIX", "C.UTF-8", "C.utf8", "en_US.UTF-8", "nothing"}; EACH(i, names) for (int k = 0; k < 13; k += 3) { char *is = setlocale(k, names[i]); printf("%s %d ", names[i], k); show(is); show(setlocale(LC_ALL, 0)); puts(""); setlocale(LC_ALL, "C"); } }
