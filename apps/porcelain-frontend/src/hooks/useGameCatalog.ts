import { useCallback, useEffect, useRef, useState } from "react";
import { GAME_BY_ID, GAMES } from "@/data/games";
import {
  fetchGameData,
  getCachedGameData,
  getRequestErrorMessage,
} from "@/services/gameApi";
import type { GameConfig, GameLoadState } from "@/types";

const DEFAULT_GAME_ID = "genshin";
const BACKGROUND_CONCURRENCY = 2;
const BACKGROUND_START_DELAY_MS = 350;
const BACKGROUND_GAP_MS = 180;

const createInitialStates = (
  selectedId: string,
): Record<string, GameLoadState> =>
  Object.fromEntries(
    GAMES.map((game) => [
      game.id,
      {
        status: game.id === selectedId ? "loading" : "idle",
      } satisfies GameLoadState,
    ]),
  ) as Record<string, GameLoadState>;

export const useGameCatalog = (initialGameId = DEFAULT_GAME_ID) => {
  const safeInitialId = GAME_BY_ID.has(initialGameId)
    ? initialGameId
    : GAMES[0].id;
  const [selectedId, setSelectedId] = useState(safeInitialId);
  const [loadStates, setLoadStates] = useState<Record<string, GameLoadState>>(
    () => createInitialStates(safeInitialId),
  );
  const startedGamesRef = useRef(new Set<string>());

  const loadGame = useCallback(
    async (game: GameConfig, options: { force?: boolean } = {}) => {
      const cached = options.force ? undefined : getCachedGameData(game.id);
      if (cached) {
        startedGamesRef.current.add(game.id);
        setLoadStates((current) => ({
          ...current,
          [game.id]: { status: "ready", data: cached },
        }));
        return;
      }

      startedGamesRef.current.add(game.id);
      setLoadStates((current) => ({
        ...current,
        [game.id]: { status: "loading" },
      }));

      try {
        const data = await fetchGameData(game, options);
        setLoadStates((current) => ({
          ...current,
          [game.id]: { status: "ready", data },
        }));
      } catch (error) {
        setLoadStates((current) => ({
          ...current,
          [game.id]: {
            status: "error",
            error: getRequestErrorMessage(error),
          },
        }));
      }
    },
    [],
  );

  const selectGame = useCallback(
    (gameId: string) => {
      const game = GAME_BY_ID.get(gameId);
      if (!game) return;
      setSelectedId(gameId);
      void loadGame(game);
    },
    [loadGame],
  );

  const prefetchGame = useCallback(
    (gameId: string) => {
      const game = GAME_BY_ID.get(gameId);
      if (
        !game ||
        getCachedGameData(gameId) ||
        startedGamesRef.current.has(gameId)
      ) {
        return;
      }
      void loadGame(game);
    },
    [loadGame],
  );

  const selectedGame = GAME_BY_ID.get(selectedId) ?? GAMES[0];

  useEffect(() => {
    const initialGame = GAME_BY_ID.get(safeInitialId) ?? GAMES[0];
    void loadGame(initialGame);
  }, [loadGame, safeInitialId]);

  const initialStatus = loadStates[safeInitialId]?.status;

  useEffect(() => {
    if (initialStatus !== "ready" && initialStatus !== "error") return;

    let cancelled = false;
    let timer: number | undefined;
    let active = 0;
    let cursor = 0;
    const pending = GAMES.filter((game) => game.id !== safeInitialId);

    const schedulePump = (delay: number) => {
      if (cancelled) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(pump, delay);
    };

    const pump = () => {
      if (cancelled) return;

      while (
        active < BACKGROUND_CONCURRENCY &&
        cursor < pending.length
      ) {
        const game = pending[cursor];
        cursor += 1;

        if (
          getCachedGameData(game.id) ||
          startedGamesRef.current.has(game.id)
        ) {
          continue;
        }

        active += 1;
        void loadGame(game).finally(() => {
          active -= 1;
          schedulePump(BACKGROUND_GAP_MS);
        });
      }
    };

    timer = window.setTimeout(pump, BACKGROUND_START_DELAY_MS);

    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [initialStatus, loadGame, safeInitialId]);

  return {
    selectedId,
    selectedGame,
    loadStates,
    loadGame,
    selectGame,
    prefetchGame,
  };
};
