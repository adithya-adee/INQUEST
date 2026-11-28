// Join a route onto a base URL without dropping the base's path
// (new URL("/x", "http://h/api/") would give http://h/x).
export function joinUrl(base: string, route: string): string {
  const u = new URL(base);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`unsupported URL ${base}`);
  u.pathname = `${u.pathname.replace(/\/+$/, "")}/${route.replace(/^\/+/, "")}`;
  u.search = "";
  u.hash = "";
  return u.toString();
}
