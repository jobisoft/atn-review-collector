/*
 * IndexedDB of the collector.
 *   items: one per add-on that waits in a review queue, key = slug (as in the address).
 *   files: the downloaded files, key = "slug|role", index "slug".
 *   meta:  small values (time of the last refresh, ...), key = name.
 */
const NAME = "atn-review-collector";

let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("items", { keyPath: "slug" });
        db.createObjectStore("files", { keyPath: "id" }).createIndex("slug", "slug");
        db.createObjectStore("meta", { keyPath: "key" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

const wrap = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function store(name, mode = "readonly") {
  return (await open()).transaction(name, mode).objectStore(name);
}

export async function getAll(name) {
  return wrap((await store(name)).getAll());
}
export async function get(name, key) {
  return wrap((await store(name)).get(key));
}
export async function put(name, value) {
  return wrap((await store(name, "readwrite")).put(value));
}
export async function del(name, key) {
  return wrap((await store(name, "readwrite")).delete(key));
}
export async function filesOf(slug) {
  return wrap((await store("files")).index("slug").getAll(slug));
}
export async function deleteFilesOf(slug) {
  const s = await store("files", "readwrite");
  const keys = await wrap(s.index("slug").getAllKeys(slug));
  await Promise.all(keys.map((k) => wrap(s.delete(k))));
}
export async function wipe() {
  const db = await open();
  const tx = db.transaction(["items", "files", "meta"], "readwrite");
  for (const n of ["items", "files", "meta"]) {
    tx.objectStore(n).clear();
  }
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
export const getMeta = async (key) => (await get("meta", key))?.value;
export const setMeta = (key, value) => put("meta", { key, value });
