import { useState } from "react";

import {
  RiMailLine,
  RiNotification3Line,
  RiTelegramLine,
} from "react-icons/ri";

import { Checkbox } from "@/components/ui/checkbox";
import HealthRow from "@/components/app/HealthRow";
import { useDraftSection } from "@/components/app/draft-context";
import { useCan } from "@/store/authed-user";
import { cn } from "@/lib/utils";

import { editableNotify, notifyEventsFor, notifyValue, NOTIFY_CHANNELS } from "../permissions-catalog";

// На телефоне колонкам хватает только иконок: три подписи в 366 px не встают
const CHANNEL_ICONS = {
  inApp: RiNotification3Line,
  byTelegram: RiTelegramLine,
  byEmail: RiMailLine,
};

const valueKey = (channel, category) => `${channel}:${category.key}`;

const channelHeader = ({ key, label }) => {
  const Icon = CHANNEL_ICONS[key];
  return (
    <span
      key={key}
      className="flex w-24 flex-none items-center justify-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase max-md:w-14"
    >
      <span className="max-md:hidden">{label}</span>
      <Icon size={16} aria-label={label} className="md:hidden" />
    </span>
  );
};

const Notifications = ({ user, initialPrefs }) => {
  const can = useCan();
  const visibleCategories = notifyEventsFor({
    personal: initialPrefs.personalNotifications,
    modules: initialPrefs.modules,
    isEndUser: user.isEndUser,
    hasAction: (id) => {
      const [resource, action] = id.split(".");
      return can({ [resource]: [action] });
    },
  });
  const [values, setValues] = useState({});
  useDraftSection(() => {
    const notify = {};
    for (const { key: channel } of NOTIFY_CHANNELS) {
      for (const category of visibleCategories) {
        const value = values[valueKey(channel, category)];
        if (value === undefined || value === notifyValue(user.notify, channel, category) || !editableNotify(category, channel)) continue;
        (notify[channel] ??= {})[category.key] = value;
      }
    }
    return { notify };
  });

  const tgDisabled =
    !user.telegramBot?.isActive || !initialPrefs.telegramNotifications;
  const emailDisabled = !initialPrefs.emailNotifications;
  // «В приложении» не выключается никем: транспорта у него нет
  const channelDisabled = { inApp: false, byTelegram: tgDisabled, byEmail: emailDisabled };

  const toggle = (key, checked) => setValues((prev) => ({ ...prev, [key]: checked }));

  // Каналы, выключенные глобально, перечисляем одной фразой: три отдельных
  // предупреждения подряд превращали шапку секции в стену.
  const telegramDisabled = !initialPrefs.telegramNotifications;
  const offChannels =
    emailDisabled && telegramDisabled
      ? "Почта и Telegram отключены администратором"
      : emailDisabled
        ? "Почта отключена администратором"
        : telegramDisabled
          ? "Telegram отключён администратором"
          : null;

  if (visibleCategories.length === 0) {
    return (
      <HealthRow
        state="warning"
        title="Уведомления отключены администратором"
        hint="Все категории событий выключены — настраивать нечего"
        className="border-t-0"
      />
    );
  }

  return (
    <>
      {/* Одно сообщение вместо стопки: выключенные каналы называются вместе,
          а «подключите бота» остаётся отдельной строкой — там есть что сделать */}
      {offChannels && (
        <HealthRow
          state="warning"
          title={offChannels}
          hint="Галочки ниже сохранятся, но сообщения приходить не будут"
          className="border-t-0"
        />
      )}
      {initialPrefs.telegramNotifications && !user.telegramBot?.isActive && (
        <HealthRow
          state="info"
          title="Бот Telegram не подключён"
          hint={
            <>
              Подключите его в разделе{" "}
              <a
                href="#integrations"
                className="font-medium text-accent-text underline"
              >
                Интеграции
              </a>
              , иначе Telegram-уведомления приходить не будут.
            </>
          }
          className="border-t-0"
        />
      )}

      <div className="flex items-center px-5 pt-1 pb-2.5">
        <span className="flex-1" />
        {NOTIFY_CHANNELS.map(channelHeader)}
      </div>
      {visibleCategories.map((category) => (
        <div
          key={category.key}
          className="flex items-center border-t border-border-soft px-5 py-3.5"
        >
          <span className="min-w-0 flex-1 pe-2">
            <span className="block text-base">{category.label}</span>
            {category.hint && (
              <span className="block text-sm text-muted-foreground">
                {category.hint}
              </span>
            )}
          </span>
          {NOTIFY_CHANNELS.map(({ key: channel, label }) => {
            const key = valueKey(channel, category);
            const forcedOn = category.alwaysInApp && channel === "inApp";
            const disabled =
              channelDisabled[channel] ||
              (category.inAppOnly && channel !== "inApp") ||
              forcedOn;
            return (
              <span
                key={channel}
                className="grid w-24 flex-none place-items-center max-md:w-14"
              >
                <Checkbox
                  className={cn("size-5", disabled && "opacity-40")}
                  checked={values[key] ?? notifyValue(user.notify, channel, category)}
                  disabled={disabled}
                  onCheckedChange={(checked) => toggle(key, checked)}
                  aria-label={`${category.label} — ${label}`}
                />
              </span>
            );
          })}
        </div>
      ))}
    </>
  );
};

export default Notifications;
