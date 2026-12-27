import { BlockList, isIP } from "node:net";

// The Render log of 2026-12-27 shows the X-Forwarded-For of a request with a
// forged value: "203.0.113.99,177.54.156.195, 172.71.234.25, 10.199.167.116".
// The client value stays on the left, Cloudflare adds the client address, the
// Render edge adds the Cloudflare address, and a Render proxy adds its 10.x
// address. The socket address is 127.0.0.1. "trust proxy 1" took the 10.x
// address, so every client shared each rate limit.
//
// Express asks about each hop from the right, starting at the socket, and
// stops at the 1st hop that is not trusted. Each hop has its own range. A
// list that trusts Cloudflare at any hop lets a Cloudflare Worker choose its
// key: the Worker sends from a Cloudflare address and puts any value on its
// left. With 1 Cloudflare hop, the Worker address is the key. A request that
// does not come through Cloudflare stops at the address the Render edge saw.
// Cloudflare ranges: https://api.cloudflare.com/client/v4/ips on 2026-12-27.
const CLOUDFLARE = [
	"173.245.48.0/20",
	"103.21.244.0/22",
	"103.22.200.0/22",
	"103.31.4.0/22",
	"141.101.64.0/18",
	"108.162.192.0/18",
	"190.93.240.0/20",
	"188.114.96.0/20",
	"197.234.240.0/22",
	"198.41.128.0/17",
	"162.158.0.0/15",
	"104.16.0.0/13",
	"104.24.0.0/14",
	"172.64.0.0/13",
	"131.0.72.0/22",
	"2400:cb00::/32",
	"2606:4700::/32",
	"2803:f800::/32",
	"2405:b500::/32",
	"2405:8100::/32",
	"2a06:98c0::/29",
	"2c0f:f248::/32",
];

function blockList(ranges: string[]): BlockList {
	const list = new BlockList();
	for (const range of ranges) {
		const [address, prefix] = range.split("/");
		list.addSubnet(address, Number(prefix), isIP(address) === 6 ? "ipv6" : "ipv4");
	}
	return list;
}

const HOPS = [
	blockList(["127.0.0.0/8", "::1/128"]),
	blockList(["10.0.0.0/8"]),
	blockList(CLOUDFLARE),
];

export function trustRenderAndCloudflare(address: string, hop: number): boolean {
	const family = isIP(address);
	const list = HOPS[hop];
	if (family === 0 || list === undefined) return false;
	return list.check(address, family === 6 ? "ipv6" : "ipv4");
}
