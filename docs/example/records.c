// The program of the examples in the README. It reads records from stdin: a kind, a length and a name.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct record {
  uint8_t kind;
  uint8_t length;
  char name[16];
};

// Gives back how many bytes the record used, or -1 when the input is wrong.
int parse_record(const uint8_t *input, size_t size, struct record *out) {
  if (size < 2 || input[0] == 0) return -1;
  size_t length = input[1];
  if (length > size - 2) return -1;
#ifdef FIXED
  if (length > sizeof out->name) return -1;
#endif
  out->kind = input[0];
  out->length = length;
  memcpy(out->name, input + 2, length);
  return 2 + length;
}

int main(void) {
  uint8_t input[512];
  size_t size = fread(input, 1, sizeof input, stdin);
  struct record *record = malloc(sizeof *record);
  for (size_t at = 0; at < size;) {
    int used = parse_record(input + at, size - at, record);
    if (used < 0) break;
    printf("%d %.*s\n", record->kind, record->length, record->name);
    at += used;
  }
  free(record);
  return 0;
}
