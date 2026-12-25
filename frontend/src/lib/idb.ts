import type { MatchSnapshot } from '../types';

const DB_NAME = 'krikbuzz-offline';
const STORE_NAME = 'scorecards';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export interface CachedScorecard {
  snapshot: MatchSnapshot;
  savedAt: number;
}

export async function saveScorecardOffline(snapshot: MatchSnapshot): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ snapshot, savedAt: Date.now() }, snapshot.id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal in private browsing or restricted storage quotas.
  }
}

export async function loadScorecardOffline(matchId = 'demo'): Promise<CachedScorecard | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openDb();
    const result = await new Promise<CachedScorecard | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(matchId);
      req.onsuccess = () => resolve((req.result as CachedScorecard | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return result;
  } catch {
    return null;
  }
}
