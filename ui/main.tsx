import React from "react";
import ReactDOM from "react-dom/client";
import "./shell/theme.css";
import { HubShell } from "./shell/HubShell";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <HubShell />
  </React.StrictMode>
);
