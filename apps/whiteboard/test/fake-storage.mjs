/* An in-memory host.storage with Canvas's rules: keys of 1-256 characters of
   [A-Za-z0-9._/-] with no empty, "." or ".." segment, values of at most 1 MiB
   of compact JSON, and (as on Cloud) at most `maxKeys` keys per scope. Values
   are copied in and out, like a real round trip. `fail(op, key)` may return an
   Error to reject that call with. */

const KEY = /^[A-Za-z0-9._/-]{1,256}$/;
const MAX_BYTES = 1024 * 1024;

export function fakeStorage({ maxKeys = 1000, fail = () => null } = {}) {
  const scopes = { user: new Map(), org: new Map() };
  const calls = [];
  const scopeOf = (options) => {
    const scope = options?.scope ?? "user";
    if (!(scope in scopes)) throw new Error(`bad scope ${scope}`);
    return scopes[scope];
  };
  const checkKey = (key) => {
    if (typeof key !== "string" || !KEY.test(key) || key.split("/").some((s) => s === "" || s === "." || s === "..")) {
      throw new Error(`App storage key ${JSON.stringify(key)} is invalid`);
    }
  };
  const run = async (op, key, options, body) => {
    calls.push([op, key, options?.scope ?? "user"]);
    const error = fail(op, key);
    if (error) throw error;
    return body(scopeOf(options));
  };
  const storage = {
    get: (key, options) => {
      checkKey(key);
      return run("get", key, options, (map) => (map.has(key) ? JSON.parse(map.get(key)) : null));
    },
    set: (key, value, options) => {
      checkKey(key);
      const json = JSON.stringify(value);
      const bytes = new TextEncoder().encode(json).length;
      if (bytes > MAX_BYTES) {
        return Promise.reject(new Error(`App storage values must be at most 1 MiB once JSON-encoded; this one is ${bytes} bytes.`));
      }
      return run("set", key, options, (map) => {
        if (!map.has(key) && map.size >= maxKeys) throw new Error(`App storage holds at most ${maxKeys} keys.`);
        map.set(key, json);
      });
    },
    delete: (key, options) => {
      checkKey(key);
      return run("delete", key, options, (map) => { map.delete(key); });
    },
    list: (prefix = "", options) => run("list", prefix, options, (map) => (
      [...map.keys()].filter((key) => key.startsWith(prefix)).sort()
    )),
  };
  const read = (key, scope = "user") => (scopes[scope].has(key) ? JSON.parse(scopes[scope].get(key)) : undefined);
  return { storage, calls, scopes, read };
}
