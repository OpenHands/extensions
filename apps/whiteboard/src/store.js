/* Whiteboard persistence.

   With Canvas App storage (host.storage, on local and Cloud backends), boards
   are personal: they live in the "user" scope under these keys:

   - boards/<id>/meta: { title, createdAt, updatedAt, archived? };
   - boards/<id>/scene: the board's Excalidraw document, with its `files`
     (embedded images) replaced by `fileIds`, the ids of those images;
   - boards/<id>/files/<fileId>: one embedded image (Excalidraw's file record);
   - legacy-import: { importedAt, skipped }, written once the boards that
     earlier versions saved on a local Agent Server (below) have been copied.
     `skipped` lists the boards that could not be copied, with the reason.

   A value holds at most 1 MiB of JSON, so each image has its own key and is
   written once; a drawing or an image over that limit is refused with an
   error instead of being cut down. Cloud keeps at most 1000 keys and 25 MiB
   per user and App: a board takes two keys plus one per image it shows, and
   the key of an image removed from a board is deleted by the next save.

   On a Canvas without App storage, boards stay files on the owning Agent
   Server, each a directory below
   <agent-server-home>/.openhands/apps/whiteboard/boards/<id>/ holding:

   - board.excalidraw: a standard Excalidraw document, so it can be opened in
     excalidraw.com or read by an agent working on the same server;
   - meta.json: { title, createdAt, updatedAt, archived? }.

   A directory per board, rather than one shared index, is dictated by the
   file API: it can list subdirectories (search_subdirs) but not files, and it
   has no delete, rename or conditional write. Listing the directories keeps
   the disk the only source of truth, and two tabs creating boards never write
   the same document. Storage keeps the same shape (a meta key per board, no
   index) for the same reason.

   Board ids are stable; renaming only changes the title, and "archive" hides
   a board without deleting anything. The App never reads Canvas credentials. */

const STORE_SUBPATH = ".openhands/apps/whiteboard/boards";
const IMPORT_KEY = "legacy-import";
const MAX_VALUE_BYTES = 1024 * 1024;
export const BOARD_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Excalidraw names images by a SHA-1 hex digest or a 40-character nanoid.
const FILE_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_TITLE_LENGTH = 80;

/** A board's content cannot be stored as it is; retrying will not help. */
class BoardContentError extends Error {}

export function isNotFound(err) {
  const status = err?.status ?? err?.response?.status;
  if (status === 404) return true;
  return /\b404\b|not found/i.test(err?.message || "");
}

/** "sprint-plan" -> "Sprint plan": the title of a board with no metadata. */
export function titleFromId(id) {
  const words = id.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function normalizeTitle(title) {
  return String(title ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_LENGTH);
}

/** A new, URL-safe board id derived from its title. */
export function newBoardId(title, random = Math.random) {
  const slug = normalizeTitle(title)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const suffix = Math.floor(random() * 36 ** 4).toString(36).padStart(4, "0");
  return `${slug || "board"}-${suffix}`;
}

function checkBoardId(id) {
  if (!BOARD_ID.test(id)) throw new Error(`Invalid board id: ${id}`);
}

/** Stored metadata with defaults for boards that have none (or bad values). */
function normalizeMeta(id, meta) {
  return {
    id,
    title: normalizeTitle(meta?.title) || titleFromId(id),
    createdAt: typeof meta?.createdAt === "string" ? meta.createdAt : null,
    updatedAt: typeof meta?.updatedAt === "string" ? meta.updatedAt : null,
    archived: meta?.archived === true,
  };
}

function checkScene(id, scene) {
  if (!scene || scene.type !== "excalidraw" || !Array.isArray(scene.elements)) {
    throw new BoardContentError(`Board ${id} is not an Excalidraw document.`);
  }
}

function checkSize(value, describe) {
  const bytes = new TextEncoder().encode(JSON.stringify(value)).length;
  if (bytes > MAX_VALUE_BYTES) {
    throw new BoardContentError(describe(`${(bytes / MAX_VALUE_BYTES).toFixed(1)} MiB`));
  }
}

/* Boards as files on the Agent Server (Canvas without App storage), and the
   source of the one-time copy into App storage on local backends. */
class FileBoards {
  constructor(host) {
    this.host = host;
    this.rootPromise = null;
  }

  /** Absolute boards directory, resolved from the server's home once. */
  root() {
    if (!this.rootPromise) {
      this.rootPromise = this.host.agentServer
        .request({ path: "/api/file/home" })
        .then((res) => {
          const home = (typeof res === "string" ? JSON.parse(res) : res)?.home;
          if (typeof home !== "string" || !home.startsWith("/")) {
            throw new Error("The Agent Server did not report an absolute home directory.");
          }
          return `${home.replace(/\/+$/, "")}/${STORE_SUBPATH}`;
        })
        .catch((err) => {
          this.rootPromise = null;
          throw err;
        });
    }
    return this.rootPromise;
  }

  async boardDir(id) {
    checkBoardId(id);
    return `${await this.root()}/${id}`;
  }

  /** Parsed JSON at `path`, or null when the file does not exist. */
  async readJson(path) {
    let raw;
    try {
      // The file API sends no Cache-Control; never reuse a stale document.
      raw = await this.host.agentServer.request({
        path: `/api/file/download?path=${encodeURIComponent(path)}&_=${Date.now()}`,
        headers: { "Cache-Control": "no-cache" },
      });
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
    // The file API serves files as octet-stream, so Canvas hands back text.
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  }

  async writeJson(id, name, value) {
    const dir = await this.boardDir(id);
    await this.host.agentServer.request({
      method: "POST",
      path: `/api/file/create_directory?path=${encodeURIComponent(dir)}`,
    });
    const form = new FormData();
    form.append("file", new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }), name);
    await this.host.agentServer.request({
      method: "POST",
      path: `/api/file/upload?path=${encodeURIComponent(`${dir}/${name}`)}`,
      body: form,
    });
  }

  /** Ids of every board directory, archived ones included. */
  async ids() {
    const root = await this.root();
    const ids = [];
    let pageId = null;
    do {
      const query = new URLSearchParams({ path: root, limit: "100", _: Date.now() });
      if (pageId) query.set("page_id", pageId);
      let page;
      try {
        page = await this.host.agentServer.request({
          path: `/api/file/search_subdirs?${query}`,
          headers: { "Cache-Control": "no-cache" },
        });
      } catch (err) {
        if (isNotFound(err)) return [];
        throw err;
      }
      if (typeof page === "string") page = JSON.parse(page);
      for (const item of page?.items ?? []) {
        if (BOARD_ID.test(item?.name)) ids.push(item.name);
      }
      pageId = page?.next_page_id || null;
    } while (pageId);
    return ids;
  }

  async getMeta(id) {
    return this.readJson(`${await this.boardDir(id)}/meta.json`);
  }

  async putMeta(id, meta) {
    await this.writeJson(id, "meta.json", meta);
  }

  async getScene(id) {
    return this.readJson(`${await this.boardDir(id)}/board.excalidraw`);
  }

  async putScene(id, scene) {
    await this.writeJson(id, "board.excalidraw", scene);
  }
}

const boardKey = (id, name) => {
  checkBoardId(id);
  const key = `boards/${id}/${name}`;
  // Canvas refuses keys over 256 characters; only a board from disk can be that long.
  if (key.length > 256) throw new BoardContentError("Its id is too long for an App storage key.");
  return key;
};
const fileKey = (id, fileId) => boardKey(id, `files/${fileId}`);
const BOARD_KEY = /^boards\/([^/]+)\/(?:meta|scene)$/;

/** The status of an Agent Server refusal that retrying will not change, else null. */
function refusedStatus(err) {
  const status = err?.status ?? err?.response?.status;
  return status >= 400 && status < 500 && ![401, 408, 429].includes(status) ? status : null;
}

/* Boards in Canvas App storage. `legacy` (FileBoards on a local backend, else
   null) is copied in once before the first read or write. */
class StorageBoards {
  constructor(storage, legacy) {
    this.storage = storage;
    this.legacy = legacy;
    this.importing = null;
    this.skipped = [];
    // Board id -> ids of the images stored under it, learnt by loading it.
    this.storedFiles = new Map();
  }

  ready() {
    if (!this.legacy) return Promise.resolve();
    this.importing ??= this.importLegacy().catch((err) => {
      this.importing = null;
      throw err;
    });
    return this.importing;
  }

  /** Whether the copy has been recorded, by this tab or another. */
  async imported() {
    const done = await this.storage.get(IMPORT_KEY);
    if (done) this.skipped = Array.isArray(done.skipped) ? done.skipped : [];
    return Boolean(done);
  }

  /* Copies every board on disk that storage does not hold yet, then records
     the copy so it never runs again. A board that cannot be stored, or whose
     files the Agent Server refuses to read, is listed in `skipped` (its files
     stay on disk); any other failure aborts the copy, which the next attempt
     resumes. Another tab may be copying too: once it has recorded the copy,
     its boards may have been edited, so this copy stops before the next
     board instead of overwriting them. */
  async importLegacy() {
    if (await this.imported()) return;
    // Meta is written last, so a board without it was cut short: copy it again.
    const present = await this.storage.list("boards/");
    const skipped = [];
    for (const id of await this.legacy.ids()) {
      let title = titleFromId(id);
      try {
        if (present.includes(boardKey(id, "meta"))) continue;
        let meta = null;
        let scene;
        try {
          try {
            meta = await this.legacy.getMeta(id);
          } catch (err) {
            if (!(err instanceof SyntaxError)) throw err;
          }
          scene = await this.legacy.getScene(id);
        } catch (err) {
          if (err instanceof SyntaxError) throw new BoardContentError(`Board ${id} is not an Excalidraw document.`);
          const status = refusedStatus(err);
          if (status) throw new BoardContentError(`The Agent Server refused to read its files (HTTP ${status}).`);
          throw err;
        }
        const { id: _, ...stored } = normalizeMeta(id, meta);
        title = stored.title;
        if (!stored.archived) delete stored.archived;
        if (await this.imported()) return;
        if (scene !== null) {
          checkScene(id, scene);
          await this.writeScene(id, scene);
        }
        await this.storage.set(boardKey(id, "meta"), stored);
      } catch (err) {
        if (!(err instanceof BoardContentError)) throw err;
        skipped.push({ id, title, reason: err.message });
      }
    }
    await this.storage.set(IMPORT_KEY, { importedAt: new Date().toISOString(), skipped });
    this.skipped = skipped;
  }

  async ids() {
    await this.ready();
    const ids = new Set();
    for (const key of await this.storage.list("boards/")) {
      const id = BOARD_KEY.exec(key)?.[1];
      if (BOARD_ID.test(id ?? "")) ids.add(id);
    }
    return [...ids];
  }

  async getMeta(id) {
    await this.ready();
    return this.storage.get(boardKey(id, "meta"));
  }

  async putMeta(id, meta) {
    await this.ready();
    await this.storage.set(boardKey(id, "meta"), meta);
  }

  async getScene(id) {
    await this.ready();
    const prefix = fileKey(id, "");
    const [stored, keys] = await Promise.all([this.storage.get(boardKey(id, "scene")), this.storage.list(prefix)]);
    // Every image key of the board, also those another tab's save left
    // behind, so the next save deletes the keys its scene does not name.
    this.storedFiles.set(id, new Set(keys.map((key) => key.slice(prefix.length)).filter((fileId) => FILE_ID.test(fileId))));
    if (stored === null) return null;
    const { fileIds, ...scene } = stored;
    const ids = (Array.isArray(fileIds) ? fileIds : []).filter((fileId) => FILE_ID.test(fileId));
    const records = await Promise.all(ids.map((fileId) => this.storage.get(fileKey(id, fileId))));
    // An image whose key is missing shows as Excalidraw's broken-image placeholder.
    scene.files = {};
    ids.forEach((fileId, i) => {
      if (records[i]) scene.files[fileId] = records[i];
    });
    return scene;
  }

  async putScene(id, scene) {
    await this.ready();
    await this.writeScene(id, scene);
  }

  /* Writes new images first and the scene last, so a stored scene never
     names an image that was not written; images it no longer names are
     deleted afterwards. Every key and size is checked before anything is
     written. */
  async writeScene(id, scene) {
    checkBoardId(id);
    const { files, ...rest } = scene;
    const images = files ?? {};
    const fileIds = Object.keys(images).sort();
    const bad = fileIds.find((fileId) => !FILE_ID.test(fileId));
    if (bad) throw new BoardContentError(`An image on this board has an id that cannot be stored (${bad}).`);
    for (const fileId of fileIds) fileKey(id, fileId);
    const stored = { ...rest, fileIds };
    checkSize(stored, (size) => (
      `This drawing is ${size} without its images, over the 1 MiB that App storage keeps per board. Move part of it to another board.`
    ));
    if (!this.storedFiles.has(id)) this.storedFiles.set(id, new Set());
    const saved = this.storedFiles.get(id);
    const added = fileIds.filter((fileId) => !saved.has(fileId));
    for (const fileId of added) {
      checkSize(images[fileId], (size) => (
        `An image on this board is ${size}, over the 1 MiB that App storage keeps per image. Remove it or insert a smaller one.`
      ));
    }
    await Promise.all(added.map(async (fileId) => {
      await this.storage.set(fileKey(id, fileId), images[fileId]);
      saved.add(fileId);
    }));
    await this.storage.set(boardKey(id, "scene"), stored);
    await Promise.all([...saved].filter((fileId) => !fileIds.includes(fileId)).map(async (fileId) => {
      await this.storage.delete(fileKey(id, fileId));
      saved.delete(fileId);
    }));
  }

  /** Boards on disk that could not be copied: [{ id, title, reason }]. */
  async notImported() {
    await this.ready();
    return this.skipped;
  }
}

export class BoardStore {
  constructor(host) {
    // On Cloud there is no Agent Server file API to copy boards from.
    this.boards = host.storage
      ? new StorageBoards(host.storage, host.backend?.kind === "local" ? new FileBoards(host) : null)
      : new FileBoards(host);
    this.metadataWrites = new Map();
  }

  /** Visible boards, most recently updated first. */
  async list() {
    const boards = await Promise.all((await this.boards.ids()).map((id) => this.readMeta(id)));
    return boards
      .filter((board) => !board.archived)
      .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || "") || a.title.localeCompare(b.title));
  }

  /** Board metadata; boards without (valid) metadata get defaults. */
  async readMeta(id) {
    let meta = null;
    try {
      meta = await this.boards.getMeta(id);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
    return normalizeMeta(id, meta);
  }

  /** Read-modify-write of the metadata; returns the stored metadata. */
  async updateMeta(id, changes) {
    const previous = this.metadataWrites.get(id) ?? Promise.resolve();
    const write = previous.catch(() => {}).then(async () => {
      const { id: _, ...current } = await this.readMeta(id);
      const next = { ...current, ...changes };
      if (!next.archived) delete next.archived;
      await this.boards.putMeta(id, next);
      return { id, ...next };
    });
    this.metadataWrites.set(id, write);
    try {
      return await write;
    } finally {
      if (this.metadataWrites.get(id) === write) this.metadataWrites.delete(id);
    }
  }

  async create(title) {
    const name = normalizeTitle(title) || "Untitled board";
    const now = new Date().toISOString();
    return this.updateMeta(newBoardId(name), { title: name, createdAt: now, updatedAt: now });
  }

  async rename(id, title) {
    const name = normalizeTitle(title);
    if (!name) throw new Error("A board needs a name.");
    return this.updateMeta(id, { title: name });
  }

  async archive(id) {
    return this.updateMeta(id, { archived: true });
  }

  /** The stored scene, or null when the board has never been saved. */
  async load(id) {
    const scene = await this.boards.getScene(id);
    if (scene !== null) checkScene(id, scene);
    return scene;
  }

  /** Writes `json` (a serialized .excalidraw document) as the board. */
  async save(id, json) {
    await this.boards.putScene(id, JSON.parse(json));
  }

  /** Boards a local Agent Server holds that App storage could not take. */
  async notImported() {
    return (await this.boards.notImported?.()) ?? [];
  }
}
