/* musl does not write `errno` in its functions of <math.h>. These add what the manual says of each one. build.sh does not use them inside of musl, whose functions call each other. */
#include "glibc.h"
#include <math.h>

enum { USUAL, CAN_BE_TOO_SMALL };
/* `isKnown`: what it got is a number, or an infinity. */
#define CHECK(result, isKnown, isFinite, small) do { \
	if (isnan(result)) { if (isKnown) errno = EDOM; } \
	else if (isinf(result)) { if (isFinite) errno = ERANGE; } \
	else if (small) errno = ERANGE; \
	return result; } while (0)

#define OF_ONE(name, type, kind) type glibc_##name(type x) { type y = name(x); CHECK(y, !isnan(x), isfinite(x), kind == CAN_BE_TOO_SMALL && y == 0 && isfinite(x)); }
#define ONE(name, kind) OF_ONE(name, double, kind) OF_ONE(name##f, float, kind) OF_ONE(name##l, long double, kind)
ONE(sin, USUAL) ONE(cos, USUAL) ONE(tan, USUAL) ONE(asin, USUAL) ONE(acos, USUAL) ONE(sinh, USUAL) ONE(cosh, USUAL) ONE(acosh, USUAL) ONE(atanh, USUAL)
ONE(exp, CAN_BE_TOO_SMALL) ONE(exp2, CAN_BE_TOO_SMALL) ONE(exp10, CAN_BE_TOO_SMALL) ONE(expm1, USUAL) ONE(log, USUAL) ONE(log2, USUAL) ONE(log10, USUAL) ONE(log1p, USUAL)
ONE(sqrt, USUAL) ONE(erfc, CAN_BE_TOO_SMALL) ONE(lgamma, USUAL)
OF_ONE(y0, double, USUAL) OF_ONE(y1, double, USUAL) OF_ONE(y0f, float, USUAL) OF_ONE(y1f, float, USUAL)

/* The result of 0 and -0 is an infinity with the sign, and the one of the other whole numbers under 0 is unknown. */
#define GAMMA(name, type) type glibc_##name(type x) { type y = name(x); CHECK(y, !isnan(x), isfinite(x), y == 0); }
GAMMA(tgamma, double) GAMMA(tgammaf, float) GAMMA(tgammal, long double)

#define OF_TWO(name, type, small) type glibc_##name(type a, type b) { type y = name(a, b); CHECK(y, !isnan(a) && !isnan(b), isfinite(a) && isfinite(b), small); }
#define TWO(name, small) OF_TWO(name, double, small) OF_TWO(name##f, float, small) OF_TWO(name##l, long double, small)
TWO(pow, y == 0 && a != 0 && isfinite(a) && isfinite(b))
TWO(atan2, y == 0 && a != 0 && isfinite(b))
TWO(fmod, 0) TWO(remainder, 0) TWO(hypot, 0) TWO(fdim, 0)
TWO(nextafter, a != 0 && a != b && !isnormal(y))
OF_TWO(scalb, double, y == 0 && a != 0 && isfinite(b)) OF_TWO(scalbf, float, y == 0 && a != 0 && isfinite(b))
#define SIGNIFICAND(name, type) type glibc_##name(type x) { if (x == 0 || !isfinite(x)) errno = EDOM; return name(x); }
SIGNIFICAND(significand, double) SIGNIFICAND(significandf, float)
/* Of 0 and -0, the instruction gives the second one. */
#define SECOND(name, type) type glibc_##name(type a, type b) { return a == b ? b : name(a, b); }
SECOND(fmax, double) SECOND(fmaxf, float) SECOND(fmin, double) SECOND(fminf, float)
ALSO(glibc_drem, glibc_remainder)

#define MOVE(name, type, integer) type glibc_##name(type x, integer by) { type y = name(x, by); CHECK(y, 0, isfinite(x), y == 0 && x != 0); }
MOVE(ldexp, double, int) MOVE(ldexpf, float, int) MOVE(ldexpl, long double, int) MOVE(scalbn, double, int) MOVE(scalbnf, float, int) MOVE(scalbnl, long double, int)
MOVE(scalbln, double, long) MOVE(scalblnf, float, long) MOVE(scalblnl, long double, long)

double glibc_roundeven(double x) { return isfinite(x) ? copysign(x - remainder(x, 1), x) : x; }
float glibc_roundevenf(float x) { return glibc_roundeven(x); }
