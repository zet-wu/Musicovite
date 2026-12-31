export interface CatalogSnapshot {
    version: string;
    hash: string;
    text: string;
    checkedAt: number;
}

// 每个来源一条记录，目录与版本在同一个事务中替换。
export async function catalogCache(id: string, snapshot?: CatalogSnapshot): Promise<CatalogSnapshot | undefined> {
    if (typeof indexedDB === 'undefined') return;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('musicovite-lyrics-catalogs', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('catalogs');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
    try {
        return await new Promise<CatalogSnapshot | undefined>((resolve, reject) => {
            const tx = db.transaction('catalogs', snapshot ? 'readwrite' : 'readonly');
            const store = tx.objectStore('catalogs');
            const request = snapshot ? store.put(snapshot, id) : store.get(id);
            tx.oncomplete = () => resolve(snapshot ?? request.result);
            tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}
