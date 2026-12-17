/**
 * Small in-memory IndexedDB subset used by storage regression tests.
 *
 * It implements only the operations SaveManager uses, with asynchronous
 * requests, structured-cloned records, atomic transactions, cursor deletion,
 * and deterministic request failure injection. No external packages or network.
 */

function makeDomError(name, message) {
  if (typeof DOMException !== 'undefined') return new DOMException(message, name);
  const error = new Error(message);
  error.name = name;
  return error;
}

function extractKey(storeDef, value) {
  if (storeDef.keyPath === null) {
    throw makeDomError('DataError', 'Store has no keyPath');
  }
  const key = value?.[storeDef.keyPath];
  if (typeof key !== 'string' && typeof key !== 'number') {
    throw makeDomError('DataError', `Missing keyPath ${storeDef.keyPath}`);
  }
  return key;
}

function matchesRange(value, range) {
  if (!range) return true;
  if (range.type === 'only') return value === range.value;
  if (range.type === 'bound') return value >= range.lower && value <= range.upper;
  return false;
}

class MemoryStoreDef {
  constructor(keyPath) {
    this.keyPath = keyPath;
    this.indexes = new Map();
    this.records = new Map();
  }
}

function createRequest() {
  return { result: undefined, error: null, onsuccess: null, onerror: null };
}

class MemoryIndexedDatabase {
  constructor(owner, memory) {
    this.owner = owner;
    this.memory = memory;
    this.version = memory.version;
    this.stores = memory.stores;
    this.closed = false;

    this.objectStoreNames = {
      contains: (name) => this.stores.has(name),
    };
    this.onversionchange = null;
    this.onclose = null;
  }

  createObjectStore(name, options = {}) {
    const def = new MemoryStoreDef(options.keyPath ?? null);
    this.stores.set(name, def);
    return {
      createIndex: (indexName, keyPath, { unique = false } = {}) => {
        def.indexes.set(indexName, { keyPath, unique });
        return { name: indexName, keyPath, unique };
      },
      indexNames: { contains: (indexName) => def.indexes.has(indexName) },
    };
  }

  transaction(storeNames, mode = 'readonly') {
    if (this.closed) {
      throw makeDomError('InvalidStateError', 'The database connection is closing');
    }
    const names = Array.isArray(storeNames) ? [...storeNames] : [storeNames];
    for (const name of names) {
      if (!this.stores.has(name)) {
        throw makeDomError('NotFoundError', `Object store ${name} not found`);
      }
    }
    return new MemoryTransaction(this, names, mode);
  }

  close() {
    this.closed = true;
  }
}

class MemoryTransaction {
  constructor(database, storeNames, mode) {
    this.database = database;
    this.storeNames = storeNames;
    this.mode = mode;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
    this.error = null;
    this._active = 0;
    this._staged = [];
    this._aborted = false;
    this._finished = false;
    this._finishScheduled = false;
  }

  objectStore(name) {
    if (!this.storeNames.includes(name)) {
      throw makeDomError('NotFoundError', `Object store ${name} is not in this transaction`);
    }
    return new MemoryObjectStore(this, name);
  }

  abort() {
    this._abort(null);
  }

  _takeFailure(storeName, operation) {
    return this.database.owner._takeFailure(storeName, operation);
  }

  _read(storeName, key) {
    const def = this.database.stores.get(storeName);
    let value = def.records.get(key);
    for (const op of this._staged) {
      if (op.storeName !== storeName || op.key !== key) continue;
      value = op.type === 'put' ? op.value : undefined;
    }
    return value === undefined ? undefined : structuredClone(value);
  }

  _readAll(storeName) {
    const def = this.database.stores.get(storeName);
    const keys = new Set(def.records.keys());
    for (const op of this._staged) {
      if (op.storeName === storeName) keys.add(op.key);
    }
    const out = [];
    for (const key of keys) {
      const value = this._read(storeName, key);
      if (value !== undefined) out.push(value);
    }
    return out;
  }

  _stageDelete(storeName, key) {
    this._staged.push({ type: 'delete', storeName, key });
  }

  _failRequest(req, error) {
    if (this._aborted || this._finished) return;
    this._aborted = true;
    this.error = error;
    req.error = error;
    this._staged.length = 0;
    req.onerror?.({ target: req });
    this.onerror?.({ target: this });
    this.onabort?.({ target: this });
  }

  _abort(error) {
    if (this._aborted || this._finished) return;
    const failure = error ?? this.error ?? makeDomError('AbortError', 'Transaction aborted');
    this._aborted = true;
    this.error = failure;
    this._staged.length = 0;
    setImmediate(() => {
      this.onerror?.({ target: this });
      this.onabort?.({ target: this });
    });
  }

  _maybeFinish() {
    if (this._aborted || this._finished || this._active > 0 || this._finishScheduled) return;
    this._finishScheduled = true;
    setImmediate(() => {
      this._finishScheduled = false;
      if (this._aborted || this._finished || this._active > 0) return;
      for (const op of this._staged) {
        const def = this.database.stores.get(op.storeName);
        if (op.type === 'put') {
          def.records.set(op.key, structuredClone(op.value));
        } else {
          def.records.delete(op.key);
        }
      }
      this._staged.length = 0;
      this._finished = true;
      this.oncomplete?.({ target: this });
    });
  }
}

class MemoryObjectStore {
  constructor(tx, storeName) {
    this.tx = tx;
    this.storeName = storeName;
  }

  _def() {
    return this.tx.database.stores.get(this.storeName);
  }

  get(key) {
    const req = createRequest();
    const failure = this.tx._takeFailure(this.storeName, 'get');
    this.tx._active++;
    setImmediate(() => {
      if (this.tx._aborted || this.tx._finished) return;
      if (failure) {
        this.tx._failRequest(req, failure);
        return;
      }
      try {
        req.result = this.tx._read(this.storeName, key);
        req.onsuccess?.({ target: req });
        this.tx._active--;
        this.tx._maybeFinish();
      } catch (err) {
        this.tx._failRequest(req, err);
      }
    });
    return req;
  }

  getAll() {
    const req = createRequest();
    const failure = this.tx._takeFailure(this.storeName, 'getAll');
    this.tx._active++;
    setImmediate(() => {
      if (this.tx._aborted || this.tx._finished) return;
      if (failure) {
        this.tx._failRequest(req, failure);
        return;
      }
      req.result = this.tx._readAll(this.storeName);
      req.onsuccess?.({ target: req });
      this.tx._active--;
      this.tx._maybeFinish();
    });
    return req;
  }

  put(value) {
    const req = createRequest();
    const failure = this.tx._takeFailure(this.storeName, 'put');
    const def = this._def();
    const tx = this.tx;
    tx._active++;
    setImmediate(() => {
      if (tx._aborted || tx._finished) return;
      if (failure) {
        tx._failRequest(req, failure);
        return;
      }
      try {
        const key = extractKey(def, value);
        const clone = structuredClone(value);
        tx._staged.push({ type: 'put', storeName: this.storeName, key, value: clone });
        req.result = key;
        req.onsuccess?.({ target: req });
        tx._active--;
        tx._maybeFinish();
      } catch (err) {
        tx._failRequest(req, err);
      }
    });
    return req;
  }

  delete(key) {
    const req = createRequest();
    const failure = this.tx._takeFailure(this.storeName, 'delete');
    const tx = this.tx;
    tx._active++;
    setImmediate(() => {
      if (tx._aborted || tx._finished) return;
      if (failure) {
        tx._failRequest(req, failure);
        return;
      }
      tx._stageDelete(this.storeName, key);
      req.onsuccess?.({ target: req });
      tx._active--;
      tx._maybeFinish();
    });
    return req;
  }

  get indexNames() {
    return { contains: (name) => this._def().indexes.has(name) };
  }

  index(name) {
    if (!this._def().indexes.has(name)) {
      throw makeDomError('NotFoundError', `Index ${name} not found`);
    }
    return new MemoryIndex(this, name);
  }

  openCursor(range = null) {
    return this._openCursor(null, range);
  }

  _openCursor(indexName, range) {
    const req = createRequest();
    const failure = this.tx._takeFailure(this.storeName, 'openCursor');
    const tx = this.tx;
    const def = this._def();
    tx._active++;

    const candidates = [];
    for (const [primaryKey, value] of def.records.entries()) {
      let valueForKey = primaryKey;
      if (indexName !== null) {
        const indexDef = def.indexes.get(indexName);
        valueForKey = value[indexDef.keyPath];
      }
      if (matchesRange(valueForKey, range)) candidates.push(primaryKey);
    }

    let position = 0;
    const deliver = () => {
      if (tx._aborted || tx._finished) return;
      if (failure) {
        tx._failRequest(req, failure);
        return;
      }
      while (position < candidates.length) {
        const primaryKey = candidates[position++];
        const value = tx._read(this.storeName, primaryKey);
        if (value === undefined) continue;
        let continued = false;
        const cursor = {
          value,
          primaryKey,
          key: primaryKey,
          delete: () => {
            tx._stageDelete(this.storeName, primaryKey);
            return createRequest();
          },
          continue: () => {
            if (continued) throw makeDomError('InvalidStateError', 'Cursor already continued');
            continued = true;
            setImmediate(deliver);
            return req;
          },
        };
        req.result = cursor;
        req.onsuccess?.({ target: req });
        if (!continued) {
          // The SaveManager cursor always continues; keep the transaction alive if a caller does not.
          continued = true;
          setImmediate(deliver);
        }
        return;
      }
      req.result = null;
      req.onsuccess?.({ target: req });
      tx._active--;
      tx._maybeFinish();
    };

    setImmediate(deliver);
    return req;
  }
}

class MemoryIndex {
  constructor(store, indexName) {
    this.store = store;
    this.indexName = indexName;
  }

  openCursor(range = null) {
    return this.store._openCursor(this.indexName, range);
  }
}

export class FakeIDBKeyRange {
  static only(value) {
    return { type: 'only', value };
  }

  static bound(lower, upper) {
    return { type: 'bound', lower, upper };
  }
}

export class MemoryIndexedDB {
  constructor() {
    this.databases = new Map();
    this.failures = [];
    this.openFailure = null;
  }

  failNextOperation(storeName, operation, error = makeDomError('UnknownError', `${operation} failed`)) {
    this.failures.push({ storeName, operation, error });
  }

  failNextOpen(error = makeDomError('UnknownError', 'open failed')) {
    this.openFailure = error;
  }

  _takeFailure(storeName, operation) {
    const index = this.failures.findIndex(
      (entry) => entry.storeName === storeName && entry.operation === operation,
    );
    if (index === -1) return null;
    return this.failures.splice(index, 1)[0].error;
  }

  _ensureSchema(name = 'webcraft_db') {
    let mem = this.databases.get(name);
    if (!mem) {
      mem = { name, version: 1, stores: new Map() };
      this.databases.set(name, mem);
    }
    if (!mem.stores.has('worlds')) {
      mem.stores.set('worlds', new MemoryStoreDef('id'));
    }
    if (!mem.stores.has('chunks')) {
      const chunks = new MemoryStoreDef('key');
      chunks.indexes.set('by_world', { keyPath: 'worldId', unique: false });
      mem.stores.set('chunks', chunks);
    }
    return mem;
  }

  open(name, version) {
    const req = createRequest();
    req.onupgradeneeded = null;
    req.onblocked = null;
    const failure = this.openFailure;
    this.openFailure = null;

    setImmediate(() => {
      if (failure) {
        req.error = failure;
        req.onerror?.({ target: req });
        return;
      }
      let mem = this.databases.get(name);
      if (!mem) {
        mem = { name, version: 0, stores: new Map() };
        this.databases.set(name, mem);
      }
      if (version < mem.version) {
        req.error = makeDomError('VersionError', 'The requested version is lower than the existing version');
        req.onerror?.({ target: req });
        return;
      }
      const connection = new MemoryIndexedDatabase(this, mem);
      req.result = connection;
      if (version > mem.version) {
        const oldVersion = mem.version;
        mem.version = version;
        try {
          req.onupgradeneeded?.({ target: req, oldVersion, newVersion: version });
        } catch (err) {
          req.error = err;
          req.onerror?.({ target: req });
          return;
        }
      }
      req.onsuccess?.({ target: req });
    });
    return req;
  }

  seedWorld(value, explicitKey) {
    const mem = this._ensureSchema();
    const def = mem.stores.get('worlds');
    def.records.set(explicitKey ?? extractKey(def, value), structuredClone(value));
  }

  seedChunk(value) {
    const mem = this._ensureSchema();
    const def = mem.stores.get('chunks');
    def.records.set(extractKey(def, value), structuredClone(value));
  }

  rawRecord(storeName, key, databaseName = 'webcraft_db') {
    const mem = this._ensureSchema(databaseName);
    const value = mem.stores.get(storeName)?.records.get(key);
    return value === undefined ? undefined : structuredClone(value);
  }

  rawRecords(storeName, databaseName = 'webcraft_db') {
    const mem = this._ensureSchema(databaseName);
    const def = mem.stores.get(storeName);
    return def ? Array.from(def.records.values(), (value) => structuredClone(value)) : [];
  }

  deleteRaw(storeName, key) {
    const mem = this._ensureSchema();
    mem.stores.get(storeName)?.records.delete(key);
  }
}
