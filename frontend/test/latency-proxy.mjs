// TCP proxy that simulates a phone's network between the browsers and Django (test/jam-latency.mjs):
//   node test/latency-proxy.mjs <listen port> <target port> [LAT ms each way, default 70] [SETUP RTTs, default 0] [IDLE s, default 0]
// - every chunk is delayed LAT ms in each direction (the same for HTTP and WebSocket frames);
// - SETUP: a NEW connection's first byte waits SETUP extra round trips (DNS + TCP + TLS on a real phone ≈ 3);
// - IDLE: a connection with no traffic for IDLE seconds is closed (carrier NAT / proxies drop quiet connections;
//   the browser then pays SETUP again for its next request).
import net from "node:net";
const [listen, target, lat = 70, setup = 0, idle = 0] = process.argv.slice(2).map(Number);
const pipe = (from, to, conn) => {
  from.on("data", (d) => {
    conn.seen = Date.now();
    const wait = lat + Math.max(0, conn.readyAt - Date.now());
    setTimeout(() => to.writable && to.write(d), wait);
  });
  from.on("end", () => setTimeout(() => to.end(), lat));
  from.on("error", () => to.destroy());
  from.on("close", () => setTimeout(() => to.destroy(), lat + 5));
};
net.createServer((c) => {
  c.setNoDelay(true);
  const conn = { readyAt: Date.now() + setup * 2 * lat, seen: Date.now() };
  const s = net.connect(target, "127.0.0.1");
  s.setNoDelay(true);
  pipe(c, s, conn);
  pipe(s, c, conn);
  if (idle > 0) {
    const t = setInterval(() => {
      if (Date.now() - conn.seen > idle * 1000) { c.destroy(); s.destroy(); }
    }, 500);
    c.on("close", () => clearInterval(t));
  }
}).listen(listen, "127.0.0.1", () => console.log(`latency proxy ${listen} -> ${target}: +${lat} ms each way, new connection +${setup} RTT, idle close ${idle || "never"} s`));
