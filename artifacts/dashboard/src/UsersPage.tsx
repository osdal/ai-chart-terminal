import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Lock,
  LogOut,
  RefreshCw,
  Save,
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
  type LicenseStatus,
  type RegisteredUser,
  type RegistrationStats,
  type SettingsSession,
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

        {message && (
          <div className={`rounded-md px-3 py-2 text-xs ${
            messageType === "ok"
              ? "border border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
              : "border border-red-500/40 bg-red-500/10 text-red-300"
          }`}>
            {message}
          </div>
        )}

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
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={deleteBusy.has(u.id)}
                              onClick={() => void removeUser(u)}
                              className="text-[10px] px-2 py-0.5"
                            >
                              {deleteBusy.has(u.id) ? "…" : <><Trash2 className="mr-1 h-3 w-3" />Удалить</>}
                            </Button>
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
