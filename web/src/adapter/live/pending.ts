/** Work that is committed and not shown yet, with its salt. It has to survive a reload: without the salt nobody can show the work and the deposit is lost. */
import type { Pending, PendingStore } from 'escrow-sdk/client'

const NAME = 'work', TABLE = 'pending'
let db: Promise<IDBDatabase> | null = null
const wait = <T>(r: IDBRequest<T>) => new Promise<T>((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error ?? new Error('storage failed')) })
const open = () => (db ??= new Promise<IDBDatabase>((yes, no) => {
  const r = indexedDB.open(NAME, 1)
  r.onupgradeneeded = () => { r.result.createObjectStore(TABLE, { keyPath: 'id' }) }
  r.onsuccess = () => { r.result.onclose = () => { db = null }; r.result.onversionchange = () => { r.result.close(); db = null }; yes(r.result) }
  r.onerror = () => no(r.error ?? new Error('storage failed')); r.onblocked = () => no(new Error('storage is busy'))
}).catch((e: unknown) => { db = null; throw e }))
/** Done when the browser has written it, not when it has promised to. */
async function write(f: (s: IDBObjectStore) => void) {
  const t = (await open()).transaction(TABLE, 'readwrite', { durability: 'strict' }), done = new Promise<void>((yes, no) => { t.oncomplete = () => yes(); t.onerror = t.onabort = () => no(t.error ?? new Error('storage failed')) })
  f(t.objectStore(TABLE)); await done
}
export function pendingStore(): PendingStore {
  return {
    // a browser without storage has nothing kept: reading must not break the account page
    list: async () => { try { return await wait((await open()).transaction(TABLE).objectStore(TABLE).getAll() as IDBRequest<Pending[]>) } catch { return [] } },
    put: async (p) => { try { await write((s) => { s.put(p) }) } catch (e) { throw new Error('This browser does not let the page keep the secret that is needed to show the work later. Leave private browsing and try again.', { cause: e }) } void navigator.storage?.persist?.().catch(() => {}) },
    remove: async (id) => { try { await write((s) => { s.delete(id) }) } catch { /* it is looked at again next time */ } },
  }
}
