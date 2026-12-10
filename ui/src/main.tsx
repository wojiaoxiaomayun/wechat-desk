import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { installCanvasFpsHook } from "./lib/selkies";

// Install canvas drawImage FPS hook immediately before Selkies renders frames
installCanvasFpsHook();

function mountShadcnUI() {
  if (document.getElementById("wx-shadcn-root")) return;

  const portal = document.createElement("div");
  portal.id = "wx-shadcn-portal";
  portal.className = "dark";
  document.body.appendChild(portal);

  const rootEl = document.createElement("div");
  rootEl.id = "wx-shadcn-root";
  rootEl.className = "dark";
  document.body.appendChild(rootEl);

  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountShadcnUI);
} else {
  mountShadcnUI();
}
