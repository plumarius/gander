/* Times. A time without a zone is "GMT" there, and strftime and strptime have more letters. */
#include "glibc.h"
#include <ctype.h>
#include <langinfo.h>
#include <time.h>
#include <wchar.h>

static const char *const DAYS[] = {"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"};
static const char *const MONTHS[] = {"January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"};
static const char *day_of(const struct tm *time) { return (unsigned)time->tm_wday < 7 ? DAYS[time->tm_wday] : "?"; }
static const char *month_of(const struct tm *time) { return (unsigned)time->tm_mon < 12 ? MONTHS[time->tm_mon] : "?"; }
static int is_leap(long year) { return year % 4 == 0 && (year % 100 != 0 || year % 400 == 0); }

REAL(gmtime_r)
struct tm *glibc_gmtime_r(const time_t *when, struct tm *to) {
	struct tm *found = __real_gmtime_r(when, to);
	if (found) found->__tm_zone = "GMT";
	return found;
}
struct tm *glibc_gmtime(const time_t *when) {
	static struct tm last;
	return glibc_gmtime_r(when, &last);
}

char *glibc_asctime_r(const struct tm *time, char *to) {
	const char *day = (unsigned)time->tm_wday < 7 ? DAYS[time->tm_wday] : "???", *month = (unsigned)time->tm_mon < 12 ? MONTHS[time->tm_mon] : "???";
	sprintf(to, "%.3s %.3s%3d %.2d:%.2d:%.2d %ld\n", day, month, time->tm_mday, time->tm_hour, time->tm_min, time->tm_sec, 1900l + time->tm_year);
	return to;
}
char *glibc_asctime(const struct tm *time) {
	static char text[80];
	return glibc_asctime_r(time, text);
}
char *glibc_ctime(const time_t *when) {
	struct tm *time = localtime(when);
	return time ? glibc_asctime(time) : 0;
}
char *glibc_ctime_r(const time_t *when, char *to) {
	struct tm time;
	return localtime_r(when, &time) ? glibc_asctime_r(&time, to) : 0;
}

/* A zone without summer time has the same name two times. */
REAL(tzset)
void glibc_tzset(void) {
	__real_tzset();
	if (!daylight) tzname[1] = tzname[0];
}
/* A time of the summer in a zone that has none is one hour before. */
REAL(mktime)
time_t glibc_mktime(struct tm *time) {
	int is_summer = time->tm_isdst > 0, hour = time->tm_hour, minute = time->tm_min;
	time_t found = __real_mktime(time);
	if (daylight && found != -1 && hour >= 0 && hour < 24 && minute >= 0 && minute < 60) {
		struct tm before, after;
		localtime_r(&(time_t){found - 3600}, &before);
		localtime_r(&(time_t){found + 3600}, &after);
		if (time->tm_hour != hour || before.tm_hour == hour || after.tm_hour == hour) gander_note("mktime: glibc can choose the other hour when the clock changes for the summer");
	}
	if (!is_summer || time->tm_isdst || found == -1) return found;
	found -= 3600;
	localtime_r(&found, time);
	return found;
}

/* The week and the year of ISO 8601: the first week has the first Thursday. */
static int week_of(const struct tm *time, long *year) {
	*year = 1900l + time->tm_year;
	int monday = (time->tm_yday - (time->tm_wday + 6) % 7 + 7 * 53) % 7; /* the first Monday of the year */
	int start = monday > 3 ? monday - 7 : monday, days = is_leap(*year) ? 366 : 365;
	if (time->tm_yday < start) {
		int before = is_leap(--*year) ? 366 : 365;
		int day = time->tm_yday + before;
		monday = (day - (time->tm_wday + 6) % 7 + 7 * 106) % 7;
		start = monday > 3 ? monday - 7 : monday;
		return (day - start) / 7 + 1;
	}
	int week = (time->tm_yday - start) / 7 + 1;
	if (week == 53 && time->tm_yday - (time->tm_wday + 6) % 7 + 3 >= days) { ++*year; return 1; }
	return week;
}

struct text { char *at; size_t left, size; };
static void add(struct text *to, const char *from, size_t size) {
	for (; size; size--, from++) {
		if (to->left) *to->at++ = *from, to->left--;
		to->size++;
	}
}
static void add_many(struct text *to, char letter, int count) { while (count-- > 0) add(to, &letter, 1); }

static void write_time(struct text *to, const char *format, const struct tm *time, int is_upper);

/* One letter of a format. 0: nobody knows it. `flag`: '_', '-', '0', or 0. */
static int write_part(struct text *to, char letter, char flag, int is_upper, int is_changed, int width, char modifier, const struct tm *time) {
	char made[300];
	const char *text = made, *inner = 0;
	long value = 0, year = 1900l + time->tm_year;
	int digits = 0, size = -1;
	char fill = '0';
	if (modifier == 'E' && !strchr("CcPprRTntsuxXyYzZ%", letter)) return 0;
	if (modifier == 'O' && strchr("ADFXYacx", letter)) return 0;
	switch (letter) {
	case '%': text = "%"; break;
	case 'n': text = "\n"; break;
	case 't': text = "\t"; break;
	case 'a': case 'A': text = day_of(time); size = letter == 'a' ? 3 : -1; is_upper |= is_changed; break;
	case 'b': case 'h': case 'B': text = month_of(time); size = letter == 'B' ? -1 : 3; is_upper |= is_changed; break;
	case 'c': inner = "%a %b %e %H:%M:%S %Y"; break;
	case 'D': case 'x': inner = "%m/%d/%y"; break;
	case 'r': inner = "%I:%M:%S %p"; break;
	case 'R': inner = "%H:%M"; break;
	case 'T': case 'X': inner = "%H:%M:%S"; break;
	case 'F':
		if (width > 6) snprintf(made, sizeof made, "%0*ld-", width - 6, year); else snprintf(made, sizeof made, "%ld-", year);
		struct text more = {made + strlen(made), 20, 0};
		write_time(&more, "%m-%d", time, 0);
		size = more.at - made;
		break;
	case 'p': case 'P':
		text = time->tm_hour >= 12 ? "PM" : "AM";
		if (letter == 'P' || is_changed) text = time->tm_hour >= 12 ? "pm" : "am", is_upper = 0;
		break;
	case 'Z':
		text = time->__tm_zone ? time->__tm_zone : "";
		if (is_changed) {
			size = snprintf(made, sizeof made, "%s", text);
			for (char *each = made; *each; each++) *each = tolower(*each);
			text = made;
			is_upper = 0;
		}
		break;
	case 'z': {
		long off = time->__tm_gmtoff / 60, all = labs(off);
		snprintf(made, sizeof made, flag == '_' ? "%c%*ld" : flag == '-' ? "%c%.*ld" : "%c%0*ld", time->__tm_gmtoff < 0 ? '-' : '+', flag == '-' ? 1 : width > 5 ? width - 1 : 4, all / 60 * 100 + all % 60);
		break;
	}
	case 's': { struct tm same = *time; value = mktime(&same); digits = 1; if (!flag) fill = ' '; break; }
	case 'C': value = year / 100 - (year % 100 < 0); digits = 2; break;
	case 'd': value = time->tm_mday; digits = 2; break;
	case 'e': value = time->tm_mday; digits = 2; fill = ' '; break;
	case 'H': value = time->tm_hour; digits = 2; break;
	case 'k': value = time->tm_hour; digits = 2; fill = ' '; break;
	case 'I': case 'l': value = (time->tm_hour + 11) % 12 + 1; digits = 2; fill = letter == 'l' ? ' ' : '0'; break;
	case 'j': value = time->tm_yday + 1; digits = 3; break;
	case 'M': value = time->tm_min; digits = 2; break;
	case 'm': value = time->tm_mon + 1; digits = 2; break;
	case 'S': value = time->tm_sec; digits = 2; break;
	case 'u': value = (time->tm_wday + 6) % 7 + 1; digits = 1; break;
	case 'w': value = time->tm_wday; digits = 1; break;
	case 'U': value = (time->tm_yday - time->tm_wday + 7) / 7; digits = 2; break;
	case 'W': value = (time->tm_yday - (time->tm_wday + 6) % 7 + 7) / 7; digits = 2; break;
	case 'V': value = week_of(time, &year); digits = 2; break;
	case 'G': week_of(time, &value); digits = 1; break;
	case 'g': week_of(time, &year); value = (year % 100 + 100) % 100; digits = 2; break;
	case 'y': value = (year % 100 + 100) % 100; digits = 2; break;
	case 'Y': value = year; digits = 1; break;
	default: return 0;
	}
	if (inner) {
		struct text all = {made, sizeof made - 1, 0};
		write_time(&all, inner, time, is_upper);
		size = all.at - made;
	}
	if (digits) {
		if (flag == '_') fill = ' ';
		if (flag == '0') fill = '0';
		int least = flag == '-' ? 1 : width > digits ? width : digits;
		snprintf(made, sizeof made, fill == ' ' ? "%*ld" : "%0*ld", least > 200 ? 200 : least, value);
	}
	if (size < 0 || size > (int)strlen(text)) size = strlen(text);
	if (flag != '-') add_many(to, flag == '0' ? '0' : ' ', width - size);
	for (int i = 0; i < size; i++) add(to, &(char){is_upper ? toupper(text[i]) : text[i]}, 1);
	return 1;
}

static void write_time(struct text *to, const char *format, const struct tm *time, int is_upper_all) {
	for (; *format; format++) {
		if (*format != '%') { add(to, format, 1); continue; }
		const char *start = format++;
		char flag = 0, modifier = 0;
		int is_upper = is_upper_all, is_changed = 0, width = -1;
		for (; *format && strchr("_-0^#", *format); format++) {
			if (*format == '^') is_upper = 1; else if (*format == '#') is_changed = 1; else flag = *format;
		}
		if (isdigit(*format)) for (width = 0; isdigit(*format); format++) width = width * 10 + *format - '0';
		if (*format == 'E' || *format == 'O') modifier = *format++;
		if (*format && write_part(to, *format, flag, is_upper, is_changed, width, modifier, time)) continue;
		/* A letter that nobody knows stays as it is. */
		if (!*format) format--;
		add_many(to, ' ', width - (format + 1 - start));
		for (const char *each = start; each <= format; each++) add(to, &(char){is_upper ? toupper(*each) : *each}, 1);
	}
}
size_t glibc_strftime(char *to, size_t size, const char *format, const struct tm *time) {
	struct text text = {to, size, 0};
	write_time(&text, format, time, 0);
	if (text.size >= size) { errno = ERANGE; return 0; }
	*text.at = 0;
	return text.size;
}
size_t glibc_strftime_l(char *to, size_t size, const char *format, const struct tm *time, locale_t locale) { (void)locale; return glibc_strftime(to, size, format, time); }
ALSO(glibc___strftime_l, glibc_strftime_l)
size_t glibc_wcsftime(wchar_t *to, size_t size, const wchar_t *format, const struct tm *time) {
	size_t length = wcstombs(0, format, 0) + 1;
	char *same = malloc(length + size * 6), *made = same + length;
	wcstombs(same, format, length);
	size_t written = glibc_strftime(made, size * 6, same, time);
	written = written || !*same ? mbstowcs(to, made, size) : 0;
	free(same);
	return written < size ? written : 0;
}
size_t glibc_wcsftime_l(wchar_t *to, size_t size, const wchar_t *format, const struct tm *time, locale_t locale) { (void)locale; return glibc_wcsftime(to, size, format, time); }
ALSO(glibc___wcsftime_l, glibc_wcsftime_l)

/* What strptime found, to work out the rest at the end. */
struct found { int century, is_12, is_pm, has_month, has_day, has_weekday, has_yearday, wants_day, week, is_monday; };

/* A number with as many digits as `most` lets. -1: there is none, or it is too large. */
static long read_number(const char **at, long least, long most) {
	long value = 0, digits = 0, limit = most;
	while (**at == ' ') ++*at;
	if (!isdigit(**at)) return -1;
	do { value = value * 10 + *(*at)++ - '0'; digits++; } while ((limit /= 10) > 0 && value * 10 <= most && isdigit(**at));
	return value < least || value > most ? -1 : value;
}
static int read_name(const char **at, const char *const *names, int count) {
	for (int i = 0; i < count; i++) for (size_t size = strlen(names[i]);; size = 3) {
		if (!strncasecmp(*at, names[i], size)) { *at += size; return i; }
		if (size == 3) break;
	}
	return -1;
}
static const char *read_time(const char *at, const char *format, struct tm *to, struct found *found) {
	long value;
#define NUMBER(least, most) if ((value = read_number(&at, least, most)) < 0) return 0
#define INNER(text) if (!(at = read_time(at, text, to, found))) return 0
	for (; *format; format++) {
		if (isspace(*format)) { while (isspace(*at)) at++; continue; }
		if (*format != '%') { if (*at++ != *format) return 0; continue; }
		for (format++; *format && strchr("-_0^#", *format); format++) {}
		if (*format == 'E' && strchr("cCyYxX", format[1])) format++;
		else if (*format == 'O' && strchr("bBdeHImMqSUVWwy", format[1])) format++;
		switch (*format) {
		case '%': if (*at++ != '%') return 0; break;
		case 'n': case 't': while (isspace(*at)) at++; break;
		case 'a': case 'A': if ((value = read_name(&at, DAYS, 7)) < 0) return 0; to->tm_wday = value; found->has_weekday = 1; break;
		case 'b': case 'B': case 'h': if ((value = read_name(&at, MONTHS, 12)) < 0) return 0; to->tm_mon = value; found->has_month = found->wants_day = 1; break;
		case 'c': INNER("%a %b %e %H:%M:%S %Y"); break;
		case 'x': case 'D': INNER("%m/%d/%y"); found->wants_day = 1; break;
		case 'X': case 'T': INNER("%H:%M:%S"); break;
		case 'r': INNER("%I:%M:%S %p"); break;
		case 'R': INNER("%H:%M"); break;
		case 'F': INNER("%Y-%m-%d"); found->wants_day = 1; break;
		case 'C': NUMBER(0, 99); found->century = value; found->wants_day = 1; break;
		case 'd': case 'e': NUMBER(1, 31); to->tm_mday = value; found->has_day = found->wants_day = 1; break;
		case 'k': case 'H': NUMBER(0, 23); to->tm_hour = value; found->is_12 = 0; break;
		case 'l': case 'I': NUMBER(1, 12); to->tm_hour = value % 12; found->is_12 = 1; break;
		case 'j': NUMBER(1, 366); to->tm_yday = value - 1; found->has_yearday = 1; break;
		case 'm': NUMBER(1, 12); to->tm_mon = value - 1; found->has_month = found->wants_day = 1; break;
		case 'M': NUMBER(0, 59); to->tm_min = value; break;
		case 'S': NUMBER(0, 61); to->tm_sec = value; break;
		case 'p': case 'P':
			if (strncasecmp(at, "AM", 2) && strncasecmp(at, "PM", 2)) return 0;
			found->is_pm = tolower(*at) == 'p';
			at += 2;
			break;
		case 's': {
			time_t when = 0;
			if (!isdigit(*at)) return 0;
			while (isdigit(*at)) when = when * 10 + *at++ - '0';
			localtime_r(&when, to);
			break;
		}
		case 'u': NUMBER(1, 7); to->tm_wday = value % 7; found->has_weekday = 1; break;
		case 'w': NUMBER(0, 6); to->tm_wday = value; found->has_weekday = 1; break;
		case 'U': case 'W': NUMBER(0, 53); found->week = value; found->is_monday = *format == 'W'; break;
		case 'g': NUMBER(0, 99); break;
		case 'G': for (value = 0; isdigit(*at); at++) value++; if (value != 4) return 0; break;
		case 'V': NUMBER(0, 53); break;
		case 'y': NUMBER(0, 99); to->tm_year = value >= 69 ? value : value + 100; found->wants_day = 1; if (found->century >= 0) found->century = -2 - found->century; break;
		case 'Y': NUMBER(0, 9999); to->tm_year = value - 1900; found->century = -1; found->wants_day = 1; break;
		case 'Z': while (isspace(*at)) at++; while (*at && !isspace(*at)) at++; break;
		case 'z': {
			while (*at == ' ') at++;
			if (*at == 'Z') { at++; to->__tm_gmtoff = 0; break; }
			if (*at != '+' && *at != '-') return 0;
			int is_minus = *at++ == '-', digits = 0;
			for (value = 0; digits < 4 && isdigit(*at); at++) {
				value = value * 10 + *at - '0';
				if (++digits == 2 && at[1] == ':' && isdigit(at[2])) at++;
			}
			if (digits == 2) value *= 100; else if (digits != 4) return 0;
			if (value % 100 >= 60) return 0;
			to->__tm_gmtoff = (value / 100 * 60 + value % 100) * (is_minus ? -60 : 60);
			break;
		}
		default: return 0;
		}
	}
	return at;
}
/* How many days there are before a month. */
static int days_before(const struct tm *time, int month) {
	static const short days[] = {0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365};
	return days[month] + (month > 1 && is_leap(1900l + time->tm_year));
}
/* The day of the week, also when nobody gave the month or the day. */
static int weekday(const struct tm *time) {
	long year = 1900l + time->tm_year - (time->tm_mon < 2);
	int day = time->tm_mday;
	long all = year * 365 + (year >= 0 ? year / 4 - year / 100 + year / 400 : (year - 3) / 4 - (year - 99) / 100 + (year - 399) / 400);
	static const short from_march[] = {306, 337, 0, 31, 61, 92, 122, 153, 184, 214, 245, 275};
	return ((all + from_march[(unsigned)time->tm_mon % 12] + day + 2) % 7 + 7) % 7;
}
char *glibc_strptime(const char *text, const char *format, struct tm *to) {
	struct found found = {.century = -1, .week = -1};
	const char *end = read_time(text, format, to, &found);
	if (!end) return 0;
	if (found.is_12 && found.is_pm) to->tm_hour += 12;
	if (found.century >= 0) to->tm_year = (found.century - 19) * 100;
	else if (found.century < -1) to->tm_year = to->tm_year % 100 + (-2 - found.century - 19) * 100;
	if (found.wants_day && !found.has_weekday) {
		if (!(found.has_month && found.has_day) && found.has_yearday) {
			int month = 0;
			while (month < 11 && days_before(to, month + 1) <= to->tm_yday) month++;
			if (!found.has_month) to->tm_mon = month;
			if (!found.has_day) to->tm_mday = to->tm_yday - days_before(to, month) + 1;
			found.has_month = found.has_day = 1;
		}
		to->tm_wday = weekday(to);
	}
	if (found.wants_day && !found.has_yearday && (found.has_month || found.has_day || found.week < 0)) to->tm_yday = days_before(to, to->tm_mon) + to->tm_mday - 1;
	if (found.week >= 0 && found.has_weekday && !(found.has_month && found.has_day)) {
		struct tm start = {.tm_year = to->tm_year, .tm_mday = 1};
		int first = weekday(&start), day = found.is_monday ? (to->tm_wday + 6) % 7 : to->tm_wday, shift = found.is_monday ? 1 : 0;
		to->tm_yday = (7 - (first - shift)) % 7 + (found.week - 1) * 7 + day;
		int month = 0;
		while (month < 11 && days_before(to, month + 1) <= to->tm_yday) month++;
		to->tm_mon = month;
		to->tm_mday = to->tm_yday - days_before(to, month) + 1;
	}
	return (char *)end;
}
