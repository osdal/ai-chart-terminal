import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import Dashboard from "./Dashboard";
import SettingsPage from "./SettingsPage";
import BannerPage from "./BannerPage";
import UsersPage from "./UsersPage";

const path = window.location.pathname.replace(/\/+$/, "") || "/";
const isSettingsPage = path === "/settings";
const isBannerPage = path === "/banner";
const isUsersPage = path === "/users";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isSettingsPage ? (
      <SettingsPage />
    ) : isBannerPage ? (
      <BannerPage />
    ) : isUsersPage ? (
      <UsersPage />
    ) : (
      <Dashboard />
    )}
  </StrictMode>
);
