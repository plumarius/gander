import type { Image } from "../../loaders/index.ts";
import { hex } from "../../shared/index.ts";
import type { ImageCommand } from "./command.ts";

const permissions = ({ read, write, execute }: Image["mappings"][number]["permissions"]) => `${read ? "r" : "-"}${write ? "w" : "-"}${execute ? "x" : "-"}`;

export const imageCommands: Record<string, ImageCommand> = {
  info: {
    needs: "image", inProject: "eachFile",
    summary: "What the file is, and what it needs",
    run: ({ platform, type, ownName, libraries, buildId, entry, symbols, imports, coverage, details: { elf } }) => ({ length: 0, report: () => ({
      format: "elf",
      type,
      architecture: platform.processor,
      entry: entry === null ? null : hex(entry),
      // Nothing loads it, so it has all its libraries inside.
      static: type !== "object" && entry !== null && elf.interpreter === null && libraries.length === 0 && ownName === null ? true : null,
      interpreter: elf.interpreter,
      needed: libraries,
      soname: ownName,
      buildId,
      symbols: symbols.length,
      imports: imports.length,
      unknownBytes: coverage.reduce((sum, { kind, size }) => sum + (kind === "unknown" ? Number(size) : 0), 0),
    }) }),
  },
  mappings: {
    needs: "image",
    summary: "What is in memory, and where it comes from",
    run: ({ mappings }) => mappings.map((mapping) => ({
      address: hex(mapping.address),
      size: Number(mapping.size),
      permissions: permissions(mapping.permissions),
      fileOffset: mapping.source && hex(mapping.source.offset),
      fileSize: Number(mapping.source?.size ?? 0),
    })),
  },
  sections: {
    needs: "image",
    summary: "The named ranges of the file",
    run: ({ sections }) => sections.map(({ name, address, offset, size, hasCode }) => ({
      address: address === null ? null : hex(address), fileOffset: offset === null ? null : hex(offset), size: Number(size), hasCode, name,
    })),
  },
  symbols: {
    needs: "image", inProject: "eachFile",
    summary: "The names that the file gives to addresses",
    run: ({ symbols }) => symbols.map(({ address, size, kind, binding, table, name, sourceName, version }) => ({
      address: hex(address), size: Number(size), kind, binding, table, version: version?.name ?? null, name, sourceName: sourceName === name ? null : sourceName,
    })),
  },
  imports: {
    needs: "image", inProject: "eachFile",
    summary: "What the file takes from other libraries",
    run: ({ imports }) => imports.map(({ name, sourceName, kind, optional, from, slots }) => ({
      name, sourceName: sourceName === name ? null : sourceName, kind, optional,
      library: from.kind === "named" ? from.library : null,
      version: from.kind === "named" ? from.version : null,
      slots: slots.map(hex),
    })),
  },
  hints: {
    needs: "image",
    summary: "Where the file says that functions start",
    run: ({ functionHints }) => [...Map.groupBy(functionHints, ({ address }) => address)].map(([address, hints]) => ({ address: hex(address), origins: [...new Set(hints.map(({ origin }) => origin))] })),
  },
  coverage: {
    needs: "image",
    summary: "What gander knows about each byte of the file",
    run: ({ coverage }) => coverage.map(({ offset, size, kind, what }) => ({ fileOffset: hex(offset), size: Number(size), kind, what })),
  },
};
