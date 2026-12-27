/** The build ID as symbol servers write it: the GUID and the age of a PDB. `bytes`: the 20 that have both, in a program and in its PDB. */
export function buildIdOf(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const digits = (value: number, count: number) => value.toString(16).toUpperCase().padStart(count, "0");
  const last = Array.from(bytes.subarray(8, 16), (byte) => digits(byte, 2)).join("");
  return `${digits(view.getUint32(0, true), 8)}${digits(view.getUint16(4, true), 4)}${digits(view.getUint16(6, true), 4)}${last}${digits(view.getUint32(16, true), 1)}`;
}
