import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  MessageSquare,
  RefreshCw,
  Send,
  X,
} from "lucide-react";
import { Button } from "./components/ui/button";
import {
  supportClientSend,
  supportClientThread,
  type SupportMessage,
  type SupportThread,
} from "./hooks/useApi";
import { fmtKyiv } from "./lib/kyivTime";

const POLL_MS = 4000;

function parseError(e: unknown): { message: string; code?: string; status?: number } {
  const err = e as (Error & { status?: number; body?: string }) | null;
  let message = err?.message || String(e || "Неизвестная ошибка");
  let code: string | undefined;
  if (err?.body) {
    try {
      const j = JSON.parse(err.body) as Record<string, unknown>;
      if (typeof j.message === "string" && j.message) message = j.message;
      else if (typeof j.error === "string" && j.error) message = j.error;
      if (typeof j.error === "string") code = j.error;
    } catch {
      /* тело не JSON */
    }
  }
  return { message, code, status: err?.status };
}

/**
 * Окно «Связаться с администратором» в локальном приложении.
 * Сообщения идут через официального Telegram-бота: личный Telegram
 * администратора клиенту не раскрывается. Отправлять можно только с
 * зарегистрированной установки; ответы приходят в Telegram и сюда.
 */
export default function SupportDialog({
  open,
  installationId,
  onClose,
  onUnreadChange,
}: {
  open: boolean;
  installationId: string | null;
  onClose: () => void;
  onUnreadChange?: (count: number) => void;
}) {
  const [thread, setThread] = useState<SupportThread | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const threadRef = useRef<SupportThread | null>(null);
  const onUnreadRef = useRef(onUnreadChange);
  onUnreadRef.current = onUnreadChange;

  const load = useCallback(
    async (markRead: boolean) => {
      if (!installationId) return;
      try {
        const data = await supportClientThread(installationId, markRead);
        threadRef.current = data;
        setThread(data);
        setError(null);
        setErrorCode(null);
        onUnreadRef.current?.(data.unread_client ?? 0);
      } catch (e) {
        const parsed = parseError(e);
        if (parsed.status === 403 && (parsed.code === "registration_required" || parsed.code === "account_blocked")) {
          threadRef.current = null;
          setThread(null);
          setErrorCode(parsed.code);
          setError(parsed.message);
          onUnreadRef.current?.(0);
        } else if (markRead) {
          setError(parsed.message);
          setErrorCode((prev) => (threadRef.current ? prev : "connection_error"));
        }
      }
    },
    [installationId],
  );

  // Первичная загрузка и опрос, пока окно открыто.
  useEffect(() => {
    if (!open || !installationId) return;
    let alive = true;
    setLoading(true);
    setSendError(null);
    void (async () => {
      await load(true);
      if (alive) setLoading(false);
    })();
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void load(true);
    }, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [open, installationId, load]);

  // Автопрокрутка к последнему сообщению.
  useEffect(() => {
    if (!open) return;
    messagesEndRef.current?.scrollIntoView({ block: "end" });
  }, [open, thread?.messages.length]);

  // Фокус в поле ввода при открытии.
  useEffect(() => {
    if (open) {
      const t = window.setTimeout(() => textareaRef.current?.focus(), 50);
      return () => window.clearTimeout(t);
    }
  }, [open]);

  // Esc закрывает окно.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const registered = !!thread && !errorCode;
  const messages: SupportMessage[] = thread?.messages ?? [];
  const coldStart = !!errorCode;

  const send = async () => {
    if (!installationId || sending) return;
    const value = text.trim();
    if (!value) return;
    setSending(true);
    setSendError(null);
    try {
      await supportClientSend(installationId, value);
      setText("");
      await load(true);
      window.setTimeout(() => messagesEndRef.current?.scrollIntoView({ block: "end" }), 30);
    } catch (e) {
      const parsed = parseError(e);
      if (parsed.status === 403 && (parsed.code === "registration_required" || parsed.code === "account_blocked")) {
        threadRef.current = null;
        setErrorCode(parsed.code);
        setError(parsed.message);
      } else {
        setSendError(parsed.message);
      }
    } finally {
      setSending(false);
    }
  };

  const registerUrl = installationId
    ? `https://osdal.duckdns.org/scalper-register/?install=${encodeURIComponent(installationId)}`
    : "https://osdal.duckdns.org/scalper-register/";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-t-xl border border-[#2b3440] bg-[#161b22] shadow-2xl sm:h-[72vh] sm:rounded-xl">
        {/* Шапка */}
        <div className="flex items-start justify-between gap-3 border-b border-[#2b3440] px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#e6edf3]">
              <MessageSquare className="h-4 w-4 text-[#f0b90b]" />
              Связаться с администратором
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[#8b949e]">
              Сообщения передаются через официального Telegram-бота. Личные контакты не раскрываются.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Закрыть"
            className="rounded-md p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Тело */}
        <div className="flex-1 overflow-y-auto px-3 py-3 sm:px-4">
          {loading && !thread && !coldStart && (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#8b949e]">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Загрузка…
            </div>
          )}

          {coldStart && errorCode === "registration_required" && (
            <div className="mx-auto max-w-md space-y-3 py-6 text-center">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-[#2b3440] bg-[#0d1117]">
                <Lock className="h-4 w-4 text-[#f0b90b]" />
              </div>
              <div className="text-sm font-semibold text-[#e6edf3]">Нужна регистрация через Telegram</div>
              <p className="text-xs leading-relaxed text-[#8b949e]">
                Чтобы написать администратору через официального бота, зарегистрируйте установку через Telegram.
                Это нужно, чтобы ответ пришёл вам в Telegram и в приложение.
              </p>
              <a
                href={registerUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-center rounded-md bg-[#f0b90b] px-3 py-1.5 text-xs font-semibold text-[#0d1117] hover:bg-[#f0b90b]/90"
              >
                Зарегистрироваться в Telegram
              </a>
            </div>
          )}

          {coldStart && errorCode === "account_blocked" && (
            <div className="mx-auto max-w-md space-y-2 py-8 text-center">
              <AlertTriangle className="mx-auto h-6 w-6 text-red-400" />
              <div className="text-sm font-semibold text-[#e6edf3]">Аккаунт заблокирован</div>
              <p className="text-xs text-[#8b949e]">{error}</p>
            </div>
          )}

          {coldStart && errorCode !== "registration_required" && errorCode !== "account_blocked" && (
            <div className="mx-auto max-w-md space-y-3 py-8 text-center">
              <AlertTriangle className="mx-auto h-6 w-6 text-amber-400" />
              <div className="text-xs text-amber-300">{error}</div>
              <Button size="sm" variant="outline" onClick={() => void load(true)} className="border-[#2b3440] text-[#c9d1d9]">
                <RefreshCw className="mr-1.5 h-3 w-3" /> Повторить
              </Button>
            </div>
          )}

          {!coldStart && registered && messages.length === 0 && (
            <div className="mx-auto max-w-md space-y-2 py-8 text-center">
              <MessageSquare className="mx-auto h-6 w-6 text-[#6e7681]" />
              <div className="text-sm text-[#c9d1d9]">Напишите администратору</div>
              <p className="text-xs leading-relaxed text-[#8b949e]">
                Опишите вопрос — сообщение придёт администратору через официального бота.
                Ответ появится здесь и в Telegram.
              </p>
            </div>
          )}

          {!coldStart && messages.length > 0 && (
            <div className="space-y-2.5">
              {messages.map((m) => {
                const mine = m.direction === "client";
                return (
                  <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                    <div
                      className={`max-w-[86%] rounded-lg border px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                        mine
                          ? "border-[#3b4656] bg-[#2b3440] text-[#e6edf3]"
                          : "border-[#f0b90b]/40 bg-[#f0b90b]/10 text-[#e6edf3]"
                      }`}
                    >
                      <div className={`mb-0.5 text-[10px] ${mine ? "text-[#8b949e]" : "text-[#f0b90b]"}`}>
                        {mine ? "Вы" : "Администратор"} · {fmtKyiv(m.created_at)}
                      </div>
                      <div>{m.message}</div>
                      {mine && (
                        <div className="mt-1 flex items-center gap-1 text-[10px] text-[#8b949e]">
                          {m.telegram_delivered ? (
                            <>
                              <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400" /> Доставлено администратору
                            </>
                          ) : (
                            <>Отправлено</>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {/* Поле ввода */}
        {!coldStart && (
          <div className="border-t border-[#2b3440] bg-[#0d1117] px-3 py-3 sm:px-4">
            {sendError && (
              <div className="mb-2 rounded-md border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-300">
                {sendError}
              </div>
            )}
            {!installationId ? (
              <div className="text-[11px] text-[#8b949e]">Не удалось определить ID установки.</div>
            ) : (
              <>
                <div className="flex items-end gap-2">
                  <textarea
                    ref={textareaRef}
                    rows={2}
                    maxLength={2000}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    disabled={sending || coldStart}
                    placeholder="Ваше сообщение администратору…"
                    className="min-h-[44px] flex-1 resize-none rounded-md border border-[#2b3440] bg-[#161b22] px-3 py-2 text-sm text-[#e6edf3] placeholder:text-[#6e7681] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656]"
                  />
                  <Button
                    onClick={() => void send()}
                    disabled={sending || !text.trim()}
                    className="h-[44px] shrink-0 bg-[#f0b90b] px-3 font-semibold text-[#0d1117] hover:bg-[#f0b90b]/90 disabled:opacity-50"
                    title="Отправить (Enter)"
                  >
                    {sending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  </Button>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[10px] text-[#6e7681]">
                  <span>Enter — отправить · Shift+Enter — новая строка</span>
                  <span className="font-mono">{text.length}/2000</span>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
