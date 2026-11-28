import { Link, useNavigate } from "@/components/app/navigation";
import TicketExpenses from "@/components/Taxi/TicketExpenses";
import { setDocTitle } from "@/hooks/use-doc-title";
import { useContext, useEffect, useMemo, useState } from "react";

import { useFetcher, useLoaderData, useLocation } from "react-router";
import { BrowserView } from "react-device-detect";
import {
  RiArchiveLine,
  RiDeleteBinLine,
  RiMoreLine,
  RiRepeat2Line,
} from "react-icons/ri";

import Crumbs, { useCrumbFrom } from "@/components/app/Crumbs";
import AnchorRail from "@/components/app/AnchorRail";
import Checklist from "@/components/app/Checklist";
import { DeleteDialog } from "@/components/app/DeleteItem";
import Environment from "@/components/app/Environment";
import {
  ENVIRONMENT_VIEW_OPTIONS,
  useEnvironmentView,
} from "@/components/app/environment-view";
import FormOutlet, { useSheetOpen } from "@/components/app/FormOutlet";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import useNotificationsStore from "@/store/notifications";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import AiGuideSection from "../../components/Ticket/View/AiGuideSection";
import UserReviewSection from "../../components/Ticket/View/UserReviewSection";
import { AI_ACCESS } from "../../components/Ticket/View/ai-access";
import AiMark from "../../components/Ticket/View/AiMark";
import AttachmentStrip, {
  useAttachments,
} from "../../components/Ticket/View/AttachmentStrip";
import {
  TemplateOffer,
  TemplatePicker,
  useChecklistTemplates,
} from "../../components/Ticket/View/ChecklistTemplates";
import Chronicle from "../../components/Ticket/Chronicle";
import { useDeliveryRoutes } from "../../components/Ticket/use-delivery-routes";
import { dialogRoute } from "@/util/delivery-routes";
import { ticketMessagingAccess } from "@/util/ticket-messaging-access";
import CompanyLogsOffcanvas from "../../components/CompanyLogs/Offcanvas";
import CustomFieldsAnswers from "@/components/app/CustomFieldsAnswers";
import { hasAnswer } from "@/components/app/custom-fields";
import KnowledgeSection from "../../components/Ticket/View/KnowledgeSection";
import RemoteAccess from "../../components/Ticket/View/RemoteAccess";
import ActionDialog from "../../components/Ticket/Actions/ActionDialog";
import { Eyebrow, Panel, Section } from "@/components/app/Panel";
import Segmented from "@/components/app/Segmented";
import {
  DescriptionSection,
  FactsSection,
  WorksSection,
} from "../../components/Ticket/View/Sections";
import {
  DIALOG_ACTIONS,
  canComposeChecklistFor,
  ticketActions,
} from "../../components/Ticket/ticket-actions";
import {
  TicketStateText,
  deadlineText,
  finishedText,
  isOverdue,
  ticketTone,
} from "../../components/Ticket/ticket-state";
import useLiveRouteRevalidate from "@/hooks/use-live-route-revalidate";
import { AuthedUserContext } from "../../store/authed-user-context";
import useInitialPrefsStore from "../../store/prefs";
import { warm } from "@/store/form-data";
import useToastStore from "../../store/toast-store";
import useViewTicketStore from "../../store/view-ticket";
import { useCan } from "@/store/authed-user";

// Карточка заявки: hero (номер · тема · статус фразой · одно действие по
// состоянию и «⋯») → слева секции с липким рейлом-якорем, справа хроника.
//
// Вкладок нет: семь вкладок были семью экранами в одном. Хроника заменила и
// колонку комментариев, и вкладку «Лог» — события и переписка идут одной лентой,
// а служебные записи сворачивает бэкенд (см. services/ticketEvents.js).
//
// Высота правой колонки — sticky + свой скролл; прежняя карточка считала её в JS
// от window.innerWidth и слушателя resize.

// Секция «Ответы» — только когда есть что показать и когда описание НЕ
// собрано из этих же ответов: у заявки со скрытым описанием ответы и есть
// её текст, и второй раз они были бы эхом.
const showAnswers = (ticket) =>
  !ticket.descriptionComposed &&
  (ticket.customFields ?? []).some((field) =>
    hasAnswer(field.type, field.value),
  );

const ViewTicket = () => {
  const data = useLoaderData();
  const { ticketData, responsiblesData } = data;
  const { ticket, company, works, events = [] } = ticketData;

  // Водяной знак ДО этого визита — по нему хроника проводит черту «Новые».
  // Держим на весь визит: после «просмотрено» лоадер привозит уже свежий
  // знак, а черта не должна уезжать из-под глаз. Соседняя заявка без
  // ремоунта (карточка → карточка) — новый визит.
  const [visit, setVisit] = useState({
    num: ticket.num,
    seenAt: ticketData.seenAt ?? null,
  });
  if (visit.num !== ticket.num) {
    setVisit({ num: ticket.num, seenAt: ticketData.seenAt ?? null });
  }

  const navigate = useNavigate();
  const location = useLocation();
  const sheetOpen = useSheetOpen();

  // Справочники формы правки — заранее, чтобы «Изменить» и «Обработать» не
  // ждали form-data
  useEffect(() => {
    warm("/api/tickets/form-data");
  }, []);
  const checklistFetcher = useFetcher();
  const { modules, ai } = useInitialPrefsStore();
  const authedUser = useContext(AuthedUserContext);
  const { _id: userId, isEndUser, isAdmin } = authedUser;
  const can = useCan();

  const { showToast } = useToastStore();

  const store = useViewTicketStore();
  useEffect(() => {
    store.updateTicket(ticket);
    store.updateCompany(company);
    store.updateResponsibles(responsiblesData);
    store.updateComments(ticket.comments ?? []);
    store.updateWorks(works);
    store.updateOtherCompanyTickets(data.otherCompanyTickets);
  }, [ticket, company, works, responsiblesData, data.otherCompanyTickets]);

  // Карточку всегда открываем от начала: Root сбрасывает только мобильный
  // контейнер, а window-скролл при навигации сохраняется
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  // Заявку открыли — отмечаем просмотренной: при монтировании и после каждого
  // приезда лоадера (действие, фоновая ревалидация), пока вкладка видна.
  // Сервер возвращает счётчик колокольчика: уведомления по этой заявке
  // прочитаны вместе с ней.
  const [seenAttempt, setSeenAttempt] = useState(0);
  const [seenError, setSeenError] = useState(null);
  useEffect(() => {
    if (document.visibilityState !== "visible") return;
    const controller = new AbortController();
    const markSeen = async () => {
      try {
        await api(`/api/tickets/${ticket.num}/seen`, { method: "POST", signal: controller.signal });
        setSeenError(null);
        const bell = useNotificationsStore.getState();
        if (bell.open) await bell.fetchList();
        else await bell.silentRefresh();
      } catch (error) {
        if (error.name !== "AbortError" && !controller.signal.aborted) setSeenError(ticket._id);
      }
    };
    void markSeen();
    return () => controller.abort();
  }, [ticketData, ticket.num, ticket._id, seenAttempt]);

  // Вложения живут лентой в подвале описания: состояние (список, загрузка,
  // удаление) держит хук, а кнопка «Прикрепить» уходит в метку секции
  const attachments = useAttachments(ticket);

  const [dialog, setDialog] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [logsQuery, setLogsQuery] = useState(null);
  const [checklistEdit, setChecklistEdit] = useState(false);
  const [scrollToChecklist, setScrollToChecklist] = useState(false);
  // Окружение прячется целиком, когда сопоставлять нечего: виджет сам знает,
  // что приехало с сервера, а метку и панель рисует страница
  const [environmentEmpty, setEnvironmentEmpty] = useState(false);
  const [environmentView, setEnvironmentView] = useEnvironmentView();

  // Секция только что смонтировалась — переносим к ней и ставим курсор в поле
  useEffect(() => {
    if (!scrollToChecklist) return;
    setScrollToChecklist(false);

    const anchor = document.getElementById("ticket-checklist");
    anchor?.scrollIntoView({ behavior: "smooth", block: "center" });
    // preventScroll: фокус без него отменяет плавную прокрутку и швыряет
    // страницу рывком. У поля добавления пункта нет type — селектор общий
    anchor?.parentElement?.querySelector("input")?.focus({
      preventScroll: true,
    });
  }, [scrollToChecklist]);

  // Переход на соседнюю заявку не размонтирует страницу — режим правки от
  // прошлой заявки нужно снимать руками
  useEffect(() => {
    setChecklistEdit(false);
  }, [ticket.num]);

  // Состав чек-листа уходит на сервер после каждого изменения: «Готово» только
  // выходит из режима, поэтому кнопки «Сохранить» у секции нет.
  const saveChecklist = (items) =>
    checklistFetcher.submit(
      {
        intent: "updateChecklist",
        ticketNum: ticket.num,
        checklist: JSON.stringify(
          items.map((item) => ({
            _id: item._id,
            description: item.description,
            mandatory: !!item.mandatory,
          })),
        ),
      },
      { method: "POST", action: `/tickets/${ticket.num}` },
    );

  const overdue = isOverdue(ticket);
  const state = ticketTone(ticket);
  // `finishedAt` проставляется только закрытием и снимается возвратом в работу
  // (controllers/ticket.js), поэтому одного поля хватает и на признак, и на дату
  const closedAt = ticket.isClosed ? ticket.finishedAt : null;
  /**
   * В закрытую заявку написали после закрытия — обычно это ответ клиента
   * письмом. Заявка при этом НЕ открывается сама: намерение («спасибо» или «вы
   * ничего не сделали») машине не отличить, решает человек. Наше дело —
   * показать, что решение от него ждут.
   *
   * Признак считается, а не хранится: возврат в работу обнуляет `finishedAt`,
   * повторное закрытие ставит новое — отметка снимается сама и протухнуть не
   * может. Автоответы сюда не попадают: комментарий из них не заводится вовсе
   * (backend/services/machineMail).
   */
  const repliedAfterClose =
    !isEndUser &&
    !!closedAt &&
    (ticket.comments ?? []).some(
      (comment) => new Date(comment.createdAt) > new Date(closedAt),
    );
  const mine = (ticket.responsibles ?? []).some(
    (user) => user._id?.toString() === userId?.toString(),
  );
  const { primary, menu } = ticketActions(ticket, {
    userId,
    can,
    isAdmin,
    isEndUser,
    works,
  });

  // Пришли из «Диалогов» с «Вернуть в работу» — сразу открываем диалог
  // возврата этой заявки (причина и права — там же). Действие должно быть
  // среди доступных, иначе молчим. `location.state` чистим сразу после
  // чтения — иначе назад или обновление страницы открывали бы диалог снова
  useEffect(() => {
    const wanted = location.state?.openAction;
    if (!wanted) return;
    if (
      DIALOG_ACTIONS.includes(wanted) &&
      [primary, ...menu].some((action) => action?.key === wanted)
    ) {
      setDialog(wanted);
    }
    navigate(location.pathname + location.search, {
      replace: true, state: { ...location.state, openAction: undefined },
    });
  }, [ticket.num]);

  const messagingAccess = ticketMessagingAccess({ moduleOn: modules.messaging?.isActive, isEndUser, can });
  const deliveryRoutes = useDeliveryRoutes(ticket.num, {
    enabled: messagingAccess.routesEnabled,
    revision: data.pulse,
  });
  const messaging = messagingAccess.routesEnabled
    ? {
        canReply: messagingAccess.canReply && deliveryRoutes.data?.canSend === true,
        routes: deliveryRoutes.data,
        onRoutesChanged: deliveryRoutes.refresh,
      }
    : null;
  const dialogChat = messagingAccess.canOpenConversation
    ? dialogRoute(deliveryRoutes.data?.routes, ticket.comments)
    : null;

  // Живое обновление: пульс сообщает, что ИМЕННО эта заявка изменилась
  // (комментарий, работа, событие, ИИ), и лоадер перечитывается — когда все
  // fetcher'ы простаивают. Базой служит курсор, с которым пришли данные
  // лоадера: своё же действие второй перезагрузки не вызывает. Пока открыта
  // форма или идёт правка чек-листа — пауза (ответ перетёр бы ввод), изменение
  // применится сразу после неё. См. docs/live-updates.md.
  useLiveRouteRevalidate([], {
    ticketId: ticket._id,
    baseline: data.pulse,
    enabled: !sheetOpen && !checklistEdit,
  });

  /**
   * Писать в ленту может каждый, кому заявка видна: ручка комментария прав
   * «работать с заявками» не спрашивает (routes/internal/comment.js), а фронт
   * спрашивал — и заявитель не мог ответить на вопрос по СВОЕЙ заявке.
   *
   * В ЗАКРЫТУЮ заявку не пишет никто. «Вы же ничего не сделали!» в закрытой
   * заявке не разберёт никто, а человек уверен, что сказал, — и заявка так и
   * останется закрытой. Есть что добавить — её возвращают в работу, для этого
   * у заявителя и появилась своя кнопка.
   */
  const canComment =
    !ticket.isArchived &&
    !ticket.isClosed &&
    (isEndUser || !!can({ ticket: ["perform"] }));
  const canEditChecklist =
    canComposeChecklistFor(ticket, { userId, can }) && !ticket.isArchived;
  const hasChecklist = ticket.checklist?.length > 0;

  // Шаблоны чек-листов, подходящие этой заявке: ранжирование («побеждает самый
  // узкий») считает сервер, здесь только показ
  // Как заявка назовётся в крошке регламента, куда ведёт ссылка в чек-листе
  const fromState = useCrumbFrom(`Заявка ${ticket.num}`);
  const templates = useChecklistTemplates(ticket.num, canEditChecklist);
  const checklistHasChecks = (ticket.checklist ?? []).some(
    (item) => item.checked,
  );

  // Применение и смена идут тем же update-checklist: сервер поднимает отметки
  // совпавших по названию пунктов, поэтому смена шаблона не теряет отмеченное
  const applyTemplate = (template) => {
    // Редактор в режиме edit намеренно не читает пропсы (локальный черновик —
    // источник правды, иначе дёргается drag), поэтому внешнюю замену состава он
    // не увидит. Выходим из режима: шаблон на то и готовый список, что править
    // его сразу не надо, а карандаш рядом
    setChecklistEdit(false);
    if (template?.items?.length) {
      showToast("success", `Чек-лист «${template.title}» применён`);
    }

    return checklistFetcher.submit(
      {
        intent: "updateChecklist",
        ticketNum: ticket.num,
        templateTitle: template?.title ?? "",
        checklist: JSON.stringify(
          (template?.items ?? []).map((item) => ({
            description: item.description,
            mandatory: !!item.mandatory,
          })),
        ),
      },
      { method: "POST", action: `/tickets/${ticket.num}` },
    );
  };

  // Работы видны ТОЛЬКО по праву — и заявителю на своей заявке тоже: секция
  // раскрывает, кто и сколько по заявке работал, а это сведения не о нём.
  // Бэкенд без права присылает пустой массив, так что показывать всё равно
  // нечего.
  const showWorks =
    modules.timeTracking?.isActive && !!can({ work: ["read"] });
  const showEnvironment =
    !isEndUser && modules.inventory?.isActive && can({ device: ["read"] });
  const showKnowledge =
    modules.knowledgeBase?.isActive && can({ knowledge: ["read"] });
  // Инструменты ИИ — часть работы с заявкой: секцию видит тот, кто заявки
  // берёт, а не всякий сотрудник (ручки за ней гейтит то же право)
  // «Руководство ИИ» — функция по одной (Настройки → ИИ → «Функции»)
  const showAi = ai?.features?.guide && can(AI_ACCESS);

  const railSections = useMemo(
    () =>
      [
        // Порядок обязан совпадать с разметкой ниже — рейл ведёт по секциям,
        // а не по своему списку
        // Вложения — часть описания, своей секции и пункта рейла у них нет
        { id: "ticket-description", label: "Описание" },
        // Ответы анкеты — отдельной секцией, пока описание не собрано из
        // них самих: одно и то же дважды не показываем
        showAnswers(ticket) && {
          id: "ticket-answers",
          label: "Ответы",
        },
        { id: "ticket-facts", label: "Детали" },
        // Руководство идёт сразу за фактами: оно отвечает «что делать», за этим
        // и открывают чужую заявку. Но не раньше «Деталей» — компания,
        // заявитель и ответственный это факты, а руководство предложение
        showAi && { id: "ticket-ai", label: "Руководство ИИ" },
        // Чек-лист есть у 3 % заявок — пустой пункт рейла вёл бы к строке
        // «Чек-листа нет»
        hasChecklist && { id: "ticket-checklist", label: "Чек-лист" },
        showWorks && { id: "ticket-works", label: "Работы" },
        showEnvironment &&
          !environmentEmpty && {
            id: "ticket-environment",
            label: "Окружение",
          },
        showKnowledge && { id: "ticket-knowledge", label: "База знаний" },
      ].filter(Boolean),
    [
      ticket.customFields?.length,
      hasChecklist,
      environmentEmpty,
      showWorks,
      showEnvironment,
      showKnowledge,
      showAi,
    ],
  );

  const pickAction = (key) => {
    // Секции у пустого чек-листа нет — пункт меню сразу открывает её в режиме
    // правки, с одной пустой строкой
    if (key === "makeChecklist" || key === "editChecklist") {
      setChecklistEdit(true);
      // Секции у пустого чек-листа нет — она появляется только сейчас, и без
      // переноса человек остаётся смотреть на прежний экран
      setScrollToChecklist(true);
      return;
    }
    if (DIALOG_ACTIONS.includes(key)) return setDialog(key);
    if (key === "delete") return setDeleteOpen(true);
    // «Обработать» — такая же форма заявки, как правка, только с другой
    // подписью сабмита, поэтому и открывается так же: маршрутом в шторке
    if (key === "update" || key === "process" || key === "addWork") {
      navigate(key === "addWork" ? "work/add" : key);
    }
  };

  return (
    <div className="mx-auto w-full max-w-8xl">
      <Crumbs title={String(ticket.num)} section={ticket.isArchived ? "archive" : "tickets"} />

      {seenError === ticket._id && (
        <div role="alert" className="my-2 text-sm">
          Не удалось отметить заявку прочитанной.
          <Button variant="ghost" size="xs" onClick={() => setSeenAttempt((value) => value + 1)}>Повторить</Button>
        </div>
      )}

      {/* HERO */}
      <div className="mb-6 flex flex-wrap items-start gap-x-5 gap-y-3">
        <div className="min-w-0 flex-1">
          {/* Над темой — только адрес записи. Статус ушёл под неё отдельной
              строкой: в ряду одинаковой меты он был четвёртым по заметности,
              хотя отвечает на главный вопрос экрана */}
          <div className="text-sm font-semibold text-muted-foreground tabular-nums">
            {ticket.num}
          </div>
          <h1 className="mt-1.5 mb-0 text-2xl leading-tight font-semibold tracking-tight break-words">
            {ticket.title}
            {/* Третье место, где ИИ заполнил поле заявки вместо человека:
                заявитель темы не пишет, а она уезжает в список, в письмо,
                в Telegram и в отчёты */}
            {!isEndUser && ticket.aiTitle?.status === "processed" && (
              <span className="ms-1.5 align-middle">
                <AiMark
                  ticketId={ticket._id}
                  target="title"
                  hint="Тему написал ИИ по описанию заявки"
                  title="Что не так в теме?"
                  scope="тем заявок этой компании"
                />
              </span>
            )}
          </h1>

          {/* Статус — ФРАЗОЙ, а не бейджем (гайд: «статус, который протухает, —
              предложение»): состояние с большой буквы и в полный голос, рядом
              приглушённо то, что к нему прилагается, — срок у живой заявки,
              время закрытия у завершённой. Имя закрывшего сюда не тащим: оно
              видно из закрывающего комментария */}
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {/* inline-flex у самого состояния: иначе точка выравнивается
                `align-middle` — по середине x-высоты, а не по центру строки, —
                и у полужирного 16-го кегля заметно проваливается вниз */}
            <TicketStateText
              tone={state.tone}
              strong
              size="lg"
              className="inline-flex items-center"
            >
              {ticket.state}
            </TicketStateText>
            <span className="text-faint">·</span>
            {closedAt ? (
              <span className="text-sm text-muted-foreground">
                {finishedText(closedAt)}
              </span>
            ) : overdue ? (
              /* Просрочка — второй знак рядом со статусом, а не вместо него;
                 слово и срок одного цвета, чтобы читались одной мыслью */
              <span className="text-sm text-destructive">
                <span className="font-semibold">просрочена</span> ·{" "}
                {deadlineText(ticket.deadline)}
              </span>
            ) : (
              <span className="text-sm text-muted-foreground">
                {deadlineText(ticket.deadline)}
              </span>
            )}
            {/* Второй знак рядом со статусом — как «просрочена» у живой заявки:
                состояние отвечает «где заявка», а этот знак «что с ней не так» */}
            {repliedAfterClose && (
              <span className="text-sm font-semibold text-warning">
                ответили после закрытия
              </span>
            )}
          </div>
        </div>

        {/* Архив объясняется ТАМ, ГДЕ БЫЛА КНОПКА: вопрос «почему тут нет
            действий» возникает именно в этом углу, и ответ ищут в нём. Без
            рамки, заливки и янтарного — в архив заявка попала не потому, что
            что-то сломалось. Заявителю заметка тоже нужна: архив отнимает и у
            него единственное действие — вернуть свою заявку в работу, — и
            называем ему именно эту потерю, а не правку с работами, которых у
            него и не было */}
        {ticket.isArchived ? (
          <div className="flex flex-none items-center gap-2 text-sm text-muted-foreground">
            <RiArchiveLine size={16} className="text-faint" aria-hidden />
            <span>
              В архиве{" "}
              <span className="text-faint">
                {isEndUser
                  ? "— вернуть в работу уже нельзя"
                  : "— правка и работы закрыты"}
              </span>
            </span>
          </div>
        ) : (
          // Телефон (макет 28.09): ряд действий на всю ширину, главное —
          // растягивается; иначе кнопки жались влево под заголовком
          <div className="flex flex-none items-center gap-2 max-md:w-full">
            {primary && (
              <Button
                className="max-md:flex-1"
                onClick={() => pickAction(primary.key)}
              >
                {primary.label}
              </Button>
            )}
            {/* Подключение к экрану: своя механика (запрос сессии → ссылка),
              показывает себя само только у заявки «В работе» */}
            <RemoteAccess ticket={ticket} />
            {menu.length > 0 && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon"
                    title="Действия"
                    aria-label="Действия"
                  >
                    <RiMoreLine />
                  </Button>
                </DropdownMenuTrigger>
                {/* Сплошной список: групп на пять пунктов не бывает, а
                  заголовки съедали половину высоты меню. Разрушающее —
                  последним и отбито разделителем */}
                <DropdownMenuContent align="end" className="w-56">
                  {menu.map((item, index) => (
                    <div key={item.key}>
                      {item.danger && index > 0 && <DropdownMenuSeparator />}
                      <DropdownMenuItem
                        variant={item.danger ? "destructive" : undefined}
                        onSelect={() => pickAction(item.key)}
                      >
                        {item.danger && <RiDeleteBinLine />}
                        {item.label}
                      </DropdownMenuItem>
                    </div>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </div>

      {/* Предложение чек-листа — отдельной строкой между шапкой и раскладкой:
          внутри колонки секций оно терялось, а первым блоком колонки вставало
          на одну линию с темой заявки и отжимало описание */}
      {canEditChecklist &&
        !hasChecklist &&
        !checklistEdit &&
        !ticket.routineTask && (
          <div className="mb-5">
            <TemplateOffer
              ticketNum={ticket.num}
              templates={templates}
              onApply={applyTemplate}
            />
          </div>
        )}

      {/* КАРКАС */}
      <div className="flex items-start gap-6">
        <BrowserView className="contents">
          <AnchorRail sections={railSections} ariaLabel="Разделы карточки" />
        </BrowserView>

        {/* -mt-6 гасит верхний отступ первой метки секции (у Eyebrow он mt-6):
            иначе колонка секций начинается на 24px ниже рейла и хроники */}
        <div className="-mt-6 flex min-w-0 flex-1 flex-col gap-5">
          <DescriptionSection
            ticket={ticket}
            uploadAction={attachments.uploadAction}
            attachments={
              <AttachmentStrip
                attachments={attachments.attachments}
                onRemove={attachments.remove}
                canDelete={attachments.canDelete}
                canTranscribe={attachments.canTranscribe}
                ticketNum={attachments.ticketNum}
              />
            }
          />

          {showAnswers(ticket) && (
            <Section>
              <CustomFieldsAnswers
                id="ticket-answers"
                fields={ticket.customFields}
              />
            </Section>
          )}

          <FactsSection
            ticket={ticket}
            company={company}
            dialog={dialogChat}
            onShowLogs={
              // Журнал входов AD закрыт правом `company.readLogs` (ручка
              // `/companies/:id/logs`): «не клиент» открывал кнопку каждому
              // сотруднику, и она отвечала 403
              can({ company: ["readLogs"] })
                ? (query) => setLogsQuery(query ?? "")
                : undefined
            }
          />

          <UserReviewSection ticketId={String(ticket._id)} />

          {showAi && <AiGuideSection canEditChecklist={canEditChecklist} />}

          {/* Секция появляется вместе с содержимым: пустой чек-лист — это блок,
              который сообщает только о своём отсутствии, а он бывает пустым у
              97 заявок из 100. Вход в составление — пункт «⋯»-меню, он же
              включает режим правки.

              Чек-лист правится в самой секции: его и в покое меняют на месте
              (галочка), поэтому состав не уводим в форму заявки. Правка —
              явным режимом, чтобы рука, привыкшая отмечать, не промахнулась
              по «удалить». Вход в режим — «⋯» → «Изменить чек-лист»
              (карандаш секции снят 28.09), в самом режиме в метке «Готово» —
              выход; состав сохраняется после каждого изменения. */}
          {(hasChecklist || checklistEdit) && (
            <Section>
              <Eyebrow
                id="ticket-checklist"
                count={ticket.checklist?.length || undefined}
                action={
                  checklistEdit && (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => setChecklistEdit(false)}
                    >
                      Готово
                    </Button>
                  )
                }
              >
                Чек-лист
              </Eyebrow>
              <Panel>
                {/* Откуда список: в 96 % случаев это регламент, и пункты для
                  будущих заявок правятся там, а не здесь */}
                {(ticket.routineTask?.title ||
                  (canEditChecklist && templates)) && (
                  <p className="mt-0 mb-3 flex items-center gap-1.5 border-b border-border-soft pb-2.5 text-xs text-muted-foreground">
                    <RiRepeat2Line size={14} className="text-faint" />
                    {ticket.routineTask?.title ? (
                      <>
                        Из регламента{" "}
                        <Link
                          to={`/routine-tasks/${ticket.routineTask._id}`}
                          state={fromState}
                          className="text-accent-text no-underline hover:underline"
                        >
                          «{ticket.routineTask.title}»
                        </Link>
                      </>
                    ) : (
                      "Чек-лист заявки"
                    )}
                    {/* Кнопка появляется, только когда есть из чего выбирать;
                      у регламентной заявки список — часть определения задания,
                      и шаблоны его не подменяют (сервер отдаёт пустой matched) */}
                    {!ticket.routineTask && canEditChecklist && (
                      <TemplatePicker
                        templates={templates}
                        hasChecks={checklistHasChecks}
                        onApply={applyTemplate}
                        onClear={() => applyTemplate({ items: [], title: "" })}
                        trigger={
                          <Button
                            variant="ghost"
                            size="xs"
                            className="ms-auto text-muted-foreground"
                          >
                            Ещё чек-листы ·{" "}
                            {(templates?.matched?.length ?? 0) +
                              (templates?.others?.length ?? 0)}
                          </Button>
                        }
                      />
                    )}
                  </p>
                )}
                {checklistEdit ? (
                  <Checklist
                    key="edit"
                    mode="edit"
                    items={ticket.checklist ?? []}
                    showHeader={false}
                    framed={false}
                    onChange={saveChecklist}
                  />
                ) : ticket.checklist?.length ? (
                  <Checklist
                    key="run"
                    mode="run"
                    items={ticket.checklist}
                    showHeader={false}
                    framed={false}
                    canCheck={mine && !ticket.isArchived}
                    mandatoryGuard
                    onToggle={(item, checked) =>
                      checklistFetcher.submit(
                        {
                          intent: "updateChecklistItem",
                          itemId: item._id,
                          itemDescription: item.description,
                          itemChecked: checked,
                          ticketNum: ticket.num,
                        },
                        { method: "POST", action: `/tickets/${ticket.num}` },
                      )
                    }
                  />
                ) : null}
              </Panel>
            </Section>
          )}

          {ticket.isClosed && !isEndUser && <TicketExpenses ticketId={ticket._id} />}
          {showWorks && (
            <WorksSection
              works={works}
              ticket={ticket}
              // Записать работу вправе тот, кому дано «записывать работы», —
              // сервер спрашивает только его плюс доступ к заявке. Брать
              // заявки в работу для этого не требуется (так же в массовых
              // действиях списка). Архив закрыт всем: период подписан отчётом.
              canAddWork={
                !!can({ work: ["log"] }) &&
                !ticket.isArchived &&
                !["Новая", "Не в работе"].includes(ticket.state)
              }
            />
          )}

          {showEnvironment && (
            <Section className={environmentEmpty ? "hidden" : undefined}>
              <Eyebrow
                id="ticket-environment"
                action={
                  <Segmented
                    ariaLabel="Вид окружения"
                    options={ENVIRONMENT_VIEW_OPTIONS}
                    value={environmentView}
                    onChange={setEnvironmentView}
                  />
                }
              >
                Окружение
              </Eyebrow>
              <Environment
                userId={ticket.applicant?._id}
                deviceId={ticket.relatedClientDeviceId}
                onEmptyChange={setEnvironmentEmpty}
                from={`Заявка ${ticket.num}`}
                view={environmentView}
              />
            </Section>
          )}

          {showKnowledge && <KnowledgeSection ticket={ticket} />}
        </div>

        <div className="sticky top-20 -mt-6 hidden w-96 flex-none xl:block">
          {/* key={ticket._id}: соседняя заявка не размонтирует страницу
              (см. эффект setChecklistEdit выше) — без ключа черновик ответа
              и выбранный маршрут «Ответить через» пережили бы переход */}
          <Chronicle
            key={ticket._id}
            ticket={ticket}
            events={events}
            canComment={canComment}
            seenAt={visit.seenAt}
            messaging={messaging}
          />
        </div>
      </div>

      {/* На узких экранах хроника идёт последней секцией. Отступ сверху
          даёт метка (Eyebrow), своего у обёртки нет */}
      <div className="xl:hidden">
        <Chronicle
          key={ticket._id}
          ticket={ticket}
          events={events}
          canComment={canComment}
          seenAt={visit.seenAt}
          messaging={messaging}
        />
      </div>

      <ActionDialog
        action={dialog}
        ticket={ticket}
        works={works}
        responsibles={responsiblesData}
        onClose={() => setDialog(null)}
        onFixWorks={() => pickAction("addWork")}
      />

      <DeleteDialog
        item={{ _id: ticket._id, title: `Заявка ${ticket.num}` }}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
      />

      <CompanyLogsOffcanvas
        show={logsQuery !== null}
        onHide={() => setLogsQuery(null)}
        companyId={company?._id}
        company={company}
        can={can}
        initialSearchQuery={logsQuery ?? ""}
      />

      <FormOutlet />
    </div>
  );
};

export default ViewTicket;

export async function loader({ params }) {
  setDocTitle(`Заявка ${params.ticketNum}`);

  const { user: ownUser } = await api("/api/me");
  const userId = String(ownUser._id);
  // Заголовков не осталось: сеанс едет cookie, и объект пустой лишь потому,
  // что ниже он передаётся в несколько fetch подряд.
  const headers = {};

  const ticketResponse = await fetch(
    `${import.meta.env.VITE_API_ADDRESS}/api/tickets/${params.ticketNum}`,
    { headers },
  );
  if (!ticketResponse.ok) throw ticketResponse;
  const ticketData = await ticketResponse.json();

  const responsiblesResponse = await fetch(
    `${import.meta.env.VITE_API_ADDRESS}/api/users/can-perform-tickets`,
    { headers },
  );
  if (!responsiblesResponse.ok) throw responsiblesResponse;

  const openedTicketsResponse = await fetch(
    `${import.meta.env.VITE_API_ADDRESS}/api/tickets/all-opened`,
    { headers },
  );
  if (!openedTicketsResponse.ok) throw openedTicketsResponse;
  const openedTickets = await openedTicketsResponse.json();

  // `works/additional-data` карточке не нужен: ограничение даты работ читает
  // форма работы из своего загрузчика (`workFormLoader`), а здесь его никто не
  // брал — лишний запрос на каждое открытие заявки, к тому же за правом
  // «видеть работы».
  return {
    ticketData,
    // Курсор живых обновлений на момент чтения заявки (docs/live-updates.md)
    pulse: ticketResponse.headers.get("X-Pulse-Cursor"),
    responsiblesData: await responsiblesResponse.json(),
    // «Другие заявки этой компании» нужны формам работ: одна запись работы
    // привязывается сразу к нескольким заявкам одной компании и категории
    otherCompanyTickets: openedTickets.tickets.filter((item) => {
      const currentCompanyId = ticketData.ticket?.company?._id;
      return (
        currentCompanyId &&
        item?.company?._id?.toString() === currentCompanyId.toString() &&
        item.num !== ticketData.ticket.num &&
        item.responsibles.map((user) => user._id.toString()).includes(userId) &&
        (item.categoryId ? item.categoryId.toString() : null) ===
          ticketData.ticket.categoryId?.toString()
      );
    }),
  };
}

export { action } from "./view-actions";
