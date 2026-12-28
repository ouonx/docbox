import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// v0.7.1 #22：首屏画出来后通知 index.html 里的启动覆盖层淡出（两帧，确保已绘制）
declare global { interface Window { __docboxSplashReady?: () => void } }
requestAnimationFrame(() => requestAnimationFrame(() => window.__docboxSplashReady?.()));
