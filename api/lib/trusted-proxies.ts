// The Render log of 2026-12-27 shows the X-Forwarded-For of a request with a
// forged value: "203.0.113.99,177.54.156.195, 172.71.234.25, 10.199.167.116".
// The client value stays on the left, Cloudflare adds the client address, the
// Render edge adds the Cloudflare address, and a Render proxy adds its 10.x
// address. "trust proxy 1" took that 10.x address, so every client shared each
// rate limit.
//
// Express reads the list from the right and stops at the 1st address that is
// not in these ranges. An unknown proxy makes its own address the key: clients
// can then share a limit, but no client can choose its key.
//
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

export const TRUSTED_PROXIES = ["loopback", "10.0.0.0/8", ...CLOUDFLARE];
