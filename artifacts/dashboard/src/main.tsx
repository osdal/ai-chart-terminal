import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import Dashboard from "./Dashboard";
import KeysPanel from "./KeysPanel";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <KeysPanel />
    <Dashboard />
  </StrictMode>
);
