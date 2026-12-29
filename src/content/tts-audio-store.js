/**
 * NovelLens AI — IndexedDB Chapter Audio Cache & MP3 Exporter (v2.4.3).
 * Stores synthesized TTS chunks per (accountScope, chapterUrl, voice, roleMode)
 * so users can replay chapters offline (0ms, no RTX GPU needed) and download
 * the full chapter as a single .mp3 file.
 */
(() => {
  if (window.NovelLensTtsAudioStore) return;

  const DB_NAME = 'novellens_tts_audio_v1';
  const DB_VERSION = 1;
  const STORE_CHUNKS = 'chunks';
  const STORE_CHAPTERS = 'chapters';
  const MAX_CACHED_CHAPTERS = 25;

  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
          const cs = db.createObjectStore(STORE_CHUNKS, { keyPath: 'id' });
          cs.createIndex('by_chapter', 'chapterKey', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_CHAPTERS)) {
          db.createObjectStore(STORE_CHAPTERS, { keyPath: 'chapterKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Failed to open audio DB'));
    });
    return dbPromise;
  }

  function dataUrlToUint8Array(dataUrl) {
    const str = String(dataUrl || '');
    const comma = str.indexOf(',');
    if (comma < 0) return new Uint8Array(0);
    const b64 = str.slice(comma + 1);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function buildChapterKey({ accountScope = 'guest', url = window.location.href, voice = '', roleMode = 'single', dialogueVoice = '' } = {}) {
    const cleanUrl = String(url || '').split('#')[0];
    const voiceKey = roleMode === 'dialogue' ? `${voice}|dlg:${dialogueVoice}` : voice;
    return `${accountScope || 'guest'}::${cleanUrl}::${voiceKey}`;
  }

  async function pruneOldChaptersIfNeeded(db) {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction([STORE_CHAPTERS, STORE_CHUNKS], 'readwrite');
        const chapStore = tx.objectStore(STORE_CHAPTERS);
        const chunkStore = tx.objectStore(STORE_CHUNKS);
        const getAllReq = chapStore.getAll();
        getAllReq.onsuccess = () => {
          const all = Array.isArray(getAllReq.result) ? getAllReq.result : [];
          if (all.length <= MAX_CACHED_CHAPTERS) return;
          all.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
          const toDelete = all.slice(0, all.length - MAX_CACHED_CHAPTERS);
          const idx = chunkStore.index('by_chapter');
          for (const ch of toDelete) {
            chapStore.delete(ch.chapterKey);
            const keyRange = IDBKeyRange.only(ch.chapterKey);
            const curReq = idx.openCursor(keyRange);
            curReq.onsuccess = () => {
              const cursor = curReq.result;
              if (cursor) {
                cursor.delete();
                cursor.continue();
              }
            };
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  function sendBgAsync(action, payload) {
    return new Promise((resolve) => {
      if (!chrome?.runtime?.sendMessage) {
        resolve(null);
        return;
      }
      chrome.runtime.sendMessage({ action, payload }, (res) => {
        if (chrome.runtime.lastError || !res?.ok) {
          resolve(null);
        } else {
          resolve(res.data || null);
        }
      });
    });
  }

  const r2MissChapters = new Set();

  async function getChunk(chapterKey, chunkIndex) {
    try {
      const db = await openDb();
      const localHit = await new Promise((resolve) => {
        const tx = db.transaction(STORE_CHUNKS, 'readonly');
        const req = tx.objectStore(STORE_CHUNKS).get(`${chapterKey}#${chunkIndex}`);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      if (localHit?.audioDataUrl) return localHit;
    } catch {
      // fall through to R2
    }
    if (chapterKey && !chapterKey.startsWith('guest::') && !r2MissChapters.has(chapterKey)) {
      const r2Hit = await sendBgAsync('R2_GET_AUDIO_CHUNK', { chapterKey, chunkIndex });
      if (r2Hit?.audioDataUrl) {
        putChunk(chapterKey, chunkIndex, r2Hit.audioDataUrl, { skipR2Upload: true }).catch(() => {});
        return { audioDataUrl: r2Hit.audioDataUrl, engine: 'r2-cloud' };
      }
      // If chunk 0 isn't in R2 yet (brand-new chapter), skip R2 GETs for subsequent chunks of this chapter
      if (Number(chunkIndex) === 0) {
        r2MissChapters.add(chapterKey);
      }
    }
    return null;
  }

  async function putChunk(chapterKey, chunkIndex, audioDataUrl, { title = '', engine = 'vieneu-gpu', skipR2Upload = false } = {}) {
    if (!chapterKey || !audioDataUrl) return false;
    try {
      const db = await openDb();
      const now = Date.now();
      await new Promise((resolve) => {
        const tx = db.transaction([STORE_CHUNKS, STORE_CHAPTERS], 'readwrite');
        tx.objectStore(STORE_CHUNKS).put({
          id: `${chapterKey}#${chunkIndex}`,
          chapterKey,
          chunkIndex: Number(chunkIndex),
          audioDataUrl,
          engine,
          updatedAt: now
        });
        tx.objectStore(STORE_CHAPTERS).put({
          chapterKey,
          title: String(title || document.title || '').slice(0, 120),
          updatedAt: now
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      });
      pruneOldChaptersIfNeeded(db).catch(() => {});
      if (!skipR2Upload && !chapterKey.startsWith('guest::')) {
        sendBgAsync('R2_PUT_AUDIO_CHUNK', { chapterKey, chunkIndex, audioDataUrl }).catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  async function getChapterChunks(chapterKey) {
    try {
      const db = await openDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE_CHUNKS, 'readonly');
        const idx = tx.objectStore(STORE_CHUNKS).index('by_chapter');
        const req = idx.getAll(IDBKeyRange.only(chapterKey));
        req.onsuccess = () => {
          const list = Array.isArray(req.result) ? req.result : [];
          list.sort((a, b) => (a.chunkIndex || 0) - (b.chunkIndex || 0));
          resolve(list);
        };
        req.onerror = () => resolve([]);
      });
    } catch {
      return [];
    }
  }

  function sanitizeFilename(name) {
    const clean = String(name || 'novellens-chapter')
      .replace(/[<>:"/\\|?*\x00-\x1F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    return clean || 'novellens-chapter';
  }

  async function downloadChapterAudio(chapterKey, title = document.title) {
    const chunks = await getChapterChunks(chapterKey);
    if (!chunks || chunks.length === 0) {
      return { ok: false, error: 'Chưa có đoạn âm thanh nào được lưu cho chương này. Hãy bấm Nghe đọc trước!' };
    }
    const isMp3 = chunks.every((c) => /^data:audio\/mpeg/i.test(c.audioDataUrl || ''));
    const buffers = chunks.map((c) => dataUrlToUint8Array(c.audioDataUrl)).filter((u) => u.byteLength > 0);
    if (buffers.length === 0) {
      return { ok: false, error: 'Dữ liệu âm thanh rỗng.' };
    }

    const mime = isMp3 ? 'audio/mpeg' : 'audio/wav';
    const ext = isMp3 ? 'mp3' : 'wav';
    const blob = new Blob(buffers, { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sanitizeFilename(title)}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { ok: true, count: buffers.length, bytes: blob.size, ext };
  }

  async function deleteChapter(chapterKey, { url = window.location.href } = {}) {
    const cleanUrl = String(url || '').split('#')[0];
    let localDeleted = 0;
    try {
      const db = await openDb();
      const keysToPurge = new Set();
      if (chapterKey) keysToPurge.add(chapterKey);
      // Also find any cached chapter keys for the same URL (e.g. previous voice/roleMode)
      if (cleanUrl) {
        const allChapters = await new Promise((resolve) => {
          const tx = db.transaction(STORE_CHAPTERS, 'readonly');
          const req = tx.objectStore(STORE_CHAPTERS).getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve([]);
        });
        for (const ch of allChapters) {
          if (ch?.chapterKey && ch.chapterKey.includes(`::${cleanUrl}::`)) {
            keysToPurge.add(ch.chapterKey);
          }
        }
      }

      if (keysToPurge.size > 0) {
        localDeleted = await new Promise((resolve) => {
          let count = 0;
          const tx = db.transaction([STORE_CHAPTERS, STORE_CHUNKS], 'readwrite');
          const chapStore = tx.objectStore(STORE_CHAPTERS);
          const chunkStore = tx.objectStore(STORE_CHUNKS);
          const idx = chunkStore.index('by_chapter');
          for (const key of keysToPurge) {
            r2MissChapters.add(key);
            chapStore.delete(key);
            const curReq = idx.openCursor(IDBKeyRange.only(key));
            curReq.onsuccess = () => {
              const cursor = curReq.result;
              if (cursor) {
                cursor.delete();
                count++;
                cursor.continue();
              }
            };
          }
          tx.oncomplete = () => resolve(count);
          tx.onerror = () => resolve(count);
        });
      }
    } catch {
      // ignore IndexedDB errors
    }

    let r2Deleted = 0;
    if (chapterKey || cleanUrl) {
      const r2Res = await sendBgAsync('R2_AUDIO_CHAPTER_DELETE', {
        chapterKey: chapterKey || '',
        sourceUrl: cleanUrl || ''
      });
      r2Deleted = Number(r2Res?.deletedCount || 0);
    }
    return { ok: true, localDeleted, r2Deleted };
  }

  window.NovelLensTtsAudioStore = {
    buildChapterKey,
    getChunk,
    putChunk,
    getChapterChunks,
    deleteChapter,
    downloadChapterAudio
  };
})();
