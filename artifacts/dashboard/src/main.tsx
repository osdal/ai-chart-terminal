import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import Dashboard from "./Dashboard";
import SettingsPage from "./SettingsPage";

const path = window.location.pathname.replace(/\/+$/, "") || "/";
const isSettingsPage = path === "/settings";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isSettingsPage ? <SettingsPage /> : <Dashboard />}
  </StrictMode>
);
