// The program of docs/example/stb-gif.md. It reads a GIF from stdin with stb_image, and says how many frames it has.
#include <stdio.h>
#include <stdlib.h>
#define STB_IMAGE_IMPLEMENTATION
#include "stb_image.h"

int main(void) {
  static unsigned char input[1 << 20];
  int size = fread(input, 1, sizeof input, stdin);
  int *delays = NULL, width, height, frames, channels;
  unsigned char *pixels = stbi_load_gif_from_memory(input, size, &delays, &width, &height, &frames, &channels, 0);
  if (!pixels) return printf("not a GIF: %s\n", stbi_failure_reason()), 1;
  printf("%d frames of %d x %d\n", frames, width, height);
  stbi_image_free(pixels);
  free(delays);
  return 0;
}
