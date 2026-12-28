import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import Dashboard from "./Dashboard";
import SettingsPage from "./SettingsPage";
import BannerPage from "./BannerPage";

const path = window.location.pathname.replace(/\/+$/, "") || "/";
const isSettingsPage = path === "/settings";
const isBannerPage = path === "/banner";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isSettingsPage ? <SettingsPage /> : isBannerPage ? <BannerPage /> : <Dashboard />}
  </StrictMode>
);
