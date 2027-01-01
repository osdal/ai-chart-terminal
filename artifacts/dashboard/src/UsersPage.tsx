import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Lock,
  LogOut,
  MessageSquare,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  Users,
  Wallet,
} from "lucide-react";
import {
  fetchLicenseStatus,
  fetchSettingsSession,
  loginSettings,
  logoutSettings,
  registrationDeleteUser,
  registrationGrantLicense,
  registrationSetStatus,
  registrationStats,
  registrationSetGift,
  registrationSetGiftPayment,
  registrationSettings,
  registrationUnbindLicense,
  registrationUsers,
  supportAdminReply,
  supportAdminThread,
  supportSaveSettings,
  supportSendTest,
  supportSettings,
  supportThreads,
  type LicenseStatus,
  type RegisteredUser,
  type RegistrationStats,
  type SettingsSession,
  type SupportMessage,
  type SupportSettings,
  type SupportThread,
  type SupportThreadListItem,
} from "./hooks/useApi";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./components/ui/table";
import { fmtKyiv } from "./lib/kyivTime";

const inputCls =
  "w-full rounded-md border border-[#2b3440] bg-[#0d1117] px-3 py-1.5 text-sm text-[#e6edf3] placeholder:text-[#6e7681] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656]";

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e || "Неизвестная ошибка");
}

function isAuthError(e: unknown): boolean {
  return (e as { status?: number } | null)?.status === 401;
}

function apiErrorText(e: unknown): string {
  const err = e as (Error & { status?: number; body?: string }) | null;
  let text = err?.message || String(e || "Неизвестная ошибка");
  if (err?.body) {
    try {
      const j = JSON.parse(err.body) as Record<string, unknown>;
      if (typeof j.message === "string" && j.message) text = j.message;
      else if (typeof j.error === "string" && j.error) text = j.error;
    } catch {
      /* тело не JSON */
    }
  }
  return text;
}

function supportUserLabel(u: {
  telegram_username?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  telegram_id?: number | null;
  id?: number;
  user_id?: number;
}): string {
  if (u.telegram_username) return `@${u.telegram_username}`;
  const full = `${u.first_name || ""} ${u.last_name || ""}`.trim();
  if (full) return full;
  if (u.telegram_id != null) return `tg${u.telegram_id}`;
  return `#${u.id ?? u.user_id ?? "?"}`;
}

// ── Страница управления пользователями (/users) ───────────────────────────────

export default function UsersPage() {
  const [session, setSession] = useState<SettingsSession | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const [adminToken, setAdminToken] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [hosted, setHosted] = useState<boolean | null>(null);
  const [hostedLoading, setHostedLoading] = useState(true);

  const [stats, setStats] = useState<RegistrationStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);

  const [users, setUsers] = useState<RegisteredUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersError, setUsersError] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [gift, setGift] = useState("");
  const [giftBusy, setGiftBusy] = useState(false);
  const [giftMessage, setGiftMessage] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [messageType, setMessageType] = useState<"ok" | "err">("ok");

  const grantBusy = new Set<number>();
  const giftPayBusy = new Set<number>();
  const unbindBusy = new Set<number>();
  const deleteBusy = new Set<number>();
  const statusBusy = new Set<number>();

  // ── связь с клиентами через официального бота ───────────────────────────
  const [tab, setTab] = useState<"users" | "messages">("users");
  const [threads, setThreads] = useState<SupportThreadListItem[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const [activeUserId, setActiveUserId] = useState<number | null>(null);
  const [activeThread, setActiveThread] = useState<SupportThread | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replyNotice, setReplyNotice] = useState<string | null>(null);
  const [supportCfg, setSupportCfg] = useState<SupportSettings | null>(null);
  const [chatIdInput, setChatIdInput] = useState("");
  const [cfgBusy, setCfgBusy] = useState(false);
  const [cfgMessage, setCfgMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [testBusy, setTestBusy] = useState(false);

  const showNotice = (text: string, type: "ok" | "err" = "ok") => {
    setMessage(text);
    setMessageType(type);
    setTimeout(() => setMessage(null), 6000);
  };

  // ── сессия настроек ─────────────────────────────────────────────────────

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await fetchSettingsSession();
        if (!alive) return;
        setSession(s);
      } catch (e) {
        if (alive) setSessionError(errorMessage(e));
      } finally {
        if (alive) setSessionLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // ── recognised hosted site (лицензия дашборда) ──────────────────────────

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const lic = await fetchLicenseStatus();
        if (!alive) return;
        setHosted(!!lic.hostedSite);
      } catch {
        if (alive) setHosted(false);
      } finally {
        if (alive) setHostedLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // ── статистика ──────────────────────────────────────────────────────────

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    setStatsError(null);
    try {
      const s = await registrationStats();
      setStats(s);
    } catch (e) {
      setStatsError(errorMessage(e));
    } finally {
      setStatsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (session?.authenticated) void loadStats();
  }, [session?.authenticated, loadStats]);

  // ── список пользователей ────────────────────────────────────────────────

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    setUsersError(null);
    try {
      const res = await registrationUsers(500);
      setUsers(res.users || []);
    } catch (e) {
      if (isAuthError(e)) {
        setUsers([]);
      } else {
        setUsersError(errorMessage(e));
      }
    } finally {
      setUsersLoading(false);
    }
  }, []);

  useEffect(() => {
    if (session?.authenticated) void loadUsers();
  }, [session?.authenticated, loadUsers]);

  // ── сообщения клиентов ──────────────────────────────────────────────────

  const loadThreads = useCallback(async () => {
    setThreadsError(null);
    try {
      const res = await supportThreads();
      setThreads(res.threads || []);
    } catch (e) {
      if (isAuthError(e)) setThreads([]);
      else setThreadsError(apiErrorText(e));
    } finally {
      setThreadsLoading(false);
    }
  }, []);

  const loadSupportCfg = useCallback(async () => {
    try {
      const s = await supportSettings();
      setSupportCfg(s);
      setChatIdInput((prev) => (prev ? prev : s.admin_chat_id || ""));
    } catch {
      /* не критично */
    }
  }, []);

  const loadActiveThread = useCallback(async (userId: number, silent = false) => {
    if (!silent) {
      setThreadLoading(true);
      setThreadError(null);
    }
    try {
      const t = await supportAdminThread(userId);
      setActiveThread(t);
      setThreadError(null);
    } catch (e) {
      if (!silent) setThreadError(apiErrorText(e));
      else if (isAuthError(e)) setActiveThread(null);
    } finally {
      if (!silent) setThreadLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!session?.authenticated) {
      setThreads([]);
      setThreadsLoading(true);
      return;
    }
    void loadThreads();
    void loadSupportCfg();
    const id = window.setInterval(() => {
      if (!document.hidden) void loadThreads();
    }, 15_000);
    return () => window.clearInterval(id);
  }, [session?.authenticated, loadThreads, loadSupportCfg]);

  useEffect(() => {
    if (!session?.authenticated || tab !== "messages" || activeUserId == null) return;
    void loadActiveThread(activeUserId, true);
    void loadThreads();
    const id = window.setInterval(() => {
      if (!document.hidden) void loadActiveThread(activeUserId, true);
    }, 5000);
    return () => window.clearInterval(id);
  }, [session?.authenticated, tab, activeUserId, loadActiveThread, loadThreads]);

  const openThread = (userId: number) => {
    setTab("messages");
    setActiveUserId(userId);
    setActiveThread(null);
    setReplyText("");
    setReplyError(null);
    setReplyNotice(null);
    setThreadError(null);
    void loadActiveThread(userId);
    void loadThreads();
  };

  const sendReply = async () => {
    if (activeUserId == null || replyBusy) return;
    const value = replyText.trim();
    if (!value) return;
    setReplyBusy(true);
    setReplyError(null);
    setReplyNotice(null);
    try {
      const res = await supportAdminReply(activeUserId, value);
      setReplyText("");
      if (res.delivered) {
        setReplyNotice("Ответ отправлен клиенту в Telegram и появится в приложении.");
      } else {
        setReplyNotice(
          `Ответ сохранён в истории, но не доставлен в Telegram${res.delivery_error ? `: ${res.delivery_error}` : "."}`
        );
      }
      await loadActiveThread(activeUserId, true);
      void loadThreads();
    } catch (e) {
      setReplyError(apiErrorText(e));
    } finally {
      setReplyBusy(false);
    }
  };

  const saveChatId = async () => {
    setCfgBusy(true);
    setCfgMessage(null);
    try {
      const res = await supportSaveSettings(chatIdInput.trim());
      setSupportCfg(res);
      setChatIdInput(res.admin_chat_id || "");
      setCfgMessage({ text: "Chat ID сохранён.", ok: true });
    } catch (e) {
      setCfgMessage({ text: apiErrorText(e), ok: false });
    } finally {
      setCfgBusy(false);
    }
  };

  const sendTestMessage = async () => {
    setTestBusy(true);
    setCfgMessage(null);
    try {
      const res = await supportSendTest();
      setCfgMessage({ text: res.message || "Тестовое сообщение отправлено.", ok: true });
    } catch (e) {
      setCfgMessage({ text: apiErrorText(e), ok: false });
    } finally {
      setTestBusy(false);
    }
  };

  const totalUnreadThreads = threads.reduce((sum, t) => sum + (t.unread || 0), 0);

  const filteredUsers = users.filter((u) => {
    const q = search.toLowerCase();
    return (
      String(u.id).includes(q) ||
      String(u.telegram_id ?? "").includes(q) ||
      String(u.telegram_username ?? "").toLowerCase().includes(q) ||
      String(u.first_name ?? "").toLowerCase().includes(q) ||
      String(u.last_name ?? "").toLowerCase().includes(q) ||
      String(u.installation_id ?? "").toLowerCase().includes(q) ||
      String(u.notes ?? "").toLowerCase().includes(q)
    );
  });

  // ── вход / выход ────────────────────────────────────────────────────────

  const doLogin = async () => {
    if (!adminToken) {
      setLoginError("Введите токен администратора.");
      return;
    }
    setLoginBusy(true);
    setLoginError(null);
    try {
      await loginSettings(adminToken);
      setAdminToken("");
      setSession((prev) => (prev ? { ...prev, authenticated: true } : prev));
      void loadStats();
      void loadUsers();
    } catch (e) {
      setLoginError(errorMessage(e));
    } finally {
      setLoginBusy(false);
    }
  };

  const doLogout = async () => {
    try {
      await logoutSettings();
    } catch {
      /* cookie всё равно будет очищена */
    }
    setSession((prev) => (prev ? { ...prev, authenticated: false } : prev));
    setStats(null);
    setUsers([]);
    setThreads([]);
    setActiveThread(null);
    setActiveUserId(null);
    setSupportCfg(null);
    setChatIdInput("");
    setTab("users");
    setAdminToken("");
    setLoginError(null);
    setMessage(null);
  };

  // ── действия над пользователем ──────────────────────────────────────────

  const toggleStatus = async (u: RegisteredUser) => {
    const next = u.status === "blocked" ? "active" : "blocked";
    statusBusy.add(u.id);
    try {
      await registrationSetStatus(u.id, next);
      setUsers((prev) =>
        prev.map((x) => (x.id === u.id ? { ...x, status: next } : x))
      );
      showNotice(
        next === "active" ? "Пользователь разблокирован." : "Пользователь заблокирован."
      );
    } catch (e) {
      showNotice(errorMessage(e), "err");
    } finally {
      statusBusy.delete(u.id);
    }
  };

  const grantLicense = async (u: RegisteredUser, daysInput: string) => {
    const days = parseInt(daysInput, 10);
    if (!days || days < 1 || days > 3650) {
      showNotice("Укажите число дней от 1 до 3650.", "err");
      return;
    }
    grantBusy.add(u.id);
    try {
      const res = await registrationGrantLicense(u.id, days, "Выдано из /users");
      setUsers((prev) =>
        prev.map((x) => (x.id === u.id ? res.user : x))
      );
      showNotice(`PRO выдан на ${days} дн.`);
    } catch (e) {
      showNotice(errorMessage(e), "err");
    } finally {
      grantBusy.delete(u.id);
    }
  };

  const setGiftPayment = async (u: RegisteredUser, amountInput: string) => {
    const trimmed = amountInput.trim();
    const amount = Number(trimmed);
    if (!trimmed || !Number.isInteger(amount) || amount < 0 || amount > 3650) {
      showNotice("Укажите целое число долларов от 0 до 3650 (0 — снять подарок).", "err");
      return;
    }
    giftPayBusy.add(u.id);
    try {
      const res = await registrationSetGiftPayment(u.id, amount, "Подарок из /users");
      setUsers((prev) => prev.map((x) => (x.id === u.id ? res.user : x)));
      showNotice(
        amount > 0
          ? `Назначена подаренная оплата: $${amount} (${amount} дн.).`
          : "Подаренная оплата снята."
      );
    } catch (e) {
      showNotice(errorMessage(e), "err");
    } finally {
      giftPayBusy.delete(u.id);
    }
  };

  const unbindLicense = async (u: RegisteredUser) => {
    if (!window.confirm("Отвязать активную установку от PRO-лицензии пользователя?")) return;
    unbindBusy.add(u.id);
    try {
      const res = await registrationUnbindLicense(u.id);
      setUsers((prev) =>
        prev.map((x) => (x.id === u.id ? res.user : x))
      );
      showNotice("Установка отвязана от лицензии.");
    } catch (e) {
      showNotice(errorMessage(e), "err");
    } finally {
      unbindBusy.delete(u.id);
    }
  };

  const removeUser = async (u: RegisteredUser) => {
    if (!window.confirm(`Удалить пользователя #${u.id} (${u.telegram_username || u.email})?`)) return;
    deleteBusy.add(u.id);
    try {
      await registrationDeleteUser(u.id);
      setUsers((prev) => prev.filter((x) => x.id !== u.id));
      showNotice("Пользователь удалён.");
    } catch (e) {
      showNotice(errorMessage(e), "err");
    } finally {
      deleteBusy.delete(u.id);
    }
  };

  // ── default gift ────────────────────────────────────────────────────────

  const loadGift = useCallback(async () => {
    try {
      const s = await registrationSettings();
      setGift(String(s.default_gift_usd ?? 0));
    } catch {
      /* не критично */
    }
  }, []);

  const saveGift = async () => {
    const value = parseFloat(gift);
    if (!Number.isFinite(value) || value < 0) {
      setGiftMessage("Укажите корректную сумму.");
      return;
    }
    setGiftBusy(true);
    try {
      const res = await registrationSetGift(value);
      setGiftMessage(`Сохранено: ${res.default_gift_usd} $`);
      setTimeout(() => setGiftMessage(null), 4000);
    } catch (e) {
      setGiftMessage(errorMessage(e));
    } finally {
      setGiftBusy(false);
    }
  };

  useEffect(() => {
    if (session?.authenticated) void loadGift();
  }, [session?.authenticated]);

  // ── rendering ───────────────────────────────────────────────────────────

  if (sessionLoading || hostedLoading) {
    return (
      <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
        <div className="mx-auto w-full max-w-4xl space-y-5 px-3 py-4 sm:px-6 sm:py-6">
          <Card className="border border-[#2b3440] bg-[#161b22]">
            <CardContent className="flex items-center gap-2 px-4 py-6 text-sm text-[#8b949e]">
              <RefreshCw className="h-4 w-4 animate-spin" />
              Проверяю доступ…
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  if (sessionError) {
    return (
      <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
        <div className="mx-auto w-full max-w-4xl space-y-5 px-3 py-4 sm:px-6 sm:py-6">
          <Card className="border border-red-500/40 bg-[#161b22]">
            <CardContent className="space-y-2 px-4 py-4">
              <div className="flex items-center gap-2 text-sm font-medium text-red-300">
                <AlertTriangle className="h-4 w-4" />
                Не удалось проверить доступ
              </div>
              <p className="text-xs text-[#8b949e]">{sessionError}</p>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  const configured = session?.configured ?? false;
  const isLocalInstall = session ? !session.hostedSite : hosted === false;

  // На клиентской локальной установке (не админ-сайт) управление пользователями недоступно.
  if (isLocalInstall) {
    return (
      <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
        <div className="mx-auto w-full max-w-md space-y-5 px-3 py-4 sm:px-6 sm:py-6">
          <Card className="border border-[#2b3440] bg-[#161b22]">
            <CardContent className="space-y-2 px-4 py-4">
              <div className="flex items-center gap-2 text-sm font-medium text-[#e6edf3]">
                <Users className="h-4 w-4 text-[#8b949e]" />
                Управление пользователями — только на админ-сайте
              </div>
              <p className="text-xs leading-relaxed text-[#8b949e]">
                Страница <span className="font-mono">/users</span> показывает полный список зарегистрированных
                клиентов и их лицензий только на админ-сайте <span className="font-mono">https://osdal.duckdns.org</span>
                (после входа администратора). На локальной установке настройки бота открываются после
                регистрации через Telegram.
              </p>
              <Button asChild variant="outline" size="sm" className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]">
                <a href="/settings">Настройки бота</a>
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  if (!configured || !session?.authenticated) {
    if (!configured) {
      return (
        <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
          <div className="mx-auto w-full max-w-md space-y-5 px-3 py-4 sm:px-6 sm:py-6">
            <Card className="border border-amber-500/40 bg-[#161b22]">
              <CardContent className="space-y-2 px-4 py-4">
                <div className="flex items-center gap-2 text-sm font-medium text-amber-300">
                  <Lock className="h-4 w-4" />
                  Админ-доступ к настройкам не настроен
                </div>
                <p className="text-xs leading-relaxed text-[#8b949e]">
                  Доступ к управлению пользователями закрыт, пока в <span className="font-mono">.env.live</span> не задан
                  токен администратора. Добавьте <span className="font-mono">SETTINGS_ADMIN_TOKEN=&lt;токен&gt;</span> и
                  перезапустите API.
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      );
    }
    return (
      <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
        <div className="mx-auto w-full max-w-md space-y-5 px-3 py-4 sm:px-6 sm:py-6">
          <Card className="border border-[#2b3440] bg-[#161b22]">
            <CardHeader className="px-4 pb-2 pt-4">
              <CardTitle className="flex items-center gap-2 text-base text-[#e6edf3]">
                <ShieldCheck className="h-4 w-4" /> Вход администратора
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 px-4 pb-4">
              <p className="text-xs leading-relaxed text-[#8b949e]">
                Введите токен администратора из{" "}
                <span className="font-mono">SETTINGS_ADMIN_TOKEN</span>. Сессия хранится в защищённой
                HttpOnly cookie.
              </p>
              <label className="block text-xs text-[#8b949e]">
                Токен администратора
                <input
                  type="password"
                  autoComplete="off"
                  value={adminToken}
                  onChange={(e) => setAdminToken(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !loginBusy) void doLogin();
                  }}
                  disabled={loginBusy}
                  placeholder="Токен администратора"
                  className={`${inputCls} mt-1`}
                />
              </label>
              {loginError && (
                <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {loginError}
                </div>
              )}
              <Button className="w-full" onClick={() => void doLogin()} disabled={loginBusy || !adminToken}>
                {loginBusy ? "Проверка…" : "Войти"}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // ── полная админская страница (hostedSite === true) ─────────────────────

  const editionBadge = (u: RegisteredUser) => {
    const lic = u.license;
    if (!lic || !lic.exists) {
      return <Badge className="border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]">—</Badge>;
    }
    if (lic.active) {
      return (
        <Badge className="border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
          PRO · {lic.days_left} дн.
        </Badge>
      );
    }
    return <Badge className="border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]">FREE</Badge>;
  };

  const statusBadge = (status: string) => {
    if (status === "active") {
      return <Badge className="border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">Активен</Badge>;
    }
    if (status === "blocked") {
      return <Badge className="border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-300">Заблокирован</Badge>;
    }
    return <Badge className="border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]">{status}</Badge>;
  };

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Поиск по имени, Telegram, installation_id…"
        className={inputCls}
      />
      <Button variant="outline" size="sm" onClick={() => void loadUsers()} className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]">
        <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Обновить
      </Button>
      <Button asChild variant="outline" size="sm" className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]">
        <a href="/" title="Вернуться в дашборд">
          <ArrowLeft className="mr-1.5 h-3.5 w-3.5" /> Дашборд
        </a>
      </Button>
      <Button variant="outline" size="sm" onClick={() => void doLogout()} className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]">
        <LogOut className="mr-1.5 h-3.5 w-3.5" /> Выйти
      </Button>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
      <div className="mx-auto w-full space-y-5 px-3 py-4 sm:px-6 sm:py-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="text-lg font-semibold tracking-tight text-[#e6edf3] sm:text-xl">
              Пользователи
            </h1>
            <p className="text-[11px] text-[#8b949e] sm:text-xs">
              Управление зарегистрированными клиентами и их PRO-лицензиями.
            </p>
          </div>
          {headerActions}
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b border-[#2b3440] pb-2">
          <button
            type="button"
            onClick={() => setTab("users")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              tab === "users"
                ? "bg-[#21262d] text-[#e6edf3]"
                : "text-[#8b949e] hover:bg-[#161b22] hover:text-[#c9d1d9]"
            }`}
          >
            <Users className="h-3.5 w-3.5" /> Пользователи
          </button>
          <button
            type="button"
            onClick={() => setTab("messages")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              tab === "messages"
                ? "bg-[#21262d] text-[#e6edf3]"
                : "text-[#8b949e] hover:bg-[#161b22] hover:text-[#c9d1d9]"
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" /> Сообщения
            {totalUnreadThreads > 0 && (
              <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-[#f0b90b] px-1 text-[10px] font-bold leading-[18px] text-[#0d1117]">
                {totalUnreadThreads > 99 ? "99+" : totalUnreadThreads}
              </span>
            )}
          </button>
        </div>

        {message && (
          <div className={`rounded-md px-3 py-2 text-xs ${
            messageType === "ok"
              ? "border border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
              : "border border-red-500/40 bg-red-500/10 text-red-300"
          }`}>
            {message}
          </div>
        )}

        {tab === "users" ? (
        <>
        {!statsLoading && statsError && (
          <Card className="border border-red-500/40 bg-[#161b22]">
            <CardContent className="space-y-2 px-4 py-4">
              <div className="flex items-center gap-2 text-sm font-medium text-red-300">
                <AlertTriangle className="h-4 w-4" />
                Не удалось загрузить статистику
              </div>
              <p className="text-xs text-[#8b949e]">{statsError}</p>
            </CardContent>
          </Card>
        )}

        {/* статистика */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <StatCard
            title="Всего пользователей"
            value={stats ? String(stats.total) : "—"}
            subtitle={stats ? `Telegram: ${stats.telegram} · сегодня: ${stats.registered_today}` : ""}
            icon={<Users className="h-5 w-5" />}
          />
          <StatCard
            title="Активные"
            value={stats ? String(stats.active) : "—"}
            subtitle={stats ? `Заблокировано: ${stats.blocked}` : ""}
            icon={<CheckCircle2 className="h-5 w-5 text-emerald-400" />}
          />
          <StatCard
            title="Баланс, USD"
            value={stats ? String(stats.total_balance_usd) : "—"}
            subtitle="Сумма по внутренним счетам"
            icon={<Wallet className="h-5 w-5 text-yellow-400" />}
          />
        </div>

        {/* настройка подарка */}
        <Card className="border border-[#2b3440] bg-[#161b22]">
          <CardHeader className="px-4 pb-2 pt-4">
            <CardTitle className="text-base text-[#e6edf3]">Порог подарка (default_gift_usd)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 px-4 pb-4">
            <p className="text-[11px] text-[#8b949e]">
              Сумма в USD, при попадании которой на баланс клиента начисляется приветственный подарок.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="number"
                step="0.01"
                min="0"
                value={gift}
                onChange={(e) => setGift(e.target.value)}
                placeholder="0"
                className="rounded-md border border-[#2b3440] bg-[#0d1117] px-3 py-1.5 text-sm text-[#e6edf3] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656] w-32"
              />
              <Button
                disabled={giftBusy}
                onClick={() => void saveGift()}
                className="bg-[#f0b90b] font-semibold text-[#0d1117] hover:bg-[#f0b90b]/90"
              >
                {giftBusy ? "Сохранение…" : <><Save className="mr-1.5 h-3.5 w-3.5" />Сохранить</>}
              </Button>
              {giftMessage && (
                <span className={`text-[11px] ${giftMessage.startsWith("Сохранено") ? "text-emerald-400" : "text-red-300"}`}>
                  {giftMessage}
                </span>
              )}
            </div>
          </CardContent>
        </Card>

        {/* таблица пользователей */}
        <Card className="border border-[#2b3440] bg-[#161b22]">
          <CardContent className="p-0">
            <div className="overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow className="[&_tr]:border-b [&_tr]:border-[#2b3440]">
                    <TableHead className="h-10 px-4 text-[10px] font-semibold text-[#8b949e]">#</TableHead>
                    <TableHead className="h-10 px-4 text-left text-[10px] font-semibold text-[#8b949e]">Telegram</TableHead>
                    <TableHead className="h-10 px-4 text-left text-[10px] font-semibold text-[#8b949e]">Имя</TableHead>
                    <TableHead className="h-10 px-4 text-left text-[10px] font-semibold text-[#8b949e]">Статус</TableHead>
                    <TableHead className="h-10 px-4 text-left text-[10px] font-semibold text-[#8b949e]">Установка</TableHead>
                    <TableHead className="h-10 px-4 text-left text-[10px] font-semibold text-[#8b949e]">Лицензия</TableHead>
                    <TableHead className="h-10 px-4 text-right text-[10px] font-semibold text-[#8b949e]">Действия</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredUsers.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="h-24 text-center text-xs text-[#6e7681]">
                        Пользователи не найдены.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredUsers.map((u) => {
                      const lic = u.license;
                      const inst = u.installation_id || "—";
                      const licActive = lic && lic.active;
                      const canUnbind = lic && lic.installation_bound;
                      return (
                        <TableRow key={u.id} className="[&_tr]:border-b [&_tr]:border-[#23272e] hover:bg-[#1c2127]/50">
                          <TableCell className="px-4 text-xs font-mono text-[#8b949e]">#{u.id}</TableCell>
                          <TableCell className="px-4 text-sm text-[#e6edf3]">
                            <div className="font-mono text-xs text-[#8b949e]">tg{u.telegram_id ?? "—"}</div>
                            {u.telegram_username && (
                              <div className="text-[11px] text-[#c9d1d9]">@{u.telegram_username}</div>
                            )}
                          </TableCell>
                          <TableCell className="px-4 text-sm text-[#e6edf3]">
                            {u.first_name || u.last_name ? (
                              <div>
                                <div className="text-xs">{`${u.first_name || ""} ${u.last_name || ""}`.trim()}</div>
                                {u.notes && <div className="text-[11px] text-[#6e7681]">{u.notes}</div>}
                              </div>
                            ) : (
                              <span className="text-xs text-[#6e7681]">—</span>
                            )}
                          </TableCell>
                          <TableCell className="px-4 text-xs">
                            {statusBadge(u.status)}
                            <div className="flex items-center gap-1 mt-1">
                              <Button
                                size="sm"
                                variant={u.status === "blocked" ? "default" : "outline"}
                                disabled={statusBusy.has(u.id)}
                                onClick={() => void toggleStatus(u)}
                                className="border-[#2b3440] text-[10px] px-2 py-0.5 text-[#c9d1d9] hover:bg-[#21262d]"
                              >
                                {statusBusy.has(u.id) ? "…" : u.status === "blocked" ? "Разблокировать" : "Заблокировать"}
                              </Button>
                            </div>
                          </TableCell>
                          <TableCell className="px-4 text-xs font-mono text-[#c9d1d9]">
                            {inst}
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                navigator.clipboard.writeText(inst);
                                showNotice("Установка скопирована");
                              }}
                              className="text-[10px] p-0.5 text-[#8b949e] hover:text-[#c9d1d9] hidden sm:block"
                              title="Копировать installation_id"
                            >
                              <Copy className="h-3 w-3" />
                            </Button>
                          </TableCell>
                          <TableCell className="px-4 text-xs">
                            {lic && lic.exists ? (
                              <div className="space-y-1">
                                {editionBadge(u)}
                                <div className="text-[10px]">
                                  {licActive
                                    ? `активно до ${fmtKyiv(lic.paid_until)} (${lic.days_left} дн.)`
                                    : "не активно"}
                                </div>
                                {((lic.gift_usd ?? 0) > 0 || (lic.paid_days_total ?? 0) > 0) && (
                                  <div className="text-[10px] text-[#8b949e]">
                                    Оплачено: ${lic.paid_days_total ?? 0}
                                    {(lic.gift_usd ?? 0) > 0 ? ` · подарок: $${lic.gift_usd}` : ""}
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-1 mt-1">
                                  <Button
                                    size="sm"
                                    disabled={grantBusy.has(u.id)}
                                    onClick={() => {
                                      // find the input in this row is awkward; instead prompt
                                      const days = window.prompt("Выдать PRO на сколько дней? (1–3650)", "30");
                                      if (days) void grantLicense(u, days);
                                    }}
                                    className="border-[#2b3440] text-[10px] px-2 py-0.5 text-[#c9d1d9] hover:bg-[#21262d]"
                                  >
                                    {grantBusy.has(u.id) ? "…" : "Выдать PRO"}
                                  </Button>
                                  {u.telegram_id != null && (
                                    <Button
                                      size="sm"
                                      disabled={giftPayBusy.has(u.id)}
                                      title="Назначить подаренную оплату в USD (1 USD = 1 день); 0 — снять"
                                      onClick={() => {
                                        const current = String(lic?.gift_usd ?? 0);
                                        const amount = window.prompt(
                                          "Назначить подаренную оплату в USD (1 USD = 1 день; 0 — снять):",
                                          lic?.gift_usd ? current : "30"
                                        );
                                        if (amount !== null) void setGiftPayment(u, amount);
                                      }}
                                      className="border border-[#2b3440] text-[10px] px-2 py-0.5 text-[#c9d1d9] hover:bg-[#21262d]"
                                    >
                                      {giftPayBusy.has(u.id) ? "…" : "Назначить оплату, $"}
                                    </Button>
                                  )}
                                  {canUnbind && (
                                    <Button
                                      size="sm"
                                      disabled={unbindBusy.has(u.id)}
                                      onClick={() => void unbindLicense(u)}
                                      className="border border-[#2b3440] text-[10px] px-2 py-0.5 text-[#c9d1d9] hover:bg-[#21262d]"
                                    >
                                      {unbindBusy.has(u.id) ? "…" : "Отвязать"}
                                    </Button>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-1">
                                <div className="text-[10px] text-[#6e7681]">нет лицензии</div>
                                {u.telegram_id != null && (
                                  <Button
                                    size="sm"
                                    disabled={giftPayBusy.has(u.id)}
                                    title="Назначить подаренную оплату в USD (1 USD = 1 день); 0 — снять"
                                    onClick={() => {
                                      const amount = window.prompt(
                                        "Назначить подаренную оплату в USD (1 USD = 1 день; 0 — снять):",
                                        "30"
                                      );
                                      if (amount !== null) void setGiftPayment(u, amount);
                                    }}
                                    className="border border-[#2b3440] text-[10px] px-2 py-0.5 text-[#c9d1d9] hover:bg-[#21262d]"
                                  >
                                    {giftPayBusy.has(u.id) ? "…" : "Назначить оплату, $"}
                                  </Button>
                                )}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="px-4 text-right">
                            <div className="flex flex-col items-end gap-1">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={u.telegram_id == null}
                                onClick={() => openThread(u.id)}
                                title={
                                  u.telegram_id == null
                                    ? "У пользователя нет Telegram — ответ через бота невозможен"
                                    : "Написать клиенту через официального бота"
                                }
                                className="border-[#2b3440] text-[10px] px-2 py-0.5 text-[#c9d1d9] hover:bg-[#21262d]"
                              >
                                <MessageSquare className="mr-1 h-3 w-3" />Написать
                              </Button>
                              <Button
                                size="sm"
                                variant="destructive"
                                disabled={deleteBusy.has(u.id)}
                                onClick={() => void removeUser(u)}
                                className="text-[10px] px-2 py-0.5"
                              >
                                {deleteBusy.has(u.id) ? "…" : <><Trash2 className="mr-1 h-3 w-3" />Удалить</>}
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>

        <p className="text-[11px] text-[#6e7681]">
          Примечание: выдача/отвязка лицензии и назначение подаренной оплаты работают через PRO-биллинг.
          «Назначить оплату, $» задаёт подаренную сумму (1 USD = 1 день): она продлевает лицензию, учитывается
          в квоте AI и лимите баннеров, а обычные оплаты пользователя добавляются сверху. 0 снимает подарок.
          Удаление пользователя удаляет его платформенный счёт (при наличии ботов удаление заблокировано).
        </p>
        </>
        ) : (
        <>
        {/* настройка Telegram-уведомлений администратора */}
        <Card className="border border-[#2b3440] bg-[#161b22]">
          <CardHeader className="px-4 pb-2 pt-4">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base text-[#e6edf3]">
              <MessageSquare className="h-4 w-4 text-[#f0b90b]" />
              Уведомления в Telegram
              {supportCfg && (
                <Badge
                  className={`border px-2 py-0.5 text-[10px] font-semibold ${
                    supportCfg.configured
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {supportCfg.configured ? "chat_id настроен" : "chat_id не задан"}
                </Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 px-4 pb-4">
            <p className="text-[11px] leading-relaxed text-[#8b949e]">
              Ваш личный Telegram <span className="font-mono">chat_id</span> (число). Сюда официальный бот
              {supportCfg?.bot_username ? ` @${supportCfg.bot_username}` : ""} пересылает сообщения клиентов
              из приложения. Клиент видит только бота — ваш chat_id хранится на сервере и не раскрывается.
            </p>
            {supportCfg?.env_override && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
                chat_id задан переменной окружения <span className="font-mono">SUPPORT_ADMIN_CHAT_ID</span> — она
                имеет приоритет над значением в форме.
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                inputMode="numeric"
                value={chatIdInput}
                onChange={(e) => setChatIdInput(e.target.value)}
                placeholder="Например, 123456789"
                disabled={cfgBusy || testBusy}
                className="w-48 rounded-md border border-[#2b3440] bg-[#0d1117] px-3 py-1.5 font-mono text-sm text-[#e6edf3] placeholder:text-[#6e7681] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656]"
              />
              <Button
                disabled={cfgBusy}
                onClick={() => void saveChatId()}
                className="bg-[#f0b90b] font-semibold text-[#0d1117] hover:bg-[#f0b90b]/90"
              >
                {cfgBusy ? "Сохранение…" : <><Save className="mr-1.5 h-3.5 w-3.5" />Сохранить</>}
              </Button>
              <Button
                variant="outline"
                disabled={testBusy || !supportCfg?.configured}
                onClick={() => void sendTestMessage()}
                className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
                title="Отправить тестовое сообщение ботом на указанный chat_id"
              >
                {testBusy ? "Отправка…" : <><Send className="mr-1.5 h-3.5 w-3.5" />Тест</>}
              </Button>
              {cfgMessage && (
                <span className={`text-[11px] ${cfgMessage.ok ? "text-emerald-400" : "text-red-300"}`}>
                  {cfgMessage.text}
                </span>
              )}
            </div>
          </CardContent>
        </Card>

        {/* диалоги */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[320px_1fr]">
          <Card className="border border-[#2b3440] bg-[#161b22]">
            <CardHeader className="flex flex-row items-center justify-between gap-2 px-4 pb-2 pt-4">
              <CardTitle className="text-sm font-semibold text-[#e6edf3]">Диалоги</CardTitle>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void loadThreads()}
                className="h-7 px-2 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                title="Обновить список"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {threadsLoading && threads.length === 0 ? (
                <div className="flex items-center gap-2 px-4 py-6 text-xs text-[#8b949e]">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Загрузка…
                </div>
              ) : threadsError ? (
                <div className="px-4 py-4 text-xs text-red-300">{threadsError}</div>
              ) : threads.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-[#6e7681]">
                  Сообщений от клиентов пока нет.
                  <div className="mt-1 text-[11px]">
                    Нажмите «Написать» у пользователя во вкладке «Пользователи».
                  </div>
                </div>
              ) : (
                <div className="max-h-[520px] divide-y divide-[#23272e] overflow-y-auto">
                  {threads.map((t) => {
                    const selected = activeUserId === t.user_id;
                    const last = t.last_message;
                    return (
                      <button
                        key={t.user_id}
                        type="button"
                        onClick={() => openThread(t.user_id)}
                        className={`block w-full px-4 py-3 text-left transition-colors hover:bg-[#1c2127]/70 ${
                          selected ? "bg-[#1c2127]" : ""
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-[#e6edf3]">
                            {supportUserLabel(t)}
                          </span>
                          {t.unread > 0 && (
                            <span className="inline-flex min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#f0b90b] px-1 text-[10px] font-bold leading-[18px] text-[#0d1117]">
                              {t.unread > 99 ? "99+" : t.unread}
                            </span>
                          )}
                        </div>
                        {last && (
                          <>
                            <div className="mt-0.5 truncate text-[11px] text-[#8b949e]">
                              {last.direction === "admin" ? "Вы: " : ""}
                              {last.message}
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-[#6e7681]">
                              {fmtKyiv(last.created_at)}
                            </div>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="flex min-h-[420px] flex-col border border-[#2b3440] bg-[#161b22]">
            {activeUserId == null ? (
              <CardContent className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-12 text-center">
                <MessageSquare className="h-6 w-6 text-[#6e7681]" />
                <div className="text-sm text-[#c9d1d9]">Выберите диалог</div>
                <p className="max-w-xs text-[11px] leading-relaxed text-[#8b949e]">
                  История переписки появится здесь. Ответ клиенту уходит от официального бота в Telegram
                  и в локальное приложение.
                </p>
              </CardContent>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2b3440] px-4 py-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-[#e6edf3]">
                      {activeThread ? supportUserLabel(activeThread.user) : `Пользователь #${activeUserId}`}
                    </div>
                    {activeThread && (
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-[#6e7681]">
                        {activeThread.user.telegram_id != null && <span>tg{activeThread.user.telegram_id}</span>}
                        {activeThread.user.installation_id && (
                          <span className="truncate">{activeThread.user.installation_id}</span>
                        )}
                        {activeThread.user.status !== "active" && (
                          <span className="text-red-300">статус: {activeThread.user.status}</span>
                        )}
                      </div>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void loadActiveThread(activeUserId)}
                    className="h-7 px-2 text-[#8b949e] hover:bg-[#21262d] hover:text-[#e6edf3]"
                    title="Обновить переписку"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                </div>

                <div className="flex-1 overflow-y-auto px-4 py-3">
                  {threadLoading && !activeThread ? (
                    <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#8b949e]">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Загрузка…
                    </div>
                  ) : threadError ? (
                    <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                      {threadError}
                    </div>
                  ) : activeThread && activeThread.messages.length === 0 ? (
                    <div className="py-10 text-center text-xs text-[#6e7681]">
                      Переписки ещё нет. Напишите первое сообщение клиенту.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {(activeThread?.messages ?? []).map((m: SupportMessage) => {
                        const mine = m.direction === "admin";
                        return (
                          <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                            <div
                              className={`max-w-[86%] whitespace-pre-wrap break-words rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                                mine
                                  ? "border-[#f0b90b]/40 bg-[#f0b90b]/10 text-[#e6edf3]"
                                  : "border-[#2b3440] bg-[#0d1117] text-[#e6edf3]"
                              }`}
                            >
                              <div className={`mb-0.5 text-[10px] ${mine ? "text-[#f0b90b]" : "text-[#8b949e]"}`}>
                                {mine ? "Администратор" : "Клиент"} · {fmtKyiv(m.created_at)}
                              </div>
                              <div>{m.message}</div>
                              {mine && (
                                <div className="mt-1 flex items-center gap-1 text-[10px]">
                                  {m.telegram_delivered ? (
                                    <span className="inline-flex items-center gap-1 text-emerald-400">
                                      <CheckCircle2 className="h-2.5 w-2.5" /> Доставлено в Telegram
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-red-300">
                                      <AlertTriangle className="h-2.5 w-2.5" /> Не доставлено
                                      {m.telegram_error ? `: ${m.telegram_error}` : ""}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="border-t border-[#2b3440] bg-[#0d1117] px-4 py-3">
                  {replyError && (
                    <div className="mb-2 rounded-md border border-red-500/40 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-300">
                      {replyError}
                    </div>
                  )}
                  {replyNotice && (
                    <div
                      className={`mb-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
                        replyNotice.startsWith("Ответ сохранён")
                          ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                          : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      }`}
                    >
                      {replyNotice}
                    </div>
                  )}
                  <div className="flex items-end gap-2">
                    <textarea
                      rows={2}
                      maxLength={2000}
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void sendReply();
                        }
                      }}
                      disabled={replyBusy}
                      placeholder="Ответ клиенту через официального бота…"
                      className="min-h-[44px] flex-1 resize-none rounded-md border border-[#2b3440] bg-[#161b22] px-3 py-2 text-sm text-[#e6edf3] placeholder:text-[#6e7681] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656]"
                    />
                    <Button
                      onClick={() => void sendReply()}
                      disabled={replyBusy || !replyText.trim()}
                      className="h-[44px] shrink-0 bg-[#f0b90b] px-3 font-semibold text-[#0d1117] hover:bg-[#f0b90b]/90 disabled:opacity-50"
                      title="Отправить (Enter)"
                    >
                      {replyBusy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                    </Button>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[10px] text-[#6e7681]">
                    <span>Enter — отправить · Shift+Enter — новая строка</span>
                    <span className="font-mono">{replyText.length}/2000</span>
                  </div>
                </div>
              </>
            )}
          </Card>
        </div>

        <p className="text-[11px] text-[#6e7681]">
          Сообщения клиентов приходят официальным ботом в Telegram и сохраняются здесь. Ответ отправляется
          клиенту в Telegram от бота и появляется в окне «Связаться» в его приложении. Личный Telegram
          администратора клиенту не раскрывается.
        </p>
        </>
        )}
      </div>
    </div>
  );
}

// ── pequeño вспомогательный компонент статистической карточки ───────────────

function StatCard({ title, value, subtitle, icon }: { title: string; value: string; subtitle: string; icon: ReactNode }) {
  return (
    <Card className="border border-[#2b3440] bg-[#161b22]">
      <CardContent className="px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="rounded bg-[#1c2127] p-2 text-[#8b949e]">{icon}</div>
          <div className="min-w-0">
            <div className="text-[11px] text-[#6e7681]">{title}</div>
            <div className="text-base font-semibold text-[#e6edf3]">{value}</div>
            {subtitle && <div className="text-[10px] text-[#6e7681]">{subtitle}</div>}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
