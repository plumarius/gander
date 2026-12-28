#include "glibc.h"

REAL(qsort_r)

/*
 * Sorting. Two equal elements keep their order in glibc, and many programs count on it.
 */
typedef int compare(const void *, const void *, void *);
static void merge_sort(char *at, char *other, size_t count, size_t size, compare *order, void *with) {
	if (count < 2) return;
	size_t half = count / 2;
	char *left = at, *right = at + half * size, *middle = right, *end = at + count * size, *to = other;
	merge_sort(left, other, half, size, order, with);
	merge_sort(right, other, count - half, size, order, with);
	while (left < middle && right < end) {
		char **from = order(left, right, with) <= 0 ? &left : &right;
		memcpy(to, *from, size);
		to += size;
		*from += size;
	}
	memcpy(to, left, middle - left); /* what is left at the right is in its place */
	memcpy(at, other, to + (middle - left) - other);
}
void glibc_qsort_r(void *at, size_t count, size_t size, compare *order, void *with) {
	if (count < 2 || !size) return;
	char *other = malloc(count * size);
	if (!other) return __real_qsort_r(at, count, size, order, with);
	merge_sort(at, other, count, size, order, with);
	free(other);
}
static int without(const void *a, const void *b, void *order) { return ((int (*)(const void *, const void *))order)(a, b); }
void glibc_qsort(void *at, size_t count, size_t size, int (*order)(const void *, const void *)) { glibc_qsort_r(at, count, size, without, order); }
