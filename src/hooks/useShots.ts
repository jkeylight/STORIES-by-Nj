import { useCallback, useEffect, useState } from "react";
import type { AspectRatioKey, ShotData } from "@/lib/storyboard/constants";
import {
  deleteShot as deleteShotRow,
  insertShot,
  listShots,
  loadScene,
  saveSceneAspect,
  updateShot as updateShotRow,
} from "@/lib/storyboard/shots";

interface UseShotsResult {
  shots: ShotData[];
  loading: boolean;
  title: string;
  /** null until the scene row has been read — the grid renders its loader. */
  aspectRatio: AspectRatioKey | null;
  addShot: () => Promise<void>;
  updateShot: (shotId: string, updates: Partial<ShotData>) => Promise<void>;
  deleteShot: (shotId: string) => Promise<void>;
  /** Optimistic locally, then persisted to `scenes.aspect_ratio`. */
  setAspectRatio: (ratio: AspectRatioKey) => Promise<void>;
  refetch: () => Promise<void>;
}

/**
 * The grid's data hook: shots + scene metadata for one scene.
 *
 * Mutations refetch instead of patching local state (spec's choice, kept):
 * a read-after-write against SQLite guarantees the grid can never drift from
 * the file on disk — no ghost rows during the spike.
 *
 * Refetch, not a per-field optimistic patch, also keeps the Flip reflow
 * honest: the DOM it animates is always what the database says.
 */
export function useShots(sceneId: string | null): UseShotsResult {
  const [shots, setShots] = useState<ShotData[]>([]);
  const [title, setTitle] = useState("Sequence 01");
  const [aspectRatio, setAspectRatioState] =
    useState<AspectRatioKey | null>(null);
  const [loading, setLoading] = useState(true);

  const refetch = useCallback(async () => {
    if (!sceneId) {
      setShots([]);
      setAspectRatioState(null);
      setLoading(false);
      return;
    }
    try {
      const [list, scene] = await Promise.all([
        listShots(sceneId),
        loadScene(sceneId),
      ]);
      setShots(list);
      if (scene) {
        setAspectRatioState(scene.aspectRatio);
        setTitle(scene.title);
      }
    } catch (error) {
      console.error("[shots] fetch failed:", error);
    } finally {
      setLoading(false);
    }
  }, [sceneId]);

  useEffect(() => {
    setLoading(true);
    void refetch();
  }, [refetch]);

  const addShot = useCallback(async () => {
    if (!sceneId) return;
    try {
      await insertShot(sceneId);
      await refetch();
    } catch (error) {
      console.error("[shots] add failed:", error);
    }
  }, [sceneId, refetch]);

  const updateShot = useCallback(
    async (shotId: string, updates: Partial<ShotData>) => {
      try {
        await updateShotRow(shotId, updates);
        await refetch();
      } catch (error) {
        console.error("[shots] update failed:", error);
      }
    },
    [refetch],
  );

  const deleteShot = useCallback(
    async (shotId: string) => {
      try {
        await deleteShotRow(shotId);
        await refetch();
      } catch (error) {
        console.error("[shots] delete failed:", error);
      }
    },
    [refetch],
  );

  const setAspectRatio = useCallback(
    async (ratio: AspectRatioKey) => {
      // Local first: the click handler has already captured the OLD layout
      // for Flip, so the reflow must paint on this very commit — the write
      // can land after the animation starts.
      setAspectRatioState(ratio);
      if (!sceneId) return;
      try {
        await saveSceneAspect(sceneId, ratio);
      } catch (error) {
        console.error("[shots] aspect persist failed:", error);
      }
    },
    [sceneId],
  );

  return {
    shots,
    loading,
    title,
    aspectRatio,
    addShot,
    updateShot,
    deleteShot,
    setAspectRatio,
    refetch,
  };
}
