import { browserSessionGeneration, onBrowserSessionChange } from "@/util/browser-session.js";
import { create } from "zustand";

import { api } from "@/lib/api";
import useDashboardTicketsStore from "@/store/dashboard-tickets";
import useTicketFilterStore from "@/store/lists/tickets";
import type {
  NotificationItem,
  NotificationsListResponse,
  NotificationsReadResponse,
  NotificationsSummary,
  UnreadByCategory,
} from "@/types/notification";
import { facetByKey, facetCategories } from "@/util/notification-facets";

/**
 * Колокольчик — уведомления «в приложении» текущего человека.
 *
 * Сводку (счётчик и время последнего) приносит пульс — один лёгкий опрос на
 * вкладку (components/app/PulseLoop, docs/live-updates.md), и только когда
 * входящие человека изменились. Список приезжает только когда панель открыта.
 *
 * Открыта ли панель, живёт здесь же: колокольчик и панель — разные
 * компоненты (поповер на десктопе, шторка на телефоне), а «прочитать» из
 * панели и «просмотрено» со страницы заявки обязаны двигать один счётчик.
 *
 * Фасет (util/notification-facets) — какой вид показывает лента. Фильтрует
 * сервер: лента постранична, и «Показать ещё» обязано подчиняться чипу.
 * Выбор запоминается в браузере: открыл панель — она на том же виде.
 */
const PAGE = 30;
const FACET_KEY = "notifications.facet";

type ReadTarget = { ids: string[] } | { all: true; cutoff?: string };
type ReadFailure = { facet: string; target: ReadTarget; key: string };

const rememberedFacet = (): string => {
  try {
    return facetByKey(localStorage.getItem(FACET_KEY)).key;
  } catch {
    return "all";
  }
};

type NotificationsState = {
  unreadCount: number;
  unreadByCategory: UnreadByCategory;
  latestAt: string | null;
  items: NotificationItem[];
  isLoaded: boolean;
  isLoading: boolean;
  nextBefore: string | null;
  listError: { more: boolean } | null;
  readErrors: ReadFailure[];
  open: boolean;
  facet: string;
  setOpen: (open: boolean) => void;
  /** Сменить вид: лента перечитывается с первой страницы */
  setFacet: (facet: string) => void;
  fetchSummary: () => Promise<void>;
  /** Сводку принёс пульс (components/app/PulseLoop) */
  applySummary: (summary: NotificationsSummary, request: number) => Promise<void>;
  /** Без индикаторов, сбои сети глотает */
  silentRefresh: () => Promise<void>;
  fetchList: (options?: { more?: boolean }) => Promise<void>;
  markRead: (target: ReadTarget) => Promise<void>;

};

let listSeq = 0;
let requestSeq = 0;
let appliedCounts = 0;
const pendingReads = new Set<string>();
export const beginNotificationRequest = () => ++requestSeq;

function acceptCounts(request: number) {
  if (request < appliedCounts) return false;
  appliedCounts = request;
  return true;
}

// Прочитать уведомление — значит увидеть заявку (сервер двигает водяной знак):
// строки со знаками «непрочитано» перечитываем сразу: водяной знак — личное
// состояние, темой пульса он не является, и сам список об этом не узнает.
// Только те списки, что уже держат данные — иначе лишний запрос.
// Сторы списков — JS: типы их методов выводятся из исходника, границу не рвём.
const refreshTicketLists = () => {
  const dashboard = useDashboardTicketsStore.getState();
  if (dashboard.loaded) void dashboard.refresh();
  const list = useTicketFilterStore.getState();
  if (list.originalList?.length) void list.silentRefresh();
};

const useNotificationsStore = create<NotificationsState>()((set, get) => ({
  unreadCount: 0,
  unreadByCategory: {},
  latestAt: null,
  items: [],
  isLoaded: false,
  isLoading: false,
  nextBefore: null,
  listError: null,
  readErrors: [],
  open: false,
  facet: rememberedFacet(),

  setOpen: (open) => {
    set({ open });
    if (open) void get().fetchList();
  },

  setFacet: (facet) => {
    const key = facetByKey(facet).key;
    if (key === get().facet) return;
    try {
      localStorage.setItem(FACET_KEY, key);
    } catch {
      // приватное окно или запрет хранилища — выбор живёт до перезагрузки
    }
    // Прежний список — другого вида: прячем его сразу, а не после ответа
    set({ facet: key, items: [], isLoaded: false, listError: null, nextBefore: null });
    void get().fetchList();
  },

  fetchSummary: async () => {
    const request = beginNotificationRequest();
    const summary = await api<NotificationsSummary>(
      "/api/notifications/summary",
    );
    await get().applySummary(summary, request);
  },

  applySummary: async (summary, request) => {
    if (!acceptCounts(request)) return;
    const changed =
      summary.unreadCount !== get().unreadCount ||
      summary.latestAt !== get().latestAt;
    set({
      unreadCount: summary.unreadCount,
      unreadByCategory: summary.unreadByCategory ?? {},
      latestAt: summary.latestAt,
    });
    // Панель открыта, а набор изменился — перечитываем список: иначе новое
    // видно только по счётчику
    if (changed && get().open) await get().fetchList();
  },

  silentRefresh: async () => {
    try {
      await get().fetchSummary();
    } catch (error) {
      console.warn("notifications: пропущено обновление:", error);
    }
  },

  fetchList: async ({ more = false } = {}) => {
    const before = more ? get().nextBefore : null;
    if (more && !before) return;
    const requestId = ++listSeq;
    const request = beginNotificationRequest();
    set({ isLoading: true, listError: null });
    try {
      const params = new URLSearchParams({ limit: String(PAGE) });
      if (before) params.set("before", before);
      const categories = facetCategories(get().facet);
      if (categories) params.set("category", categories.join(","));
      const data = await api<NotificationsListResponse>(
        `/api/notifications?${params}`,
      );
      if (requestId !== listSeq) return;
      set({
        items: more ? [...get().items, ...data.items] : data.items,
        ...(acceptCounts(request) && { unreadCount: data.unreadCount, unreadByCategory: data.unreadByCategory ?? {} }),
        nextBefore: data.nextBefore,
        isLoaded: true,
        isLoading: false,
      });
    } catch (error) {
      if (requestId !== listSeq) return;
      console.warn("notifications: список не загрузился:", error);
      set({ isLoading: false, listError: { more } });
    }
  },

  markRead: async (target) => {
    const session = browserSessionGeneration();
    const facet = get().facet;
    const key = JSON.stringify([session, facet, "ids" in target ? target.ids : "all"]);
    if (pendingReads.has(key)) return;
    const previous = get().readErrors.find((failure) => failure.key === key);
    const operation = previous?.target ?? ("all" in target
      ? { ...target, cutoff: target.cutoff ?? new Date().toISOString() }
      : target);
    const categories = "all" in operation ? facetCategories(facet) : null;
    pendingReads.add(key);
    try {
      await api<NotificationsReadResponse>("/api/notifications/read", {
        method: "POST",
        body: categories ? { ...operation, categories } : operation,
      });
      if (session !== browserSessionGeneration()) return;
      set({ readErrors: get().readErrors.filter((failure) => failure.key !== key) });
      refreshTicketLists();
      // Read the current facet afresh. A new item may have arrived during the
      // write, or the reader may already have opened a different facet.
      if (get().open) await get().fetchList();
      else await get().silentRefresh();
    } catch {
      if (session !== browserSessionGeneration()) return;
      if (!previous) set({ readErrors: [...get().readErrors, { key, facet, target: operation }] });
    } finally {
      pendingReads.delete(key);
    }
  },
}));

export default useNotificationsStore;

onBrowserSessionChange(() => {
  listSeq++;
  appliedCounts = beginNotificationRequest();
  useNotificationsStore.setState({ unreadCount: 0, unreadByCategory: {}, latestAt: null,
    items: [], isLoaded: false, isLoading: false, listError: null, readErrors: [],
    nextBefore: null, open: false });
});
