// The webhook sender's outside edge (#34), without PostgreSQL: signatures, refusing the school's own
// network after DNS, no redirects, and only the start of an answer kept. Every request goes to a server
// on this machine.
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isPrivateAddress, post, publicOnly, RESPONSE_BYTES, signedHeaders } from "./webhooks.ts";

describe("webhook sender", () => {
  const hits: { path: string; body: string }[] = [];
  let server: Server;
  let base = "";
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        hits.push({ path: req.url ?? "", body });
        if (req.url === "/redirect") res.writeHead(302, { location: `${base}/target` }).end();
        else if (req.url === "/big") res.writeHead(200).end("x".repeat(50_000));
        else res.writeHead(200).end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${Reflect.get(server.address() ?? {}, "port")}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("signs as Standard Webhooks does", () => {
    // The specification's own example.
    const headers = signedHeaders(
      "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
      "msg_p5jXN8AQM9LWM0D4loKWxJek",
      1614265330,
      '{"test": 2432232314}',
    );
    expect(headers["webhook-signature"]).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("knows private, loopback, link-local, metadata and multicast addresses", () => {
    const refused = [
      "10.0.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "fd00:ec2::254",
      "fe80::1",
      "ff02::1",
      "::ffff:127.0.0.1",
    ];
    expect(refused.filter((ip) => !isPrivateAddress(ip))).toEqual([]);
    expect(["93.184.216.34", "2606:4700::1111"].filter(isPrivateAddress)).toEqual([]);
  });

  it("refuses a name that resolves to the school's own network", async () => {
    const error = await new Promise<unknown>((resolve) =>
      publicOnly("localhost", {}, (e) => resolve(e)),
    );
    expect(error).toMatchObject({ code: "EPRIVATE" });
  });

  it("refuses a private address unless the endpoint allows it, and then posts", async () => {
    const refused = await post(`${base}/hook`, "{}", {}, false);
    expect(refused.code).toBeNull();
    expect(hits).toEqual([]);
    const sent = await post(`${base}/hook`, '{"a":1}', { "webhook-id": "x" }, true);
    expect(sent).toEqual({ code: 200, response: "ok" });
    expect(hits).toEqual([{ path: "/hook", body: '{"a":1}' }]);
  });

  it("refuses link-local addresses, such as cloud metadata, even when private ones are allowed", async () => {
    const urls = [
      "http://169.254.169.254/latest/meta-data/",
      "http://2852039166/",
      "http://[::ffff:169.254.169.254]/",
      "http://[fe80::1]/",
    ];
    for (const url of urls)
      expect(await post(url, "{}", {}, true)).toEqual({
        code: null,
        response: "Refused: a link-local address.",
      });
    // A name is resolved first, not read as an address: "feast." isn't fe80::/10.
    const named = await post("http://feast.invalid/", "{}", {}, true);
    expect(named.response).not.toContain("link-local");
  });

  it("follows no redirect and keeps only the start of an answer", async () => {
    hits.length = 0;
    expect((await post(`${base}/redirect`, "{}", {}, true)).code).toBe(302);
    expect(hits.map((h) => h.path)).toEqual(["/redirect"]);
    const big = await post(`${base}/big`, "{}", {}, true);
    expect(big.code).toBe(200);
    expect(big.response.length).toBeLessThanOrEqual(RESPONSE_BYTES);
  });

  it("answers null for an address nobody listens on", async () => {
    const closed = await post("http://127.0.0.1:1/hook", "{}", {}, true);
    expect(closed.code).toBeNull();
  });
});
