
import { useState, useEffect, useCallback, useMemo } from 'react';
import { HistoryEntry, UIMode } from '../types';
import { getHistory, saveToHistory, deleteHistoryEntry, clearHistory, createHistoryEntry, isDeadThumbnail, probeImage, isLocalUrl } from '../services/historyService';
import { optimizeBase64Image } from '../utils/imageUtils';

export const useHistory = (
  setMode: (mode: UIMode) => void,
  updateActiveTab: (updates: any) => void
) => {
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [currentHistoryEntry, setCurrentHistoryEntry] = useState<HistoryEntry | null>(null);
  // Entries whose image failed to load but weren't auto-removed (e.g. remote URLs that may be offline).
  const [brokenIds, setBrokenIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const all = await getHistory();
      // 1. Entries with no path or an expired blob: link can never load: delete them.
      const dead = all.filter(h => isDeadThumbnail(h.thumbnailUrl));
      const alive = all.filter(h => !isDeadThumbnail(h.thumbnailUrl));
      if (!cancelled) setHistory(alive);
      if (dead.length > 0) {
        await Promise.all(dead.map(h => deleteHistoryEntry(h.id)));
        console.log(`[History] Removed ${dead.length} entries with lost image paths.`);
      }
      // 2. Probe URL-based entries (data URLs are self-contained). Local files that 404 are deleted;
      //    remote ones are only hidden, since they may be temporarily unreachable.
      const toProbe = alive.filter(h => !h.thumbnailUrl.startsWith('data:'));
      const removed: string[] = [];
      const hidden: string[] = [];
      for (let i = 0; i < toProbe.length; i += 6) {
        const batch = toProbe.slice(i, i + 6);
        const results = await Promise.all(batch.map(h => probeImage(h.thumbnailUrl)));
        batch.forEach((h, j) => {
          if (results[j]) return;
          if (isLocalUrl(h.thumbnailUrl)) removed.push(h.id); else hidden.push(h.id);
        });
      }
      if (removed.length > 0) {
        await Promise.all(removed.map(id => deleteHistoryEntry(id)));
        console.log(`[History] Removed ${removed.length} entries whose files no longer exist.`);
      }
      if (cancelled) return;
      if (removed.length > 0) setHistory(prev => prev.filter(h => !removed.includes(h.id)));
      if (hidden.length > 0) setBrokenIds(prev => new Set([...prev, ...hidden]));
    })();
    return () => { cancelled = true; };
  }, []);

  // Called by <SafeImage onBroken> when a thumbnail fails to render.
  const markHistoryItemBroken = useCallback((id: string) => {
    setBrokenIds(prev => prev.has(id) ? prev : new Set(prev).add(id));
  }, []);

  const handleRemoveBrokenItems = async () => {
    const ids = [...brokenIds];
    await Promise.all(ids.map(id => deleteHistoryEntry(id)));
    setHistory(prev => prev.filter(h => !brokenIds.has(h.id)));
    setBrokenIds(new Set());
    return ids.length;
  };

  const validHistory = useMemo(
    () => brokenIds.size === 0 ? history : history.filter(h => !brokenIds.has(h.id)),
    [history, brokenIds]
  );

  const addHistoryEntry = async (data: Omit<HistoryEntry, 'id' | 'timestamp'>) => {
    if (data.thumbnailUrl && data.thumbnailUrl.startsWith('data:image')) {
       try {
          data.thumbnailUrl = await optimizeBase64Image(data.thumbnailUrl, 1024, 0.7);
       } catch (e) {
          console.warn("Failed to optimize image for history:", e);
       }
    }
    if (data.referenceAssets && data.referenceAssets.length > 0) {
       try {
          data.referenceAssets = await Promise.all(data.referenceAssets.map(async (ref) => {
             if (ref.url && ref.url.startsWith('data:image')) {
                try {
                   const opt = await optimizeBase64Image(ref.url, 1024, 0.7);
                   return { ...ref, url: opt };
                } catch {
                   return ref;
                }
             }
             return ref;
          }));
       } catch (e) {
          console.warn("Failed to optimize reference assets for history:", e);
       }
    }
    const entry = createHistoryEntry(data);
    await saveToHistory(entry);
    setHistory(prev => [entry, ...prev]);
    setCurrentHistoryEntry(entry);
  };

  const handleRestore = (entry: HistoryEntry) => {
     setMode(entry.mode);
     // Reconstruct tab state from history
     updateActiveTab((prev: any) => {
        const updates: any = {
           prompt: entry.userPrompt,
           generatedImage: entry.thumbnailUrl,
           bgConfig: entry.bgConfig,
           selectedStyleId: entry.styleId,
           referenceAssets: entry.referenceAssets,
           selectedSize: entry.size,
           selectedAspectRatio: entry.aspectRatio,
           frameElements: entry.frameElements || [],
           bgPatternType: entry.bgPatternType || 'scene',
           safeZone: entry.safeZone || { enabled: false, x: 20, y: 20, width: 60, height: 60, aspectRatioLock: false },
           sessionImages: prev.sessionImages.includes(entry.thumbnailUrl) 
              ? prev.sessionImages 
              : [entry.thumbnailUrl, ...prev.sessionImages],
           continuityFlags: entry.continuityFlags || {},
           batchQueue: entry.batchQueue || []
        };

        // Gacha specific restoration
        if (entry.mode === 'gacha') {
           updates.gachaAssets = entry.gachaAssets || [];
           updates.characterTraits = entry.characterTraits || '';
           updates.characterName = entry.characterName || '';
           updates.characterSubtitle = entry.characterSubtitle || '';
           updates.characterRarity = entry.rarity || 'SSR';
           updates.characterGender = entry.gender || '';
        }

        return updates;
     });
  };

  const handleClearHistory = async () => { await clearHistory(); setHistory([]); };
  const handleDeleteHistoryItem = async (id: string) => { await deleteHistoryEntry(id); setHistory(prev => prev.filter(h => h.id !== id)); };
  
  const handleRenameHistoryItem = async (entry: HistoryEntry, name: string) => { 
     const updated = { ...entry, customName: name };
     await saveToHistory(updated);
     setHistory(prev => prev.map(h => h.id === entry.id ? updated : h));
  };

  return {
    history: validHistory,
    brokenHistoryCount: brokenIds.size,
    markHistoryItemBroken,
    handleRemoveBrokenItems,
    setHistory,
    currentHistoryEntry,
    setCurrentHistoryEntry,
    addHistoryEntry,
    handleRestore,
    handleClearHistory,
    handleDeleteHistoryItem,
    handleRenameHistoryItem,
    createHistoryEntry 
  };
};
