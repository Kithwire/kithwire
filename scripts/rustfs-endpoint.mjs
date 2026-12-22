// Container network namespaces use the server's listening port, not a port
// published on the host. Only translate loopback endpoints; remote S3 URLs
// should keep their configured host, scheme, path and port.
function listeningPort(args = []) {
  const index = args.findIndex((arg) => arg === "--address");
  const address =
    index >= 0
      ? args[index + 1]
      : args.find((arg) => arg.startsWith("--address="))?.slice(10);
  return address?.split(":").at(-1);
}

export function rustfsEndpoint(endpoint, { container, hostAlias } = {}) {
  const url = new URL(endpoint || "http://localhost:9000");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!loopback) return url.href.replace(/\/$/, "");
  if (container) {
    const configuredPort =
      url.port || (url.protocol === "https:" ? "443" : "80");
    const published = Object.entries(container.ports || {}).find(
      ([, bindings]) =>
        bindings?.some(({ HostPort }) => HostPort === configuredPort),
    );
    if (published) url.port = published[0].split("/")[0];
    // Without an explicit endpoint, honor a custom RustFS listen address too.
    else if (!endpoint) {
      url.port = listeningPort(container.args || []) || url.port;
    }
    url.hostname = url.hostname.replace("localhost", "127.0.0.1");
  } else if (hostAlias) url.hostname = hostAlias;
  return url.href.replace(/\/$/, "");
}
