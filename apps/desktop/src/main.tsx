import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { App } from "./App";
import { Overlay } from "./overlay/Overlay";
import "./styles.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Root element #root not found");
}

// Both windows load index.html; the window label decides what to render.
const isOverlay = getCurrentWindow().label === "overlay";
if (isOverlay) {
  document.documentElement.classList.add("overlay-root");
}

createRoot(root).render(<StrictMode>{isOverlay ? <Overlay /> : <App />}</StrictMode>);
