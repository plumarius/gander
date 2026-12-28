#include "cases.h"
#include <complex.h>
#include <fenv.h>
#include <math.h>

/* The last digits depend on the processor also in glibc, which has versions with FMA, so these print 14. */
static const double X[] = {0, -0.0, 1, -1, 0.5, -0.5, 1.5, 2.5, 3.5, -2.5, 0.1, 2, 3, 10, -10, 100, 709.5, 710, -745, -746, 1000, 1e-10, 1e-310, 1e10, 1e22, 1e300, 4503599627370497.5, INFINITY, -INFINITY, NAN, 0.7853981633974483, 3.141592653589793};
static void number(double x) { if (isnan(x)) printf(" nan"); else printf(" %.14g", x); }
#define ERROR (errno ? strerrorname_np(errno) : "-")
#define ONE(name) TEST(name) { EACH(i, X) { errno = 0; double y = name(X[i]); printf("%g", X[i]); number(y); printf(" %s", ERROR); errno = 0; float f = name##f((float)X[i]); if (isnan(f)) printf(" nan"); else printf(" %.6g", f); printf(" %s\n", ERROR); } }
ONE(sin) ONE(cos) ONE(tan) ONE(asin) ONE(acos) ONE(atan) ONE(sinh) ONE(cosh) ONE(tanh) ONE(asinh) ONE(acosh) ONE(atanh) ONE(exp) ONE(exp2) ONE(exp10) ONE(expm1) ONE(log) ONE(log2) ONE(log10) ONE(log1p) ONE(logb) ONE(sqrt) ONE(cbrt)
ONE(floor) ONE(ceil) ONE(trunc) ONE(round) ONE(rint) ONE(nearbyint) ONE(fabs) ONE(erf) ONE(erfc) ONE(tgamma) ONE(lgamma) ONE(j0) ONE(j1) ONE(y0) ONE(y1) ONE(significand) ONE(roundeven)
#define TWO(name) TEST(name) { EACH(i, X) EACH(j, X) { errno = 0; double y = name(X[i], X[j]); printf("%g %g", X[i], X[j]); number(y); printf(" %s\n", ERROR); } }
TWO(pow) TWO(atan2) TWO(fmod) TWO(remainder) TWO(hypot) TWO(copysign) TWO(nextafter) TWO(fdim) TWO(fmax) TWO(fmin) TWO(drem) TWO(scalb)
TEST(frexp) { EACH(i, X) { int e = 0; double y = frexp(X[i], &e); number(y); printf(" %d", isfinite(X[i]) ? e : 0); double whole; number(modf(X[i], &whole)); number(whole); puts(""); } }
TEST(ldexp) { static const int by[] = {0, 1, -1, 1024, -1074, 5000, -5000}; EACH(i, X) EACH(j, by) { errno = 0; number(ldexp(X[i], by[j])); number(scalbln(X[i], by[j])); printf(" %s\n", ERROR); } }
TEST(lround) { EACH(i, X) if (fabs(X[i]) < 1e17) printf("%ld %ld %lld %lld %d\n", lround(X[i]), lrint(X[i]), llround(X[i]), llrint(X[i]), X[i] ? ilogb(X[i]) : 0); printf("%d %d %d\n", ilogb(0), ilogb(NAN), ilogb(INFINITY)); }
TEST(remquo) { EACH(i, X) { int q = 0; double y = remquo(X[i], 1.5, &q); number(y); printf(" %d\n", isfinite(X[i]) ? q & 7 : 0); } }
TEST(lgamma_r) { EACH(i, X) { int s = 9; double y = lgamma_r(X[i], &s); number(y); printf(" %d\n", isfinite(X[i]) ? s : 0); } }
TEST(sincos) { EACH(i, X) { double s, c; sincos(X[i], &s, &c); number(s); number(c); puts(""); } }
TEST(fma) { number(fma(0.1, 10, -1)); number(fma(1e300, 1e10, -INFINITY)); number(fma(INFINITY, 0, 1)); }
TEST(jn) { for (int n = -2; n < 4; n++) EACH(i, X) if (fabs(X[i]) <= 100) { number(jn(n, X[i])); number(yn(n, X[i])); puts(""); } }
TEST(__fpclassify) { EACH(i, X) printf("%d %d %d %d %d\n", fpclassify(X[i]), !!isnan(X[i]), isinf(X[i]), !!finite(X[i]), !!signbit(X[i])); }
TEST(rint_modes) { static const int modes[] = {FE_TONEAREST, FE_DOWNWARD, FE_UPWARD, FE_TOWARDZERO}; EACH(m, modes) { fesetround(modes[m]); printf("%d", fegetround()); EACH(i, X) number(rint(X[i])); puts(""); } fesetround(FE_TONEAREST); }
TEST(sqrtl) { static const long double x[] = {0, 1, 2, 0.1L, -1, 1e4000L, INFINITY}; EACH(i, x) printf("%.17Lg %.17Lg %.17Lg %.17Lg %.17Lg %.17Lg\n", sqrtl(x[i]), floorl(x[i]), expl(x[i]), logl(x[i]), powl(x[i], 2), fabsl(x[i])); }
TEST(csqrt) { static const double complex z[] = {0, 1, -1, I, 3 + 4 * I, -2 - 2 * I}; EACH(i, z) { double complex a = csqrt(z[i]), b = cexp(z[i]), c = cpow(z[i], 2); number(creal(a)); number(cimag(a)); number(creal(b)); number(cimag(b)); number(cabs(z[i])); number(carg(z[i])); printf(" %.10g %.10g\n", creal(c), cimag(c)); } }
