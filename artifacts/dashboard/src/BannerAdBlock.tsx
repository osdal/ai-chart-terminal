import { useEffect, useRef, useState } from "react";
import {
  fetchBannerActive,
  recordBannerImpression,
  bannerFileUrl,
  type BannerView,
} from "./hooks/useApi";
import { getApiBase } from "./lib/envMode";

/** Выбор картинки по ширине экрана (телефон — компактная версия 720×160). */
function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(max-width: 767px)").matches;
  });
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 767px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener("change", onChange);
    setIsMobile(mq.matches);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return isMobile;
}

/**
 * Рекламный баннер на главной странице: бесконечная ротация активных
 * баннеров по 10 секунд; каждый 10-секундный показ фиксируется как 1 показ.
 */
export default function BannerAdBlock() {
  const isMobile = useIsMobile();
  const [banners, setBanners] = useState<BannerView[] | null>(null);
  const [tick, setTick] = useState(0);
  const lastImpressionKey = useRef<string>("");
  const hasBanners = !!banners && banners.length > 0;

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetchBannerActive()
        .then((data) => {
          if (alive) setBanners(data.banners || []);
        })
        .catch(() => {
          /* центральный сервис недоступен — блок скрываем */
        });
    };
    load();
    const refresh = setInterval(load, 60000);
    return () => {
      alive = false;
      clearInterval(refresh);
    };
  }, []);

  // каждые 10 секунд — следующий баннер (в т.ч. повтор при одном баннере)
  useEffect(() => {
    if (!hasBanners) return;
    const t = setInterval(() => setTick((x) => x + 1), 10000);
    return () => clearInterval(t);
  }, [hasBanners]);

  // каждый показ (10-секундный слот) = 1 показ на сервере
  useEffect(() => {
    if (!banners || banners.length === 0) return;
    const b = banners[tick % banners.length];
    if (!b) return;
    const key = `${tick}:${b.id}`;
    if (lastImpressionKey.current === key) return;
    lastImpressionKey.current = key;
    void recordBannerImpression(b.id).catch(() => {
      /* показ всё равно отображается */
    });
  }, [tick, banners]);

  if (!banners || banners.length === 0) return null;
  const banner = banners[tick % banners.length];
  if (!banner) return null;
  return (
    <div className="mb-3 w-full overflow-hidden rounded-lg border border-[#2b3440] bg-[#161b22] sm:mb-4">
      <a
        href={`${getApiBase()}/banners/click/${banner.id}`}
        target="_blank"
        rel="noreferrer"
        title="Открыть рекламный баннер в новой вкладке"
      >
        <img
          src={bannerFileUrl(banner, isMobile ? "mobile" : "pc")}
          alt="Рекламный баннер"
          className="block w-full h-auto"
        />
      </a>
    </div>
  );
}
