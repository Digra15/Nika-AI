import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { OverlayView } from "./components/OverlayView";
import "./styles/global.css";

const isOverlay =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("overlay") === "1";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {isOverlay ? <OverlayView /> : <App />}
  </React.StrictMode>
);
