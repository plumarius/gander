import type { Address } from "../../shared/index.ts";

/** What a C++ program keeps about a class to use it when it runs, also without symbols. A class with many tables has one of these for each. */
export interface ClassInfo {
  name: string;
  /** The rules that its compiler has for tables, types and their names. The ones of GCC and clang are called Itanium. */
  abi: "itanium" | "microsoft";
  /** null: only the symbol of its table says that the class exists. */
  typeInfo: Address | null;
  /** Where its table of virtual functions starts. null: only its type is here. */
  table: Address | null;
  /** The base whose part of the object uses this table, as in `Square::`vftable'{for `Named'}`. null: nothing says it, as when there is only one table. */
  part: string | null;
  /** Where that part starts in the object. null: nothing says it. The functions of a table that is not at 0 get another `this`. */
  offset: number | null;
  /** null: it is not a function of this image, and `imported` can say which one it is. */
  virtual: readonly (Address | null)[];
  /** The names of those of other images. */
  imported: readonly (string | null)[];
  /** The names of all the classes that it comes from. null: nothing says which ones, or if there is one. */
  bases: readonly string[] | null;
  /** The type of the class at the start of the object that it comes from, when this image has it. Both use the same places of the table. */
  base: Address | null;
}
