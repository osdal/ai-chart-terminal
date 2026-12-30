import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Megaphone,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  fetchBannerManage,
  fetchLicenseStatus,
  fetchSettings,
  fetchSettingsSession,
  loginSettings,
  logoutSettings,
  createBanner,
  updateBannerLink,
  deleteBanner,
  bannerFileUrl,
  type BannerView,
  type BannerManageResponse,
  type BannerCreatePayload,
  type SettingsSession,
  type SettingsSnapshot,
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

const inputCls =
  "w-full rounded-md border border-[#2b3440] bg-[#0d1117] px-3 py-1.5 text-sm text-[#e6edf3] placeholder:text-[#6e7681] focus:border-[#3b4656] focus:outline-none focus:ring-1 focus:ring-[#3b4656]";

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e || "Неизвестная ошибка");
}

function isAuthError(e: unknown): boolean {
  return (e as { status?: number } | null)?.status === 401;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const result = String(fr.result || "");
      resolve(result.includes(",") ? result.split(",")[1] : result);
    };
    fr.onerror = () => reject(new Error("Не удалось прочитать файл"));
    fr.readAsDataURL(file);
  });
}

// ── Страница управления баннерами (/banner) ─────────────────────────────────

export default function BannerPage() {
  const [session, setSession] = useState<SettingsSession | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const [password, setPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // На владельческом сайте (SITE_ADMIN_MODE) управление баннерами недоступно.
  const [hosted, setHosted] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    fetchLicenseStatus()
      .then((s) => {
        if (alive) setHosted(!!s.hostedSite);
      })
      .catch(() => {
        if (alive) setHosted(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const loadSnapshot = useCallback(async () => {
    setSnapshotLoading(true);
    setLoadError(null);
    try {
      const snap = await fetchSettings();
      setSnapshot(snap);
    } catch (e) {
      if (isAuthError(e)) {
        setSnapshot(null);
      } else {
        setLoadError(errorMessage(e));
      }
    } finally {
      setSnapshotLoading(false);
    }
  }, []);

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

  useEffect(() => {
    if (session?.authenticated) void loadSnapshot();
  }, [session?.authenticated, loadSnapshot]);

  const doLogin = async () => {
    if (!password) {
      setLoginError("Введите пароль настроек.");
      return;
    }
    setLoginBusy(true);
    setLoginError(null);
    try {
      await loginSettings(password);
      setPassword("");
      setSession((prev) => (prev ? { ...prev, authenticated: true } : prev));
      await loadSnapshot();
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
    setSnapshot(null);
    setPassword("");
    setLoginError(null);
    setSession((prev) => (prev ? { ...prev, authenticated: false } : prev));
  };

  if (sessionLoading || hosted === null) {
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

  // Владельческий сайт: /banner показывает сообщение, управление только
  // в локальном дашборде с активной PRO-лицензией.
  if (hosted === true) {
    return (
      <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
        <div className="mx-auto w-full max-w-md space-y-5 px-3 py-4 sm:px-6 sm:py-6">
          <Card className="border border-[#2b3440] bg-[#161b22]">
            <CardContent className="space-y-2 px-4 py-4">
              <div className="flex items-center gap-2 text-sm font-medium text-[#e6edf3]">
                <Megaphone className="h-4 w-4 text-[#8b949e]" />
                Управление баннерами доступно только в локальном дашборде
              </div>
              <p className="text-xs leading-relaxed text-[#8b949e]">
                Управление рекламными баннерами доступно только из локального
                дашборда с активной PRO-лицензией. На сайте страница /banner
                показывает это сообщение.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  if (configured && !session?.authenticated) {
    return (
      <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
        <div className="mx-auto w-full max-w-md space-y-5 px-3 py-4 sm:px-6 sm:py-6">
          <Card className="border border-[#2b3440] bg-[#161b22]">
            <CardHeader className="px-4 pb-2 pt-4">
              <CardTitle className="flex items-center gap-2 text-base text-[#e6edf3]">
                <ShieldCheck className="h-4 w-4" /> Вход в настройки
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 px-4 pb-4">
              <p className="text-xs leading-relaxed text-[#8b949e]">
                Введите пароль из SETTINGS_PASSWORD (или администраторский токен
                SETTINGS_ADMIN_TOKEN). Сессия хранится в защищённой HttpOnly cookie.
              </p>
              <label className="block text-xs text-[#8b949e]">
                Пароль
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !loginBusy) void doLogin();
                  }}
                  disabled={loginBusy}
                  placeholder="Пароль настроек"
                  className={`${inputCls} mt-1`}
                />
              </label>
              {loginError && (
                <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {loginError}
                </div>
              )}
              <Button className="w-full" onClick={() => void doLogin()} disabled={loginBusy || !password}>
                {loginBusy ? "Проверка…" : "Войти"}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // Настройки не настроены / нет авторизации
  if (!configured || !session?.authenticated) {
    return (
      <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
        <div className="mx-auto w-full max-w-md space-y-5 px-3 py-4 sm:px-6 sm:py-6">
          <Card className="border border-amber-500/40 bg-[#161b22]">
            <CardContent className="space-y-2 px-4 py-4">
              <div className="flex items-center gap-2 text-sm font-medium text-amber-300">
                <ShieldCheck className="h-4 w-4" />
                Настройки не настроены
              </div>
              <p className="text-xs leading-relaxed text-[#8b949e]">
                Доступ к управлению баннерами закрыт, пока в .env.live не задан
                SETTINGS_PASSWORD или SETTINGS_ADMIN_TOKEN.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  const hostedSite = snapshot?.hostedSite ?? session?.hostedSite ?? false;
  const proActive =
    !!snapshot &&
    snapshot.mode.edition === "pro" &&
    snapshot.mode.status === "active" &&
    snapshot.mode.licensed &&
    snapshot.mode.canStartNewEntries &&
    !(snapshot.mode as { demo?: boolean }).demo;
  const expired =
    !!snapshot &&
    snapshot.mode.edition === "pro" &&
    (snapshot.mode.status === "expired" || !snapshot.mode.licensed);

  return (
    <div className="min-h-screen bg-[#0d1117] text-[#e6edf3]">
      <div className="mx-auto w-full max-w-4xl space-y-5 px-3 py-4 sm:px-6 sm:py-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              asChild
              variant="outline"
              size="sm"
              className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            >
              <a href="/">
                <ArrowLeft className="h-4 w-4" />
                Дашборд
              </a>
            </Button>
            <div className="min-w-0">
              <h1 className="text-lg font-semibold tracking-tight text-[#e6edf3] sm:text-xl">
                Баннеры
              </h1>
              <p className="text-[11px] text-[#8b949e] sm:text-xs">
                Управление рекламными баннерами: загрузка, ссылка, статистика показов и кликов.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              className={
                proActive
                  ? "border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                  : "border border-[#2b3440] bg-[#21262d] px-2 py-0.5 text-[10px] font-semibold text-[#8b949e]"
              }
            >
              {proActive ? "PRO" : "FREE"}
            </Badge>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void doLogout()}
              className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            >
              Выйти
            </Button>
          </div>
        </header>

        {loadError && (
          <Card className="border border-red-500/40 bg-[#161b22]">
            <CardContent className="space-y-2 px-4 py-4">
              <div className="flex items-center gap-2 text-sm font-medium text-red-300">
                <AlertTriangle className="h-4 w-4" />
                Не удалось загрузить данные
              </div>
              <p className="text-xs text-[#8b949e]">{loadError}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void loadSnapshot()}
                className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
              >
                Повторить
              </Button>
            </CardContent>
          </Card>
        )}

        {!proActive && (
          <Card className="border border-[#2b3440] bg-[#161b22]">
            <CardContent className="space-y-2 px-4 py-4">
              <div className="flex items-center gap-2 text-sm font-medium text-[#e6edf3]">
                <Megaphone className="h-4 w-4 text-[#8b949e]" />
                Управление баннерами доступно только в локальном дашборде
              </div>
              <p className="text-xs leading-relaxed text-[#8b949e]">
                {hostedSite
                  ? "Управление рекламными баннерами доступно только из локального дашборда с активной PRO-лицензией. На сайте страница /banner показывает это сообщение."
                  : expired
                    ? "Оплата лицензии PRO истекла: баннеры скрыты, управление заблокировано до продления доступа в /pro."
                    : "Страница /banner в текущей версии (FREE) показывает это сообщение. Управление доступно из локального дашборда с активной PRO-лицензией."}
              </p>
            </CardContent>
          </Card>
        )}

        {proActive && <BannerManage />}
      </div>
    </div>
  );
}

// ── Управление (доступно при активной PRO-лицензии) ─────────────────────────

function BannerManage() {
  const [data, setData] = useState<BannerManageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [link, setLink] = useState("");
  const [pcFile, setPcFile] = useState<File | null>(null);
  const [mobileFile, setMobileFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editLink, setEditLink] = useState("");
  const pcInputRef = useRef<HTMLInputElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchBannerManage();
      setData(res);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const pickPc = () => pcInputRef.current?.click();
  const pickMobile = () => mobileInputRef.current?.click();

  const onPcChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] || null;
    if (f) setPcFile(f);
  };
  const onMobileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] || null;
    if (f) setMobileFile(f);
  };

  const submit = async () => {
    setFormError(null);
    setFormMessage(null);
    if (!link.trim()) {
      setFormError("Укажите ссылку баннера.");
      return;
    }
    if (!pcFile || !mobileFile) {
      setFormError("Загрузите изображения для ПК (1920×200, до 2 МБ) и для телефона (720×160, до 1 МБ).");
      return;
    }
    setBusy(true);
    setFormError(null);
    setFormMessage(null);
    try {
      const [pcData, mobileData] = await Promise.all([fileToBase64(pcFile), fileToBase64(mobileFile)]);
      const payload: BannerCreatePayload = {
        link: link.trim(),
        pc: { data: pcData, mime: pcFile.type || "image/png" },
        mobile: { data: mobileData, mime: mobileFile.type || "image/png" },
      };
      await createBanner(payload);
      setLink("");
      setPcFile(null);
      setMobileFile(null);
      setFormMessage("Баннер добавлен.");
      await load();
    } catch (e) {
      setFormError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (id: number) => {
    if (!editLink.trim()) {
      setFormError("Ссылка не может быть пустой.");
      return;
    }
    try {
      await updateBannerLink(id, editLink.trim());
      setEditingId(null);
      await load();
    } catch (e) {
      setFormError(errorMessage(e));
    }
  };

  const remove = async (id: number) => {
    if (!window.confirm("Удалить баннер? Статистика показов и кликов сохранится в архиве.")) return;
    try {
      await deleteBanner(id);
      await load();
    } catch (e) {
      setFormError(errorMessage(e));
    }
  };

  if (loading) {
    return (
      <Card className="border border-[#2b3440] bg-[#161b22]">
        <CardContent className="flex items-center gap-2 px-4 py-6 text-sm text-[#8b949e]">
          <RefreshCw className="h-4 w-4 animate-spin" />
          Загружаю баннеры…
        </CardContent>
      </Card>
    );
  }

  if (error && !data) {
    return (
      <Card className="border border-red-500/40 bg-[#161b22]">
        <CardContent className="space-y-2 px-4 py-4">
          <div className="flex items-center gap-2 text-sm font-medium text-red-300">
            <AlertTriangle className="h-4 w-4" />
            Не удалось загрузить баннеры
          </div>
          <p className="text-xs text-[#8b949e]">{error}</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card className="border border-[#2b3440] bg-[#161b22]">
        <CardHeader className="px-4 pb-2 pt-4">
          <CardTitle className="text-base text-[#e6edf3]">
            Добавить баннер
          </CardTitle>
          <p className="text-[11px] text-[#8b949e]">
            Лимит: {data?.limit ?? 0} баннеров (1 баннер за каждый оплаченный $1).
          </p>
        </CardHeader>
        <CardContent className="space-y-3 px-4 pb-4">
          <label className="block text-xs text-[#8b949e]">
            Ссылка (http/https)
            <input
              type="text"
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="https://example.com/banner"
              className={`${inputCls} mt-1`}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={pickPc}
              className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            >
              Загрузить баннер (ПК)
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={pickMobile}
              className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
            >
              Загрузить баннер (телефон)
            </Button>
            <input
              ref={pcInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => void onPcChange(e)}
            />
            <input
              ref={mobileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => void onMobileChange(e)}
            />
          </div>
          <p className="text-[11px] text-[#6e7681]">
            ПК: 1920×200, до 2 МБ; телефон: 720×160, до 1 МБ. Форматы JPG/PNG/WebP.
          </p>
          {pcFile && <div className="text-[11px] text-[#8b949e]">ПК выбран: {pcFile.name}</div>}
          {mobileFile && <div className="text-[11px] text-[#8b949e]">Телефон выбран: {mobileFile.name}</div>}
          <Button
            size="sm"
            onClick={() => void submit()}
            disabled={busy || !link.trim() || !pcFile || !mobileFile}
          >
            {busy ? "Сохранение…" : "Сохранить баннер"}
          </Button>
          {formError && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {formError}
            </div>
          )}
          {formMessage && !formError && (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              {formMessage}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border border-[#2b3440] bg-[#161b22]">
        <CardHeader className="px-4 pb-2 pt-4">
          <CardTitle className="text-base text-[#e6edf3]">
            Мои баннеры ({data?.banners?.length ?? 0})
          </CardTitle>
        </CardHeader>
        <CardContent className="px-4 pb-4">
          {!data || data.banners.length === 0 ? (
            <p className="text-xs text-[#8b949e]">Баннеров пока нет.</p>
          ) : (
            <div className="space-y-3">
              {data.banners.map((b) => (
                <div
                  key={b.id}
                  className="rounded-lg border border-[#2b3440] bg-[#0d1117]/40 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-[#e6edf3]">#{b.id}</span>
                      <a
                        href={b.link_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-[#c9d1d9] underline decoration-[#3b4656] underline-offset-2 hover:text-white"
                      >
                        {b.link_url}
                      </a>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {editingId === b.id ? (
                        <>
                          <input
                            type="text"
                            value={editLink}
                            onChange={(e) => setEditLink(e.target.value)}
                            className={`${inputCls} w-64 font-mono text-xs`}
                          />
                          <Button
                            size="sm"
                            onClick={() => void saveEdit(b.id)}
                            className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
                          >
                            Сохранить
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setEditingId(null)}
                            className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
                          >
                            Отмена
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditingId(b.id);
                            setEditLink(b.link_url);
                          }}
                          className="border-[#2b3440] text-[#c9d1d9] hover:bg-[#21262d]"
                        >
                          Изменить
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => void remove(b.id)}
                        className="border-[#2b3440] text-red-300 hover:bg-[#21262d]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Удалить
                      </Button>
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-3">
                    <img
                      src={bannerFileUrl(b, "pc")}
                      alt="ПК"
                      className="max-h-40 rounded border border-[#2b3440] bg-[#0d1117]"
                    />
                    <img
                      src={bannerFileUrl(b, "mobile")}
                      alt="Телефон"
                      className="max-h-40 rounded border border-[#2b3440] bg-[#0d1117]"
                    />
                  </div>
                  <div className="mt-2 text-[11px] text-[#8b949e]">
                    Показы: <b className="font-mono">{b.stats.impressions}</b> · Клики:{" "}
                    <b className="font-mono">{b.stats.clicks}</b>
                  </div>
                  {b.stats.daily.length > 0 && (
                    <div className="mt-2 overflow-x-auto rounded-lg border border-[#2b3440]">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>День</TableHead>
                            <TableHead>Показы</TableHead>
                            <TableHead>Клики</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {b.stats.daily.map((d) => (
                            <TableRow key={d.day}>
                              <TableCell className="font-mono text-xs">{d.day}</TableCell>
                              <TableCell className="font-mono text-xs">{d.impressions}</TableCell>
                              <TableCell className="font-mono text-xs">{d.clicks}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}
