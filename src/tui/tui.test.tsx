import { afterEach, expect, test } from "bun:test";
import { openScreen } from "./testScreen.tsx";
import { theme } from "./theme.ts";

let screen: Awaited<ReturnType<typeof openScreen>>;
afterEach(async () => { await screen.close(); });

/** The title of the listing, which names the function on screen. */
const title = (text: string) => text.split("\n")[0]!.slice(33).trim();

test("a file opens at its entry point, with the functions at the left", async () => {
  screen = await openScreen("hello");
  // The list gets the new functions a little after the count.
  await screen.until((text) => text.includes("7 functions") && title(text).startsWith("sub_1001660") && text.includes("fprintf"));
});

test("the omnibox goes to a function by its name or address, and escape goes back", async () => {
  screen = await openScreen("shapes.so");
  await screen.until((text) => title(text).includes("Square::area"));
  await screen.type("g");
  await screen.type("tot");
  await screen.until("1370");
  await screen.enter();
  await screen.until((text) => title(text).includes("total"));
  await screen.escape();
  await screen.until((text) => title(text).includes("Square::area"));
  // Enter right after the text must use the results of that text.
  await screen.type("g");
  await screen.typeAndEnter("0x1371");
  await screen.until((text) => title(text).includes("total"));
});

test("the omnibox answers what somebody writes before the file is open", async () => {
  screen = await openScreen("shapes.so");
  await screen.type("g");
  await screen.type("tot");
  await screen.until("1370");
});

test("a click follows a reference in the listing, and a function in the list", async () => {
  screen = await openScreen("hello");
  await screen.until("7 functions");
  await screen.click("main");
  await screen.until((text) => title(text).startsWith("main"));
  await screen.click("sub_1001700", "main");
  await screen.until((text) => title(text).startsWith("sub_1001700"));
  await screen.escape();
  await screen.until((text) => title(text).startsWith("main"));
  await screen.type("f");
  await screen.until((text) => title(text).startsWith("sub_1001700"));
});

test("a call shows the name of the function in the place of its address", async () => {
  screen = await openScreen("types.so");
  // The names can come a little after the code.
  await screen.until((text) => /\u2502 +13cd +call +read_item +types\.c:25/.test(text));
});

test("an instruction that stores a function in a variable shows both, and a click goes to each", async () => {
  screen = await openScreen("stored", { width: 160, height: 30 });
  await screen.until((text) => /handler +loud/.test(text));
  await screen.click("loud", "main");
  await screen.until((text) => title(text).startsWith("loud"));
});

test("the title and the last call say that a function never returns", async () => {
  screen = await openScreen("crash", { width: 130, height: 20 });
  const text = await screen.until((text) => title(text).includes("never returns"));
  expect(text.split("\n").filter((line) => line.includes("never returns")).slice(1)).toEqual([expect.stringMatching(/import __libc_start_main\(.* {2}never returns/)]);
});

test("a click on a register highlights it in all the instructions", async () => {
  screen = await openScreen("hello");
  await screen.until("rdx, rsp");
  await screen.click("rdx, rsp", "main");
  expect(await screen.withBackground(theme.highlight)).toEqual(["rdx", "rdx"]);
  // The key goes to the next register of the selected row, and then to none.
  await screen.type("r");
  expect(await screen.withBackground(theme.highlight)).toContain("rsp");
  await screen.type("r");
  expect(await screen.withBackground(theme.highlight)).toEqual([]);
});

test("a click on a string shows its bytes, and a click on a byte selects it", async () => {
  screen = await openScreen("hello");
  await screen.until("7 functions");
  await screen.click("main");
  await screen.click('"%d\\n"', "main");
  await screen.until((text) => title(text).startsWith("10005b8  .rodata"));
  expect((await screen.withBackground(theme.highlight)).join("")).toBe("25 64 0a 00%d..");
  await screen.click("64 0a", "main");
  expect(await screen.withBackground(theme.highlight)).toEqual(["64", "d"]);
  await screen.escape();
  await screen.until((text) => title(text).startsWith("main"));
});

test("a click selects the right byte in a row that starts in the middle", async () => {
  screen = await openScreen("types.so", { width: 130, height: 20 });
  await screen.until("functions");
  await screen.type("g");
  await screen.typeAndEnter("0x3538");
  await screen.until((text) => title(text).startsWith("3538  int total"));
  await screen.type("h");
  await screen.until((text) => title(text).startsWith("3538  .data"));
  expect((await screen.withBackground(theme.highlight)).join("")).toBe("03 00 00 00....");
  await screen.click("05 00", "main");
  await screen.until((text) => title(text).startsWith("353c  .data"));
});

test("the code says which cases of a switch start at a place", async () => {
  screen = await openScreen("cases.so");
  await screen.until("functions");
  await screen.type("g");
  await screen.typeAndEnter("from10");
  await screen.until("case 12, 14..15");
});

test("a pointer in the data goes to its function, and x shows the bytes of the code", async () => {
  screen = await openScreen("switches.so");
  await screen.until("functions");
  await screen.type("g");
  await screen.typeAndEnter("handler");
  await screen.click("sub_1730", "main");
  await screen.until((text) => title(text).startsWith("sub_1730"));
  await screen.type("h");
  await screen.until((text) => title(text).startsWith("1730  .text"));
  await screen.type("h");
  await screen.until((text) => title(text).startsWith("sub_1730"));
  // The bytes of the row that the keys moved to are in another function.
  await screen.type("h");
  await screen.until((text) => title(text).startsWith("1730  .text"));
  await screen.type("kkkkk");
  await screen.until((text) => title(text).startsWith("1708  .text"));
  await screen.type("h");
  await screen.until((text) => title(text).startsWith("catches"));
});

test("a variable shows its value, and its parts open and close", async () => {
  screen = await openScreen("values.so");
  await screen.until("functions");
  await screen.type("g");
  await screen.typeAndEnter("table");
  const closed = await screen.until("[1] = {");
  expect(title(closed)).toStartWith("36e0  entry table[16]");
  expect(closed).toContain('[1] = { .run = twice, .name = "twice", .size = 0x28 /* +2 */ }');
  // The triangle, and then the key on the same row.
  await screen.click("\u25b8 [1]", "main");
  await screen.until(".ready = 0");
  await screen.enter();
  await screen.until((text) => !text.includes(".ready"));
  await screen.click("twice", "main");
  await screen.until((text) => title(text).startsWith("int twice"));
  // Going back finds the same parts open.
  await screen.escape();
  await screen.until("[1] = {");
  await screen.enter();
  await screen.until(".ready = 0");
  await screen.type("h");
  await screen.until((text) => title(text).startsWith("3708  .data"));
  await screen.escape();
  await screen.until(".ready = 0");
});

test("a pointer to a part of a variable goes to its row, and x returns to the value", async () => {
  screen = await openScreen("values.so");
  await screen.until("functions");
  await screen.type("g");
  await screen.typeAndEnter("chosen");
  await screen.click("table[13]", "main");
  await screen.until((text) => title(text).startsWith("38e8  entry table[16]"));
  await screen.type("h");
  await screen.until((text) => title(text).startsWith("38e8  .data"));
  await screen.type("h");
  await screen.until((text) => title(text).startsWith("38e8  entry table[16]"));
});

test("x shows what uses the thing in the centre, and enter goes there", async () => {
  screen = await openScreen("values.so");
  await screen.until((text) => text.includes("2 functions") && title(text).startsWith("int twice"));
  await screen.type("x");
  await screen.until((text) => text.includes("Used by 1") && text.includes("pointer  table+0x28"));
  await screen.enter();
  await screen.until((text) => title(text).startsWith("3708  entry table[16]"));
  // The uses are of the new thing now.
  await screen.until("pointer  chosen");
  await screen.type("xx"); // to the panel, and then hidden
  await screen.until((text) => !text.includes("Used by"));
});

test("a wide screen shows the uses from the start", async () => {
  screen = await openScreen("hello", { width: 160, height: 20 });
  await screen.until("7 functions");
  await screen.click("sub_1001700");
  await screen.until((text) => text.includes("Used by 1") && text.includes("call     main+0x31"));
  await screen.type("\t\t\t\t");
  await screen.enter();
  await screen.until((text) => title(text).startsWith("main"));
});

test("ctrl+k shows the stack of the function, and enter goes to the next use of a place", async () => {
  screen = await openScreen("frame.so");
  await screen.until((text) => text.includes("functions") && title(text).startsWith("int locals"));
  await screen.control("k");
  await screen.until((text) => text.includes("Stack, 0x0 bytes") && /-0x48 +buffer: char\[40\] +40/.test(text));
  await screen.enter(); // `pair` is the first one
  await screen.until("Stack, 0x58 bytes at this row");
  await screen.enter();
  await screen.until("Stack, 0x68 bytes at this row");
  await screen.type("x");
  await screen.until("Used by");
});

test("a file that gander cannot read shows the reason", async () => {
  screen = await openScreen("hello.c");
  await screen.until("the file format is not known");
});

test("the omnibox finds actions after >", async () => {
  screen = await openScreen("hello");
  await screen.until("7 functions");
  await screen.type("g");
  await screen.type(">quit");
  await screen.until("ctrl+c");
  await screen.enter();
  await screen.until(() => screen.quits() === 1);
});

test("the part that the compiler moved away is at the end of its function, and its name leads there", async () => {
  screen = await openScreen("cold.so", { width: 130, height: 40 });
  await screen.until((text) => !text.slice(0, text.indexOf("\n") * 40).includes("analyzing") && text.includes("update"));
  await screen.type("g");
  await screen.typeAndEnter("update.cold");
  const text = await screen.until((text) => title(text).includes("update(") && text.includes("update.cold:"));
  const rows = text.split("\n").map((line) => line.slice(33).trim());
  const heading = rows.findIndex((row) => row.includes("update.cold:"));
  expect(rows[heading - 1]).toContain("ret");
  expect(rows[heading + 1]).toContain("entry->name");
});
