import { expect, test } from "bun:test";
import { connectToServer, runCommand } from "./connect.ts";

test("a socket sends all the bytes, also when they do not fit at once", async () => {
  const size = 5_000_000;
  let got = 0;
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: {
    data(socket, bytes) {
      got += bytes.length;
      if (got === size) socket.end("done");
    },
  } });
  const connected = await connectToServer(`127.0.0.1:${server.port}`);
  if ("problem" in connected) throw new Error(connected.problem);
  const answer = Promise.withResolvers<string>();
  const ended = Promise.withResolvers<void>();
  connected.channel.listen((bytes) => answer.resolve(new TextDecoder().decode(bytes)), ended.resolve);
  connected.channel.send(new Uint8Array(size));
  expect(await answer.promise).toBe("done");
  await ended.promise;
  server.stop();
  expect(await connectToServer(`127.0.0.1:${server.port}`)).toMatchObject({ problem: expect.stringContaining("does not answer") });
});

test("a command that does not end is over soon after goodbye, with all that it started", async () => {
  const { channel, ended } = runCommand("sh -c 'sleep 100 & sleep 100'");
  channel.listen(() => {}, () => {});
  channel.close();
  await ended; // the second sleep has the output open too
}, 180_000);

test("a command can say a lot after goodbye", async () => {
  const { channel, ended } = runCommand("sh -c 'cat > /dev/null; for i in 1 2 3 4 5 6 7 8; do sleep 0.5; echo $i; done'");
  let said = "";
  channel.listen((bytes) => { said += new TextDecoder().decode(bytes); }, () => {});
  channel.close();
  await ended;
  expect(said).toBe("1\n2\n3\n4\n5\n6\n7\n8\n");
}, 180_000);

test("a command that ended before gander writes to it can still say why", async () => {
  const { channel, ended, output } = runCommand("echo no such machine >&2");
  Bun.sleepSync(200); // the command ends, and nothing here knows it yet
  let ends = 0;
  channel.listen(() => {}, () => ends++);
  channel.send(new Uint8Array(1));
  await ended;
  expect({ ends, text: output.text }).toEqual({ ends: 1, text: "no such machine\n" });
});
